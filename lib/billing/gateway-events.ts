import "server-only";
import { createHash } from "node:crypto";
import { db } from "../db";

/**
 * R1386: every signed gateway webhook is written down once, keyed on the gateway's event id, so a retry or a
 * replayed body is answered without being applied twice, and there is a record of what each event did.
 */
export type EventOutcome = "processed" | "ignored" | "mismatch" | "failed";
const SETTLED = ["processed", "ignored", "mismatch"];
const EVENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Razorpay sends x-razorpay-event-id; without a usable one the signed body itself is the key. */
export function eventKey(header: string | null, raw: string) {
  return header && EVENT_ID_RE.test(header) ? header : `sha256:${createHash("sha256").update(raw).digest("hex")}`;
}

/** The row to settle, or null when this event was already settled (answer 200 and do nothing). */
export async function claimEvent(provider: string, eventId: string, event: string, entityId: string | null): Promise<string | null> {
  const seen = () => db.gatewayEvent.findUnique({ where: { provider_eventId: { provider, eventId } } });
  let row = await seen();
  if (!row) {
    try {
      return (await db.gatewayEvent.create({ data: { provider, eventId, event: event.slice(0, 80), entityId: entityId ? entityId.slice(0, 64) : null } })).id;
    } catch (e) {
      if ((e as { code?: string })?.code !== "P2002") throw e;
      row = await seen(); // a retry raced this one in
      if (!row) throw e;
    }
  }
  if (SETTLED.includes(row.status)) return null;
  // Failed last time, or still marked processing after a crash: take it again. Every step below is idempotent.
  await db.gatewayEvent.update({ where: { id: row.id }, data: { status: "processing", attempts: { increment: 1 } } });
  return row.id;
}

export async function settleEvent(id: string, status: EventOutcome, o: { paymentId?: string | null; note?: string | null } = {}) {
  await db.gatewayEvent
    .update({ where: { id }, data: { status, processedAt: status === "failed" ? null : new Date(), ...(o.paymentId ? { paymentId: o.paymentId } : {}), note: o.note ? o.note.slice(0, 200) : null } })
    .catch((e) => console.error("[gateway events] settle", (e as Error).message));
}
