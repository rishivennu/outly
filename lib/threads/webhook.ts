/*
 * R1481: Threads webhooks (developers.facebook.com/docs/threads/webhooks), the pure part. Endpoint {APP_URL}/api/webhooks/threads,
 * signed like every Meta webhook. Only the `replies` field is used; delete, mentions and publish are accepted and ignored.
 * Threads sends {app_id, topic, target_id, time, values: {value, field}}. An array of those, or the classic Graph
 * {object, entry: [{changes: [{field, value}]}]} shape, is read the same way, in case Meta sends one of those instead.
 * R1483: a real delivery came in a shape none of those read (the admin card said "field unknown"), so every plausible
 * variant is read too (values as an array, entry items with values or field + value, a bare field + value, and a value
 * that looks like a reply with no field), and `shapeOf` records the body's outline, never its contents.
 */

export interface ThreadsReplyEvent {
  /** Our side: the Threads user id of the post's owner (SocialAccount.platformUserId), when Threads sent it. */
  ownerId: string | null;
  /** The owner's username without the @, the fallback match when there is no owner id. */
  ownerUsername: string | null;
  replyId: string;
  /** The root post the conversation is under. */
  mediaId: string;
  /** Set when the reply answers another reply rather than the post itself. */
  parentId: string | null;
  text: string;
  /** The reply's author, without the @. */
  username: string;
  sentAt: Date;
}

export interface ThreadsWebhook {
  /** Every field seen in the body, known or not (for the admin's "last delivery" line). */
  fields: string[];
  /** R1483: the body's outline (keys and types only), for the admin card and the log. */
  shape: string;
  replies: ThreadsReplyEvent[];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const bare = (u: string) => u.replace(/^@+/, "").trim();

function when(v: unknown, fallback: unknown): Date {
  const iso = typeof v === "string" ? Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) : NaN;
  if (Number.isFinite(iso)) return new Date(iso);
  const n = Number(fallback);
  return Number.isFinite(n) && n > 0 ? new Date(n < 1e12 ? n * 1000 : n) : new Date();
}

/** One `replies` value. Null when an id is missing or the owner wrote it (a reply of their own is never news to them). */
export function replyFrom(value: unknown, time?: unknown): ThreadsReplyEvent | null {
  const v = obj(value);
  if (!v) return null;
  const root = obj(v.root_post);
  const replyId = str(v.id);
  const mediaId = str(root?.id);
  if (!replyId || !mediaId || replyId === mediaId) return null;
  const ownerId = str(root?.owner_id) || null;
  const ownerUsername = bare(str(root?.username)) || null;
  if (!ownerId && !ownerUsername) return null;
  const username = bare(str(v.username));
  if (username && ownerUsername && username.toLowerCase() === ownerUsername.toLowerCase()) return null;
  const up = str(obj(v.replied_to)?.id);
  return { ownerId, ownerUsername, replyId, mediaId, parentId: up && up !== mediaId ? up : null, text: str(v.text).slice(0, 2000), username, sentAt: when(v.timestamp, time) };
}

