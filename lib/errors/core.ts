import { createHash } from "node:crypto";

/**
 * R1460: errors in one place (Admin, Errors). Every tagged console.error("[tag]", e) on the server, every request the
 * framework could not answer, and every error screen a browser showed is grouped by what went wrong, counted per day
 * and kept for 90 days. These are the pure parts: scrubbing secrets and personal data out, and the fingerprint that
 * puts the same bug in one row however many times it happens. The database side is lib/errors/server.ts.
 */

export const ERROR_KINDS = ["server", "browser"] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];
export const MAX_TITLE = 300;
export const MAX_STACK = 4000;
export const MAX_PATH = 300;
export const HITS_KEPT = 20; // per group
export const HIT_DAYS = 14;
export const DAY_DAYS = 30;
export const GROUP_DAYS = 90;

export interface ErrorInput {
  kind: ErrorKind;
  /** The log tag without brackets ("route", "sweep"), "request" for onRequestError, "browser" for the error screens. */
  source: string;
  title: string;
  stack?: string | null;
  path?: string | null;
  digest?: string | null;
  userId?: string | null;
  at?: Date;
}

/** Keys, tokens, signed URLs, emails and card-like numbers never reach the database. */
export function scrub(text: string, max = MAX_STACK) {
  // R1460 review: cut to size first, so a huge report can't make the patterns below run long.
  return String(text)
    .slice(0, max)
    .replace(/((?:bearer|basic)\s+)[\w.\-~+/]+=*/gi, "$1[redacted]")
    .replace(/((?:key|token|secret|password|signature|sig|code|auth|session|sid|jwt|credential|x-amz-[a-z-]+)=)[^&\s"']+/gi, "$1[redacted]")
    .replace(/\b(sk|pk|re|rk|whsec|ghp|gho|xox[abp])_[A-Za-z0-9_-]{12,}/g, "[redacted]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]")
    .replace(/\bAIza[\w-]{35}/g, "[redacted]")
    .replace(/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, "[jwt]")
    .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g, "[email]")
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, "[number]")
    .slice(0, max);
}

/** A path as a route: no query, no fragment, capped. */
export function cleanPath(p: string | null | undefined) {
  if (!p) return null;
  let s = String(p);
  try {
    if (/^https?:\/\//i.test(s)) s = new URL(s).pathname;
  } catch {
    /* keep as given */
  }
  s = s.split(/[?#]/)[0];
  return s.startsWith("/") ? scrub(s, MAX_PATH) : null;
}

const TAG_RE = /^\[([a-z0-9][a-z0-9 :_.-]{0,39})\](?:\s+([\s\S]*))?$/i;
/** "[route]" -> "route"; "[social-x] publish failed" -> "social-x" (the rest is part of the message). Else not ours. */
export function tagOf(first: unknown): string | null {
  return splitTag(first)?.tag ?? null;
}
function splitTag(first: unknown): { tag: string; rest: string } | null {
  if (typeof first !== "string") return null;
  const m = TAG_RE.exec(first.trim());
  return m ? { tag: m[1].toLowerCase(), rest: (m[2] ?? "").trim() } : null;
}

/** console.error("[tag]", ...rest) as an error: the first Error found is the title and stack; else the text. */
export function fromArgs(args: unknown[]): Omit<ErrorInput, "kind"> | null {
  const head = splitTag(args[0]);
  if (!head) return null;
  const source = head.tag;
  const rest = head.rest ? [head.rest, ...args.slice(1)] : args.slice(1);
  const err = rest.find((a): a is Error => a instanceof Error);
  // "POST /api/posts" (lib/http route(), lib/admin/route) is where it happened, not part of what happened.
  let path: string | null = null;
  const words = rest
    .filter((a) => a !== err)
    .filter((a) => {
      const m = typeof a === "string" ? /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\/\S*)$/.exec(a) : null;
      if (m && !path) path = cleanPath(m[1]);
      return !m;
    })
    .map((a) => (typeof a === "string" ? a : typeof a === "number" || typeof a === "boolean" ? String(a) : a instanceof Error ? a.message : ""))
    .filter(Boolean)
    .join(" ");
  if (err) {
    const title = `${err.name || "Error"}: ${err.message || "(no message)"}`;
    return { source, path, title: scrub(words ? `${title} (${words})` : title, MAX_TITLE), stack: scrub(err.stack ?? "") };
  }
  if (!words.trim()) return { source, path, title: `[${source}] logged an error`, stack: null };
  const [line, ...more] = words.split("\n");
  return { source, path, title: scrub(line, MAX_TITLE), stack: more.length ? scrub(more.join("\n")) : null };
}

/** The changing parts of a message (ids, numbers, quoted values) as placeholders, so one bug is one group. */
export function normalizeTitle(t: string) {
  return t
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\bc[a-z0-9]{20,30}\b/g, "<id>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/https?:\/\/[^\s)'"]+/g, "<url>")
    .replace(/"[^"]{0,200}"|'[^']{0,200}'|`[^`]{0,200}`/g, "<q>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

/** A frame's file without the line and column, the query, the build hash, or the folders above the app. */
function framePlace(loc: string) {
  const p = loc
    .replace(/:\d+(?::\d+)?$/, "")
    .replace(/\?[^\s)]*/g, "")
    .replace(/[-.][0-9a-f]{8,}(?=\.js)/gi, "")
    .replace(/\\/g, "/")
    .replace(/^[a-z]+:\/\/[^/]+/i, "");
  const next = p.indexOf("/.next/");
  if (next >= 0) return p.slice(next + 1);
  const ours = p.match(/^.*\/((?:app|lib|components|workers)\/.*)$/); // the last of our folders in the path
  return ours ? ours[1] : p;
}

/** The top frames that are ours (not node_modules, not node internals), without line numbers or build hashes. */
export function topFrames(stack: string | null | undefined, take = 3) {
  if (!stack) return [];
  const out: string[] = [];
  for (const raw of stack.split("\n")) {
    const l = raw.trim();
    // "at fn (place)" (V8) or "fn@place:1:2" (Firefox, Safari); a message line that only holds an "@" is not a frame.
    if (!l.startsWith("at ") && !/^\S*@\S+:\d+/.test(l)) continue;
    // Numbered build chunks are renamed between deploys; frames there would split one bug into a row per release.
    if (/node_modules|node:internal|<anonymous>|\(native\)|[\\/]chunks[\\/]|webpack-runtime/.test(l)) continue;
    const body = l.replace(/^at\s+/, "");
    // "fn (place)" or just "place"; a place can hold brackets of its own (app/(studio)/...).
    const m = body.match(/^((?:async |new )?\S+(?: \[as \S+\])?)\s+\((.+)\)$/);
    const place = framePlace(m ? m[2] : body);
    out.push(m ? `${m[1]} (${place})` : place);
    if (out.length >= take) break;
  }
  return out;
}

export function fingerprintOf(e: Pick<ErrorInput, "kind" | "source" | "title" | "stack">) {
  const key = [e.kind, e.source, normalizeTitle(e.title), ...topFrames(e.stack)].join("|");
  return createHash("sha1").update(key).digest("hex").slice(0, 20);
}

/** UTC day key for the per-day counts. */
export const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** The last n UTC days, oldest first, for the bars. */
export function lastDays(n: number, now = new Date()) {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(dayKey(new Date(now.getTime() - i * 86_400_000)));
  return out;
}
