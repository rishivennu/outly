/**
 * R1380 quick replies for Live Support: the greeting, reply and closing templates a specialist drops into the
 * composer. Pure and client-safe (the console imports it); lib/support/quick-replies.ts stores the team's own.
 *
 * Rules from the brief:
 * - A template only ever fills the composer. Nothing here sends, and nothing here resolves a chat.
 * - {{customer_name}} and friends are filled from the open chat when the template is picked, so the specialist
 *   sees (and can edit) the real words before sending.
 * - Outlly's own templates are always there. The team can reword one (and put it back), and add, edit and
 *   delete its own; all of it is stored, so a refresh never resets it.
 */

export const QR_CATEGORIES = ["greetings", "general", "troubleshooting", "followup", "waiting", "resolution", "closing"] as const;
export type QrCategory = (typeof QR_CATEGORIES)[number];
export const QR_CATEGORY_LABEL: Record<QrCategory, string> = {
  greetings: "Greetings",
  general: "General support",
  troubleshooting: "Troubleshooting",
  followup: "Follow-up",
  waiting: "Waiting for customer",
  resolution: "Resolution",
  closing: "Conversation closing",
};
export const isQrCategory = (v: unknown): v is QrCategory => typeof v === "string" && (QR_CATEGORIES as readonly string[]).includes(v);

export const QR_TITLE_MAX = 60;
export const QR_TEXT_MAX = 1000;
/** The team's own templates, at most. Outlly's own never count. */
export const QR_CUSTOM_MAX = 200;
export const QR_STORE_KEY = "support:quick-replies";

export type QuickReply = { id: string; category: QrCategory; title: string; text: string; builtin: boolean; edited: boolean; by: string | null; at: string | null };
type Saved = { id: string; category: QrCategory; title: string; text: string; by: string | null; at: string | null };
type Edit = { title: string; text: string; by: string | null; at: string | null };
export type QrStore = { v: 1; custom: Saved[]; edits: Record<string, Edit> };
export const EMPTY_STORE: QrStore = { v: 1, custom: [], edits: {} };

const d = (id: string, category: QrCategory, title: string, text: string) => ({ id, category, title, text });

/** Outlly's own templates, word for word from the brief. Ids are stable: a team edit is stored against the id. */
export const DEFAULT_REPLIES = [
  d("qr-greet-friendly", "greetings", "Friendly", "Hi {{customer_name}}! Thanks for reaching out to Outlly. I'm here to help. Could you tell me a little more about what you're experiencing?"),
  d("qr-greet-simple", "greetings", "Simple", "Hello {{customer_name}}! Thanks for contacting us. How can I help you today?"),
  d("qr-greet-explained", "greetings", "Already explained the issue", "Hi {{customer_name}}! I've reviewed your message and I'm looking into this for you. I'll help you get it sorted."),
  d("qr-greet-delayed", "greetings", "Delayed response", "Hi {{customer_name}}! Thanks for your patience. I'm here now and will help you with this."),
  d("qr-gen-screenshot", "general", "Screenshot or recording", "Could you share a screenshot or a short recording of the issue so I can understand it better?"),
  d("qr-gen-investigating", "general", "Investigating", "I'm checking this with the relevant team. Please give me a little time."),
  d("qr-gen-escalation", "general", "Escalation", "I'll pass this to the relevant team for a closer look and follow up with you."),
  d("qr-tr-device", "troubleshooting", "Need more information", "Could you confirm which device and browser you're using?"),
  d("qr-tr-refresh", "troubleshooting", "Refresh and try again", "Could you refresh the page (or reopen the app) and try once more? Let me know what you see."),
  d("qr-fu-checkin", "followup", "Checking in", "Just checking in to see whether the issue is resolved on your end."),
  d("qr-wait-tried", "waiting", "Let me know", "Please let me know once you've tried this. I'll be happy to help with the next step."),
  d("qr-res-resolved", "resolution", "Resolved", "Great! I'm glad we could get this sorted. Please let me know if you need anything else."),
  d("qr-close-friendly", "closing", "Friendly closing", "Thanks for contacting Outlly! I'm glad I could help. Have a great day!"),
  d("qr-close-resolved", "closing", "Issue resolved", "Your issue has been resolved. Thanks for your patience and for choosing Outlly!"),
  d("qr-close-more", "closing", "Further assistance", "Is there anything else I can help you with before we close this conversation?"),
  d("qr-close-followup", "closing", "Follow-up required", "I've shared this with the relevant team. We'll follow up with you as soon as we have an update."),
  d("qr-close-inactive", "closing", "Customer inactive", "We haven't heard back from you, so we'll close this conversation for now. You can contact us again whenever you need help."),
] as const satisfies readonly { id: string; category: QrCategory; title: string; text: string }[];
const BUILTIN = new Map<string, (typeof DEFAULT_REPLIES)[number]>(DEFAULT_REPLIES.map((r) => [r.id, r]));
export const isBuiltinReply = (id: string) => BUILTIN.has(id);

