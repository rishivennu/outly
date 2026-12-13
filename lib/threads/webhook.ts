/*
 * R1481: Threads webhooks (developers.facebook.com/docs/threads/webhooks), the pure part. Endpoint {APP_URL}/api/webhooks/threads,
 * signed like every Meta webhook. Only the `replies` field is used; delete, mentions and publish are accepted and ignored.
 * Threads sends {app_id, topic, target_id, time, values: {value, field}}. An array of those, or the classic Graph
 * {object, entry: [{changes: [{field, value}]}]} shape, is read the same way, in case Meta sends one of those instead.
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

/** Field + value pairs from any of the three shapes. Unknown shapes give nothing, never a throw. */
function changes(body: unknown): { field: string; value: unknown; time: unknown }[] {
  const out: { field: string; value: unknown; time: unknown }[] = [];
  const one = (b: unknown) => {
    const o = obj(b);
    if (!o) return;
    const values = obj(o.values);
    if (values) out.push({ field: str(values.field), value: values.value, time: o.time });
    if (Array.isArray(o.entry))
      for (const e of o.entry) {
        const eo = obj(e);
        for (const c of Array.isArray(eo?.changes) ? eo!.changes : []) {
          const co = obj(c);
          if (co) out.push({ field: str(co.field), value: co.value, time: eo!.time });
        }
      }
  };
  if (Array.isArray(body)) body.slice(0, 500).forEach(one);
  else one(body);
  return out;
}

export function parseThreadsWebhook(body: unknown): ThreadsWebhook {
  const fields: string[] = [];
  const replies: ThreadsReplyEvent[] = [];
  const seen = new Set<string>();
  for (const c of changes(body)) {
    const f = c.field.slice(0, 40) || "unknown";
    if (!fields.includes(f)) fields.push(f);
    if (f !== "replies") continue;
    const r = replyFrom(c.value, c.time);
    if (r && !seen.has(r.replyId)) {
      seen.add(r.replyId);
      replies.push(r);
    }
  }
  return { fields, replies };
}
