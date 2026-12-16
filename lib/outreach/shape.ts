import { z } from "zod";

/**
 * R1498 Outreach inbox. The founder's outreach job runs on his own computer: it finds creators and agencies, writes
 * one plain email each, sends it from his mailbox and reads the replies. After every run it posts what changed here
 * (POST /api/outreach/sync), so the admin panel shows every email and every reply in one place. Client-safe: the
 * admin page, the list and the sync route share these words and rules.
 */
export const OUTREACH_STATUSES = ["ready", "sent", "followed", "replied", "opted_out", "bounced", "failed"] as const;
export type OutreachStatus = (typeof OUTREACH_STATUSES)[number];
export const MESSAGE_KINDS = ["first", "follow", "manual", "reply", "optout", "auto", "bounce"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

type Tone = "lime" | "ok" | "warn" | "bad" | "info" | "muted";
export const STATUS_WORD: Record<OutreachStatus, { label: string; tone: Tone }> = {
  ready: { label: "Waiting to send", tone: "info" },
  sent: { label: "Sent", tone: "muted" },
  followed: { label: "Followed up", tone: "muted" },
  replied: { label: "Replied", tone: "lime" },
  opted_out: { label: "Said no", tone: "warn" },
  bounced: { label: "Bounced", tone: "bad" },
  failed: { label: "Failed", tone: "bad" },
};
export const KIND_WORD: Record<MessageKind, string> = {
  first: "First email",
  follow: "Follow-up",
  manual: "Your reply",
  reply: "Reply",
  optout: "Said no",
  auto: "Auto-reply",
  bounce: "Bounce",
};

/** A message that should catch the founder's eye: a person wrote back (a yes, a question or a no). */
export const needsEyes = (direction: string, kind: string) => direction === "in" && (kind === "reply" || kind === "optout");

/** The list filters, in the order the chips show them. */
export const FILTERS = [
  { id: "all", label: "All" },
  { id: "new", label: "New replies" },
  { id: "replied", label: "Replied" },
  { id: "no", label: "Said no" },
  { id: "sent", label: "Sent" },
  { id: "ready", label: "Waiting to send" },
  { id: "problem", label: "Bounced or failed" },
] as const;
export type FilterId = (typeof FILTERS)[number]["id"];

export function inFilter(f: FilterId, l: { status: string; unread: boolean }): boolean {
  switch (f) {
    case "all": return true;
    case "new": return l.unread;
    case "replied": return l.status === "replied";
    case "no": return l.status === "opted_out";
    case "sent": return l.status === "sent" || l.status === "followed";
    case "ready": return l.status === "ready";
    case "problem": return l.status === "bounced" || l.status === "failed";
  }
}

export type OutreachTotals = { contacted: number; replied: number; saidNo: number; bounced: number; waiting: number; unread: number; replyRate: number | null };

/**
 * The tiles, from a count per status. Contacted = every lead an email went to. The reply rate counts a no as a reply
 * (a person read it and answered) and leaves bounces out (nobody got those).
 */
export function totals(counts: Partial<Record<string, number>>, unread: number): OutreachTotals {
  const n = (s: string) => Math.max(0, counts[s] ?? 0);
  const replied = n("replied"), saidNo = n("opted_out"), bounced = n("bounced");
  const contacted = n("sent") + n("followed") + replied + saidNo + bounced;
  const delivered = contacted - bounced;
  return { contacted, replied, saidNo, bounced, waiting: n("ready"), unread: Math.max(0, unread), replyRate: delivered > 0 ? (replied + saidNo) / delivered : null };
}

/** A short preview line: whitespace folded, cut at a word near `max`. */
export function preview(text: string | null | undefined, max = 140): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + "...";
}

/** The founder answers from his own mailbox: a mailto link with the thread's subject, "Re: " added once. */
export function replyHref(email: string, subject: string | null | undefined): string {
  const s = (subject ?? "").trim();
  const re = !s ? "" : /^re:/i.test(s) ? s : `Re: ${s}`;
  return `mailto:${encodeURIComponent(email).replace(/%40/g, "@")}${re ? `?subject=${encodeURIComponent(re)}` : ""}`;
}