/** The variables a template can use. The manager lists them; anything else in braces is left as typed. */
export const QR_VARIABLES = [
  { key: "customer_name", label: "Customer's first name" },
  { key: "customer_full_name", label: "Customer's full name" },
  { key: "customer_email", label: "Customer's email" },
  { key: "plan_name", label: "Customer's plan" },
  { key: "agent_name", label: "Your first name" },
] as const;
export type QrVars = Record<(typeof QR_VARIABLES)[number]["key"], string>;

const first = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] ?? "";

/** What the variables read as for one chat. A customer with no name is greeted as "there" ("Hi there!"). */
export function templateVars(o: { customerName?: string | null; customerEmail?: string | null; planName?: string | null; agentName?: string | null }): QrVars {
  const full = (o.customerName ?? "").trim().replace(/\s+/g, " ");
  return {
    customer_name: first(full) || "there",
    customer_full_name: full || "there",
    customer_email: (o.customerEmail ?? "").trim(),
    plan_name: (o.planName ?? "").trim() || "Free",
    agent_name: first(o.agentName) || "the Outlly team",
  };
}

/** Fills {{ variable }} (any case, spaces allowed). An unknown name stays as typed, so the specialist sees it. */
export function fillTemplate(text: string, vars: Partial<QrVars>): string {
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, k: string) => {
    const v = (vars as Record<string, string | undefined>)[k.toLowerCase()];
    return v == null || v === "" ? whole : v;
  });
}

/**
 * Puts `insert` into `value` at the caret (replacing a selection). An empty box just takes the template; text
 * around it gets one space or line break between, never a doubled one. Returns where the caret should land.
 */
export function insertAt(value: string, insert: string, start = value.length, end = start): { text: string; caret: number } {
  const a = Math.max(0, Math.min(start, value.length));
  const b = Math.max(a, Math.min(end, value.length));
  const before = value.slice(0, a);
  const after = value.slice(b);
  if (!before.trim() && !after.trim()) return { text: insert, caret: insert.length };
  const lead = before && !/\s$/.test(before) ? (/[.!?]$/.test(before.trimEnd()) ? " " : "\n") : "";
  const tail = after && !/^\s/.test(after) ? " " : "";
  const text = `${before}${lead}${insert}${tail}${after}`;
  return { text, caret: before.length + lead.length + insert.length };
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u2013\u2014]/g, "-").trim().slice(0, max) : "");
const when = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const who = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);
const ID = /^qr-[a-z0-9-]{2,40}$/;

/** Reads a stored value. Anything broken or unknown is dropped, never thrown: the defaults always load. */
export function parseStore(raw: unknown): QrStore {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return { v: 1, custom: [], edits: {} };
    }
  }
  const o = (v && typeof v === "object" ? v : {}) as { custom?: unknown; edits?: unknown };
  const seen = new Set<string>();
  const custom: Saved[] = [];
  for (const r of Array.isArray(o.custom) ? o.custom : []) {
    const x = (r ?? {}) as Record<string, unknown>;
    const id = typeof x.id === "string" ? x.id : "";
    const title = clean(x.title, QR_TITLE_MAX);
    const text = clean(x.text, QR_TEXT_MAX);
    if (!ID.test(id) || BUILTIN.has(id) || seen.has(id) || !isQrCategory(x.category) || !title || !text) continue;
    seen.add(id);
    custom.push({ id, category: x.category, title, text, by: who(x.by), at: when(x.at) });
    if (custom.length >= QR_CUSTOM_MAX) break;
  }
  const edits: Record<string, Edit> = {};
  const e = o.edits && typeof o.edits === "object" ? (o.edits as Record<string, unknown>) : {};
  for (const [id, r] of Object.entries(e)) {
    const x = (r ?? {}) as Record<string, unknown>;
    const title = clean(x.title, QR_TITLE_MAX);
    const text = clean(x.text, QR_TEXT_MAX);
    if (BUILTIN.has(id) && title && text) edits[id] = { title, text, by: who(x.by), at: when(x.at) };
  }
  return { v: 1, custom, edits };
}

