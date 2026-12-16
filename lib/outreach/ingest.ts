import "server-only";
import { db } from "@/lib/db";
import { ENGINE_KEY, needsEyes, preview, type Batch } from "./shape";

const at = (s: string | null | undefined) => (s ? new Date(s) : null);
const dup = (e: unknown) => typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";

/**
 * R1498: one batch from the outreach job. Leads are upserted by email (the job owns every field). A message is
 * added once (its key is the Message-ID) and moves the thread's lastAt forward. A reply or a no from a person that
 * is the newest one from them marks the thread unread and becomes its preview; the founder's own reply sent after
 * it marks it read again (he has answered). A message whose lead is not here comes back in `orphans` (by key), so
 * the job sends that lead again and retries the message.
 */
export async function ingest(b: Pick<Batch, "leads" | "messages" | "engine">) {
  for (const l of b.leads) {
    const data = {
      name: l.name ?? null,
      brand: l.brand ?? null,
      kind: l.kind,
      country: l.country ?? null,
      niche: l.niche ?? null,
      sourceUrl: l.sourceUrl ?? null,
      evidence: l.evidence ?? null,
      status: l.status,
      reason: l.reason ?? null,
      subject: l.subject ?? null,
      draft: l.draft ?? null,
      foundAt: at(l.foundAt),
      sentAt: at(l.sentAt),
      followupDueAt: at(l.followupDueAt),
      repliedAt: at(l.repliedAt),
    };
    // Messages move lastAt; a new lead starts at its send (or find) time, never at the job's "replied at" poll time.
    const lastAt = at(l.sentAt) ?? at(l.foundAt) ?? new Date();
    await db.outreachLead.upsert({ where: { email: l.email }, create: { email: l.email, ...data, lastAt }, update: data });
  }

  const emails = [...new Set(b.messages.map((m) => m.email))];
  const leads = emails.length ? await db.outreachLead.findMany({ where: { email: { in: emails } }, select: { id: true, email: true, lastAt: true, lastInAt: true } }) : [];
  const byEmail = new Map(leads.map((l) => [l.email, l]));
  const keys = b.messages.map((m) => m.key);
  const have = new Set((keys.length ? await db.outreachMessage.findMany({ where: { key: { in: keys } }, select: { key: true } }) : []).map((r) => r.key));
  let added = 0;
  const orphans: string[] = [];
  for (const m of [...b.messages].sort((x, y) => Date.parse(x.at) - Date.parse(y.at))) {
    const lead = byEmail.get(m.email);
    if (!lead) { orphans.push(m.key); continue; }
    if (have.has(m.key)) continue;
    have.add(m.key);
    const when = new Date(m.at);
    try {
      await db.outreachMessage.create({ data: { leadId: lead.id, key: m.key, direction: m.direction, kind: m.kind, subject: m.subject ?? null, body: m.body, at: when } });
    } catch (e) {
      if (dup(e)) continue; // a second sync got there first
      throw e;
    }
    added++;
    const later = when > lead.lastAt;
    const newest = needsEyes(m.direction, m.kind) && (!lead.lastInAt || when >= lead.lastInAt);
    const answered = m.direction === "out" && m.kind === "manual" && !!lead.lastInAt && when >= lead.lastInAt;
    if (later || newest || answered) {
      await db.outreachLead.update({
        where: { id: lead.id },
        data: { ...(later ? { lastAt: when } : {}), ...(newest ? { unread: true, snippet: preview(m.body, 200), lastInAt: when } : {}), ...(answered ? { unread: false } : {}) },
      });
      if (later) lead.lastAt = when;
      if (newest) lead.lastInAt = when;
    }
  }

  if (b.engine) {
    const value = JSON.stringify(b.engine);
    await db.setting.upsert({ where: { key: ENGINE_KEY }, create: { key: ENGINE_KEY, value }, update: { value } });
  }
  return { leads: b.leads.length, added, orphans };
}
