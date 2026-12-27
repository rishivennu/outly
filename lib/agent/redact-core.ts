/** R1595: redaction for agent logs (DECISIONS 9). Caption-like bodies become { len, sha8 }; tokens, emails and phone numbers never reach a stored payload. */
import { createHash } from "node:crypto";

export type Digest = { len: number; sha8: string };

export const sha8 = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 8);
export const digest = (s: string): Digest => ({ len: s.length, sha8: sha8(s) });

/** Keys whose string values are the creator's words: kept only as length + hash. */
const BODY_KEY = /^(caption|captions|description|body|text|message|messages|prompt|reply|replies|comment|comments|title|titles|hashtags|hook|transcript|content|before|after|requested|draft|instruction|brief|find|question|answer|words|query|tags|keywords|topic|name|filename|handle|handles|note|notes|input)$/i;
/** Keys whose string values are secrets: dropped. Numbers under them (tokensIn) are counts and stay. */
const SECRET_KEY = /(token|secret|password|passwd|authorization|cookie|api[-_]?key|apikey|session|signature|credential|private[-_]?key)/i;
const EMAIL_KEY = /^(email|emails|mail|phone|phones|mobile|whatsapp)$/i;
/** R1595: keys that hold ids (id, cid, correlationId, mediaId, postIds). An id-shaped value under them is kept as it is. */
const ID_KEY = /^(?:id|ids|cid|cids|correlationId)$|[a-z0-9](?:Id|Ids)$/;
/** cuid (25 chars from "c"), canonical uuid, 32-hex correlation id. */
/** R1595: a service log names its service ({ name: "scheduledTargets" }, "bulk.preview"); a camelCase or dotted code name is not the creator's words. */
const CODE_NAME = /^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+|\.[a-z][a-zA-Z0-9]*)+$/;
const ID_SHAPE = /^(?:c[a-z0-9]{20,31}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g;
const BEARER = /\b(bearer)(\s+)[^\s;,&"']+/gi;
/** key=value and key: value pairs whose key names a secret (access_token=..., api_key: ...). */
const SECRET_PAIR = /\b([A-Za-z_-]*(?:token|secret|password|api[-_]?key))(\s*[:=]\s*)[^\s;,&"']+/gi;
/** Long opaque strings (API keys, access tokens). cuid ids are 25 chars, so this starts at 32. */
const LONG_TOKEN = /\b(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9_\-]{32,}\b/g;
/** Phone numbers: 10+ digits with optional +, spaces, dashes, dots or brackets between them. R1595: not a bare 13-digit epoch-ms stamp. */
const PHONE = /(?<![\w+])(?!1[6-9]\d{11}(?![\w]))\+?\(?\d(?:[\s().-]{0,2}\d){9,14}(?![\w])/g;

/** Free text with secrets, emails and phone numbers replaced. Not for caption bodies: those go through digest(). */
export function redactText(s: string): string {
  return s
    .replace(JWT, "[token]")
    .replace(BEARER, (_m, k: string, sep: string) => `${k}${sep}[token]`)
    .replace(SECRET_PAIR, (_m, k: string, sep: string) => `${k}${sep}[token]`)
    .replace(EMAIL, "[email]")
    .replace(LONG_TOKEN, "[token]")
    .replace(PHONE, "[phone]");
}

const MAX_DEPTH = 6;
const MAX_ITEMS = 50;

function walk(v: unknown, key: string | null, depth: number): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (typeof v === "string") {
    if (key && SECRET_KEY.test(key)) return "[redacted]";
    if (key && EMAIL_KEY.test(key)) return "[redacted]";
    if (key === "name" && CODE_NAME.test(v)) return v;
    if (key && BODY_KEY.test(key)) return digest(v);
    if (key && ID_KEY.test(key) && ID_SHAPE.test(v)) return v;
    return redactText(v);
  }
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (depth >= MAX_DEPTH) return "[deep]";
  if (Array.isArray(v)) {
    const out = v.slice(0, MAX_ITEMS).map((x) => walk(x, key, depth + 1));
    if (v.length > MAX_ITEMS) out.push(`[+${v.length - MAX_ITEMS} more]`);
    return out;
  }
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, k, depth + 1);
    return out;
  }
  return null;
}

/** A log payload safe to store and to show on the admin page. Pure: the input is not changed. */
export function redactData<T extends Record<string, unknown>>(data: T): Record<string, unknown> {
  return walk(data, null, 0) as Record<string, unknown>;
}

/** Correlation ids are uuids or cuids; anything else is not stored. */
export const isCorrelationId = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(s);