/** Every template the console offers: Outlly's (with the team's wording where it has one), then the team's own, by category. */
export function mergeReplies(store: QrStore): QuickReply[] {
  const out: QuickReply[] = [];
  for (const cat of QR_CATEGORIES) {
    for (const r of DEFAULT_REPLIES) {
      if (r.category !== cat) continue;
      const e = store.edits[r.id];
      out.push({ id: r.id, category: r.category, title: e?.title ?? r.title, text: e?.text ?? r.text, builtin: true, edited: !!e, by: e?.by ?? null, at: e?.at ?? null });
    }
    for (const r of store.custom) if (r.category === cat) out.push({ ...r, builtin: false, edited: false });
  }
  return out;
}

export class QrError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export type QrOp = { op: "save"; id?: string | null; category: unknown; title: unknown; text: unknown } | { op: "delete"; id: string } | { op: "reset"; id: string };

const newId = (taken: Set<string>) => {
  for (;;) {
    const id = `qr-c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    if (!taken.has(id)) return id;
  }
};

/**
 * One change to the stored templates. Save without an id adds one; with a team id it rewrites that one; with an
 * Outlly id it stores the team's wording (Outlly's own text stays in the code). Delete only takes the team's own;
 * reset puts Outlly's wording back. Returns the new store and the id it touched.
 */
export function applyOp(store: QrStore, op: QrOp, by: string, now = new Date()): { store: QrStore; id: string } {
  const at = now.toISOString();
  const name = who(by);
  if (op.op === "delete") {
    if (BUILTIN.has(op.id)) throw new QrError("Outlly's own templates stay available. Edit its wording instead, or reset it.");
    if (!store.custom.some((r) => r.id === op.id)) throw new QrError("That template was already deleted.", 404);
    return { store: { ...store, custom: store.custom.filter((r) => r.id !== op.id) }, id: op.id };
  }
  if (op.op === "reset") {
    if (!BUILTIN.has(op.id)) throw new QrError("Only Outlly's own templates can be reset.");
    const edits = { ...store.edits };
    delete edits[op.id];
    return { store: { ...store, edits }, id: op.id };
  }
  const title = clean(op.title, QR_TITLE_MAX + 1);
  const text = clean(op.text, QR_TEXT_MAX + 1);
  if (!title) throw new QrError("Give the template a short name.");
  if (title.length > QR_TITLE_MAX) throw new QrError(`Keep the name under ${QR_TITLE_MAX} characters.`);
  if (!text) throw new QrError("Write the message the template should insert.");
  if (text.length > QR_TEXT_MAX) throw new QrError(`Keep the message under ${QR_TEXT_MAX} characters.`);
  const id = op.id ?? null;
  if (id && BUILTIN.has(id)) {
    const base = BUILTIN.get(id)!;
    const edits = { ...store.edits };
    // Saving Outlly's exact wording is the same as resetting it.
    if (title === base.title && text === base.text) delete edits[id];
    else edits[id] = { title, text, by: name, at };
    return { store: { ...store, edits }, id };
  }
  if (!isQrCategory(op.category)) throw new QrError("Pick a category for the template.");
  if (id) {
    const i = store.custom.findIndex((r) => r.id === id);
    if (i < 0) throw new QrError("That template was deleted. Save it as a new one.", 404);
    const custom = store.custom.slice();
    custom[i] = { id, category: op.category, title, text, by: name, at };
    return { store: { ...store, custom }, id };
  }
  if (store.custom.length >= QR_CUSTOM_MAX) throw new QrError(`The team can keep up to ${QR_CUSTOM_MAX} templates of its own. Delete one first.`);
  const fresh = newId(new Set(store.custom.map((r) => r.id)));
  return { store: { ...store, custom: [...store.custom, { id: fresh, category: op.category, title, text, by: name, at }] }, id: fresh };
}

/** Templates that match a search (name or words) in one category, or all of them. */
export function findReplies(list: QuickReply[], q: string, category: QrCategory | "all" = "all"): QuickReply[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((r) => (category === "all" || r.category === category) && words.every((w) => r.title.toLowerCase().includes(w) || r.text.toLowerCase().includes(w)));
}

/**
 * The greeting to offer first on a chat the specialist just joined: a long wait gets the apology, a customer who
 * already described the problem gets "I've reviewed your message", anyone else the friendly one.
 */
export const LONG_WAIT_MS = 5 * 60_000;
export function suggestGreeting(o: { waitMs: number | null | undefined; customerWords: string[] }): string {
  if ((o.waitMs ?? 0) >= LONG_WAIT_MS) return "qr-greet-delayed";
  const said = o.customerWords.join(" ").replace(/\s+/g, " ").trim();
  if (said.length >= 40) return "qr-greet-explained";
  return "qr-greet-friendly";
}