// ---------- the sync batch ----------
/** Cut to `max` UTF-16 units without splitting an emoji in half. */
export function clip(v: string, max: number): string {
  if (v.length <= max) return v;
  const c = v.charCodeAt(max - 1);
  return v.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}
const when = z.iso.datetime({ offset: true }).nullish();
/** Longer text is cut, never refused: one long reply must not hold the rest of the batch back. */
const text = (max: number) => z.string().nullish().transform((v) => (v == null ? null : clip(v, max)));

export const LeadIn = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  name: text(200),
  brand: text(200),
  kind: z.enum(["creator", "agency"]).catch("creator"),
  country: text(60),
  niche: text(120),
  sourceUrl: text(2000),
  evidence: text(2000),
  status: z.enum(OUTREACH_STATUSES),
  reason: text(500),
  subject: text(300),
  draft: text(20_000),
  foundAt: when,
  sentAt: when,
  followupDueAt: when,
  repliedAt: when,
});
export type LeadIn = z.infer<typeof LeadIn>;

export const MessageIn = z.object({
  key: z.string().min(3).max(500),
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  direction: z.enum(["out", "in"]),
  kind: z.enum(MESSAGE_KINDS),
  subject: text(300),
  body: z.string().transform((v) => clip(v, 20_000)),
  at: z.iso.datetime({ offset: true }),
});
export type MessageIn = z.infer<typeof MessageIn>;

export const EngineIn = z.object({
  enabled: z.boolean(),
  pausedReason: text(300),
  sentToday: z.number().int().min(0).max(10_000),
  cap: z.number().int().min(0).max(10_000),
  found: z.number().int().min(0).max(1_000_000),
  rejected: z.number().int().min(0).max(1_000_000),
  ranAt: z.iso.datetime({ offset: true }),
});
export type EngineIn = z.infer<typeof EngineIn>;

/** The envelope only: each lead and message is checked on its own (readBatch), so one bad item never refuses the rest. */
export const SyncBatch = z.object({
  leads: z.array(z.unknown()).max(500).default([]),
  messages: z.array(z.unknown()).max(500).default([]),
  engine: z.unknown().optional(),
});
export type Batch = { leads: LeadIn[]; messages: MessageIn[]; engine: EngineIn | null; rejected: string[] };

/** Which item was refused, for the job's log: a message's key, a lead's email, else its place in the list. */
function nameOf(x: unknown, field: "key" | "email", i: number, list: string): string {
  const v = x && typeof x === "object" ? (x as Record<string, unknown>)[field] : undefined;
  return typeof v === "string" && v.length <= 500 ? v : `${list}#${i}`;
}

/** Throws (ZodError) only when the envelope is wrong; a bad lead, message or engine line is skipped and named. */
export function readBatch(raw: unknown): Batch {
  const env = SyncBatch.parse(raw);
  const out: Batch = { leads: [], messages: [], engine: null, rejected: [] };
  env.leads.forEach((x, i) => {
    const r = LeadIn.safeParse(x);
    if (r.success) out.leads.push(r.data);
    else out.rejected.push(nameOf(x, "email", i, "leads"));
  });
  env.messages.forEach((x, i) => {
    const r = MessageIn.safeParse(x);
    if (r.success) out.messages.push(r.data);
    else out.rejected.push(nameOf(x, "key", i, "messages"));
  });
  if (env.engine !== undefined) {
    const r = EngineIn.safeParse(env.engine);
    if (r.success) out.engine = r.data;
    else out.rejected.push("engine");
  }
  return out;
}

export const ENGINE_KEY = "outreach.engine";

/** The engine line stored in Setting; anything unreadable is "never synced". */
export function readEngine(raw: string | null | undefined): EngineIn | null {
  if (!raw) return null;
  try {
    const r = EngineIn.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
