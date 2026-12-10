/**
 * R1426: the pure half of Bluesky. Pure and client-safe, so the composer counts the same way the publisher does.
 * Limits from the app.bsky.feed.post lexicon: text "maxLength": 3000 (bytes of UTF-8) and "maxGraphemes": 300.
 * Facets from https://docs.bsky.app/docs/advanced-guides/post-richtext: "Facet ranges are indexed using byte offsets
 * into the UTF-8 encoding", "inclusive start and an exclusive end", "Facets can not overlap".
 */
export const BSKY_MAX_GRAPHEMES = 300;
export const BSKY_MAX_BYTES = 3000;
/** app.bsky.richtext.facet#tag: "maxLength": 640, "maxGraphemes": 64. */
const TAG_MAX_GRAPHEMES = 64;
const TAG_MAX_BYTES = 640;

const enc = new TextEncoder();
export const utf8Length = (s: string) => enc.encode(s).byteLength;

export function graphemeCount(s: string): number {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) return Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)).length;
  return Array.from(s).length;
}

/** The caption (or the description when there is none) with the hashtags under it, outer whitespace trimmed. */
export function blueskyText(content: { caption?: string | null; description?: string | null; hashtags?: string | null }) {
  return [content.caption?.trim() || content.description?.trim(), content.hashtags?.trim()].filter(Boolean).join("\n\n");
}

/** Null when it fits, else what to tell the creator. Bluesky refuses a longer post, so it is never cut quietly. */
export function blueskyTextIssue(text: string): string | null {
  const g = graphemeCount(text);
  if (g > BSKY_MAX_GRAPHEMES) return `Bluesky posts can have ${BSKY_MAX_GRAPHEMES} characters. This one has ${g}. Shorten it and send it again.`;
  if (utf8Length(text) > BSKY_MAX_BYTES) return "This post is too long for Bluesky once its emoji and symbols are counted. Shorten it and send it again.";
  return null;
}

export type Facet = {
  index: { byteStart: number; byteEnd: number };
  features: ({ $type: "app.bsky.richtext.facet#link"; uri: string } | { $type: "app.bsky.richtext.facet#mention"; did: string } | { $type: "app.bsky.richtext.facet#tag"; tag: string })[];
};

/** https://atproto.com/specs/handle, the reference regex. */
export const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
export const isHandle = (s: string) => s.length <= 253 && HANDLE.test(s);

const LINK = /(^|[\s(])(https?:\/\/[^\s]+)/giu;
const MENTION = /(^|[\s(])@([a-zA-Z0-9.-]+[a-zA-Z0-9])/gu;
const TAG = /(^|\s)[#\uFF03]([^\s#\uFF03]+)/gu;
const TRAIL = /[\p{P}]+$/u;

type Span = { start: number; end: number; feature: Facet["features"][number] | { mention: string } };

/** UTF-16 index -> UTF-8 byte index. */
const bytesUpTo = (s: string, i: number) => utf8Length(s.slice(0, i));

function spans(text: string): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(LINK)) {
    let uri = m[2];
    // Punctuation that ends a sentence is not part of the link; a closing bracket only when it opens none.
    while (/[.,;:!?'"]$/.test(uri) || (uri.endsWith(")") && !uri.includes("("))) uri = uri.slice(0, -1);
    try {
      new URL(uri);
    } catch {
      continue;
    }
    const start = m.index! + m[1].length;
    out.push({ start, end: start + uri.length, feature: { $type: "app.bsky.richtext.facet#link", uri } });
  }
  for (const m of text.matchAll(MENTION)) {
    const handle = m[2].replace(/\.+$/, "");
    if (!isHandle(handle)) continue;
    const start = m.index! + m[1].length;
    out.push({ start, end: start + 1 + handle.length, feature: { mention: handle.toLowerCase() } });
  }
  for (const m of text.matchAll(TAG)) {
    const tag = m[2].replace(TRAIL, "");
    // A tag needs one character that is not a digit ("#1" is a number), and the lexicon's size caps.
    if (!tag || /^\d+$/.test(tag) || graphemeCount(tag) > TAG_MAX_GRAPHEMES || utf8Length(tag) > TAG_MAX_BYTES) continue;
    const start = m.index! + m[1].length;
    out.push({ start, end: start + 1 + tag.length, feature: { $type: "app.bsky.richtext.facet#tag", tag } });
  }
  // Sorted, and the first of two overlapping spans wins (a "#x" inside a link stays part of the link).
  out.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Span[] = [];
  for (const s of out) if (!kept.length || s.start >= kept[kept.length - 1].end) kept.push(s);
  return kept;
}

/**
 * Links, mentions and hashtags as facets with UTF-8 byte offsets. A mention needs the account's DID: `resolveDid`
 * looks the handle up and a handle it can't resolve stays plain text.
 */
export async function detectFacets(text: string, resolveDid: (handle: string) => Promise<string | null>): Promise<Facet[]> {
  const facets: Facet[] = [];
  for (const s of spans(text)) {
    let feature: Facet["features"][number];
    if ("mention" in s.feature) {
      const did = await resolveDid(s.feature.mention).catch(() => null);
      if (!did) continue;
      feature = { $type: "app.bsky.richtext.facet#mention", did };
    } else feature = s.feature;
    facets.push({ index: { byteStart: bytesUpTo(text, s.start), byteEnd: bytesUpTo(text, s.end) }, features: [feature] });
  }
  return facets;
}

/** at://<did>/<collection>/<rkey> */
export function parseAtUri(uri: string): { repo: string; collection: string; rkey: string } | null {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri);
  return m ? { repo: m[1], collection: m[2], rkey: m[3] } : null;
}

/** The post's page on bsky.app: by handle when there is one, else by DID (both work there). */
export function blueskyPostUrl(handleOrDid: string, rkey: string) {
  return `https://bsky.app/profile/${encodeURIComponent(handleOrDid.replace(/^@/, "")).replace(/%3A/gi, ":")}/post/${encodeURIComponent(rkey)}`;
}

/**
 * The reference PDS makes app passwords as four groups of four base32 characters ("1234-abcd-5678-efgh",
 * randomStr(16, 'base32') in packages/pds/src/account-manager/helpers/password.ts). Anything else is not one,
 * most often the main password, so it is refused before it leaves the server.
 */
export const APP_PASSWORD = /^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/;
export const normalizeAppPassword = (s: string) => s.trim().toLowerCase();
export const isAppPasswordShape = (s: string) => APP_PASSWORD.test(normalizeAppPassword(s));

/** Handle or email as typed: no spaces, no leading "@", lower case (handles are not case-sensitive). */
export const normalizeIdentifier = (s: string) => s.trim().replace(/^@/, "").toLowerCase();

/** A JWT's payload, read without checking the signature (only the PDS that issued it can do that). */
export function jwtPayload(jwt: string): Record<string, unknown> | null {
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function jwtExpiry(jwt: string): Date | undefined {
  const exp = jwtPayload(jwt)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) ? new Date(exp * 1000) : undefined;
}
