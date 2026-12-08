import "server-only";
import { db } from "../db";
import type { Platform } from "../domain";

/**
 * R1407: platform API credit. X is pay-per-use: when the developer account behind Outlly's X app runs out of credit,
 * X refuses every billed call with HTTP 402 ("credits-depleted") and posting stops for everyone at once. Nothing the
 * creator does fixes that, so the admins have to hear about it.
 *
 * A refusal (a dashboard posts read, a publish) stores a marker in Setting; the next billed call that goes through
 * (posts read, a post going live) deletes it. The Watchdog's publishing check for that platform reads the marker
 * (lib/health/checks.ts) and stays critical while it is there. Writes are throttled per process, so a busy
 * dashboard or a burst of refused posts costs one write every few minutes, not one per call.
 */
export const creditsKey = (p: Platform) => `platform-credits:${p}`;
const THROTTLE_MS = 5 * 60_000;

type Mem = Map<string, { out: boolean; at: number }>;
const g = globalThis as unknown as { __platformCredits?: Mem };
const mem = (): Mem => (g.__platformCredits ??= new Map());

export type CreditsMarker = { at: number; detail?: string };

/** Record that `p` refused for credit (out) or that a billed call went through (not out). Never throws. */
export async function noteCredits(p: Platform, out: boolean, detail?: string, now = Date.now()): Promise<void> {
  const last = mem().get(p);
  if (last && last.out === out && now - last.at < THROTTLE_MS) return;
  mem().set(p, { out, at: now });
  const key = creditsKey(p);
  try {
    if (out) {
      const value = JSON.stringify({ at: now, ...(detail ? { detail: detail.slice(0, 400) } : {}) } satisfies CreditsMarker);
      await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
    } else await db.setting.deleteMany({ where: { key } });
  } catch {
    mem().delete(p); // try the write again next time
  }
}

/** The stored refusal for `p`, or null when its API credit is not known to be out. */
export async function creditsOut(p: Platform): Promise<CreditsMarker | null> {
  const row = await db.setting.findUnique({ where: { key: creditsKey(p) } }).catch(() => null);
  if (!row) return null;
  try {
    const v = JSON.parse(row.value) as CreditsMarker;
    return typeof v.at === "number" ? v : null;
  } catch {
    return null;
  }
}

/** Test hook: forget the per-process throttle. */
export function __resetCreditsMemory() {
  g.__platformCredits = undefined;
}