/** A JSON object sent as a string (some Meta webhooks do this for `value`) is read as the object. */
function unwrap(v: unknown): unknown {
  if (typeof v !== "string" || v.length > 100_000 || !/^\s*[[{]/.test(v)) return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return v;
  }
}

/** A value with an id and a root post is a reply, whatever field it came under (or none). */
const replyLike = (v: unknown) => {
  const o = obj(v);
  return !!o && !!str(o.id) && !!obj(o.root_post);
};

type Change = { field: string; value: unknown; time: unknown };
const MAX_CHANGES = 500;

/** Field + value pairs from any shape we know of. Unknown shapes give nothing, never a throw. */
function changes(body: unknown): Change[] {
  const out: Change[] = [];
  const push = (field: unknown, raw: unknown, time: unknown) => {
    if (out.length >= MAX_CHANGES) return;
    const value = unwrap(raw);
    const f = str(field) || (replyLike(value) ? "replies" : "");
    if (f || value !== undefined) out.push({ field: f, value, time });
  };
  // A {field, value} pair, a {values: pair | pair[]} wrapper, or a bare reply.
  const pairs = (o: Obj, time: unknown) => {
    const t = o.time ?? time;
    const values = unwrap(o.values);
    const vs = Array.isArray(values) ? values : values !== undefined ? [values] : [];
    for (const v of vs.slice(0, MAX_CHANGES)) {
      const vo = obj(v);
      if (vo && ("field" in vo || "value" in vo)) push(vo.field, vo.value, vo.time ?? t);
      else if (replyLike(v)) push("", v, t);
    }
    if ("field" in o || "value" in o) push(o.field, o.value, t);
    else if (!vs.length && !Array.isArray(o.entry) && !Array.isArray(o.changes) && replyLike(o)) push("", o, t);
    for (const c of Array.isArray(o.changes) ? o.changes.slice(0, MAX_CHANGES) : []) {
      const co = obj(c);
      if (co) push(co.field, co.value, co.time ?? t);
    }
  };
  const one = (b: unknown) => {
    const o = obj(b);
    if (!o) return;
    pairs(o, o.time);
    for (const e of Array.isArray(o.entry) ? o.entry.slice(0, MAX_CHANGES) : []) {
      const eo = obj(e);
      if (eo) pairs(eo, o.time);
    }
  };
  if (Array.isArray(body)) body.slice(0, MAX_CHANGES).forEach(one);
  else one(body);
  return out;
}

/** Key names only when they look like names; an id or anything else used as a key shows as "#". */
const keyName = (k: string) => (/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(k) ? k : "#");
function kind(v: unknown): string {
  if (Array.isArray(v)) return `array(${v.length > 99 ? "99+" : v.length})`;
  if (v === null) return "null";
  const o = obj(v);
  if (o) return `{${Array.from(new Set(Object.keys(o).slice(0, 20).map(keyName))).sort().join(",")}}`;
  return typeof v;
}
const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/**
 * R1483: the outline of a webhook body, so the next real delivery tells us its shape: the top-level keys, and the type
 * and keys of `values`, `entry[0]`, `changes[0]` and `value`. Never a value: no id, username, text or time.
 */
export function shapeOf(body: unknown): string {
  const parts = [`top ${kind(body)}`];
  const top = obj(first(body));
  if (Array.isArray(body) && top) parts.push(`[0] ${kind(top)}`);
  const entry = Array.isArray(top?.entry) ? obj(top!.entry[0]) : null;
  if (entry) parts.push(`entry[0] ${kind(entry)}`);
  const values = unwrap(top?.values ?? entry?.values);
  if (values !== undefined) parts.push(`values ${kind(values)}`);
  const changes0 = obj(first(entry?.changes ?? top?.changes));
  if (changes0) parts.push(`changes[0] ${kind(changes0)}`);
  const value = unwrap(obj(first(values))?.value ?? changes0?.value ?? entry?.value ?? top?.value);
  if (value !== undefined) parts.push(`value ${kind(value)}`);
  return parts.join(" ; ").slice(0, 400);
}

export function parseThreadsWebhook(body: unknown): ThreadsWebhook {
  const shape = shapeOf(body);
  const fields: string[] = [];
  const replies: ThreadsReplyEvent[] = [];
  const seen = new Set<string>();
  for (const c of changes(body)) {
    // Stored and logged, so a field name is kept only when it looks like one; anything else (an id, text) is "#".
    const f = c.field ? keyName(c.field) : "unknown";
    if (!fields.includes(f)) fields.push(f);
    if (f !== "replies") continue;
    const r = replyFrom(c.value, c.time);
    if (r && !seen.has(r.replyId)) {
      seen.add(r.replyId);
      replies.push(r);
    }
  }
  return { fields, replies, shape };
}
