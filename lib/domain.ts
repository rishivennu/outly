// Shared domain vocabulary. Safe to import from client and server.

import { X_EMOJI } from "./x-emoji";
import { X_KNOWN_TLDS, X_UNICODE_TLDS } from "./x-tld";
import { graphemeCount } from "./social/bluesky-text";
import { littleTextLength } from "./social/linkedin-text";

export const PLATFORMS = ["instagram", "youtube", "x", "tiktok", "threads", "facebook", "linkedin", "bluesky", "telegram"] as const;
export type Platform = (typeof PLATFORMS)[number];
/** Always offered in the studio (they were first). */
export const CORE_PLATFORMS = ["instagram", "youtube", "x"] as const;
/** Real publishers exist; each switches on the moment an admin saves its app keys (Admin > Social platforms). */
export const EXTRA_PLATFORMS = ["tiktok", "threads", "facebook", "linkedin"] as const;
export type AnyPlatform = Platform;
export const isCorePlatform = (p: string) => (CORE_PLATFORMS as readonly string[]).includes(p);
/** R1426/R1427: no app keys. They connect with a form (app password, bot token) and stay off until an admin turns each on. */
export const CREDENTIAL_PLATFORMS = ["bluesky", "telegram"] as const;
export type CredentialPlatform = (typeof CREDENTIAL_PLATFORMS)[number];
export const isCredentialPlatform = (p: string): p is CredentialPlatform => (CREDENTIAL_PLATFORMS as readonly string[]).includes(p);
/**
 * The first Outlly app version whose draft save sends Bluesky and Telegram. An older app saves the destinations it
 * knows, so its save leaves these targets as they are. null: no app version sends them yet.
 */
export const CREDENTIAL_PLATFORMS_APP_VERSION: string | null = null;
/** Does an app at `version` ("x.y.z") send the credential platforms in its saves? */
export function appSendsCredentialPlatforms(version: string, since: string | null = CREDENTIAL_PLATFORMS_APP_VERSION) {
  if (!since) return false;
  const a = version.split(".").map(Number), b = since.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

export type PostStatus = "draft" | "scheduled" | "publishing" | "published" | "partial" | "failed";
export type TargetStatus = "pending" | "queued" | "uploading" | "processing" | "published" | "failed";
export type MediaStatus = "uploaded" | "processing" | "ready" | "failed";
export type AccountStatus = "connected" | "needs_reconnect" | "disconnected";

/** Every code a destination can fail with. A list (not only a type) so the OpenAPI document and its drift test read it. */
export const ERROR_CODES = [
  "AUTH_EXPIRED",
  "RATE_LIMITED",
  "MEDIA_REJECTED",
  "NETWORK",
  "PLATFORM_DOWN",
  "NOT_CONNECTED",
  "DUPLICATE",
  "FORBIDDEN",
  "NEEDS_APPROVAL",
  "CANCELED",
  "OUT_OF_CREDITS",
  /** R1426/R1427: an admin has the platform switched off, so the worker did not send it. Not retried by the worker. */
  "PLATFORM_OFF",
  "TOO_LONG",
  /** R1619: a scheduled post picked up too long after its time (Outlly was down or the post waited): not sent, the creator decides. */
  "MISSED_SLOT",
  "UNKNOWN",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** R1426/R1427: every full platform list (an `enum` holding all of PLATFORMS) in a JSON schema, without the platforms in `off`. */
export function withoutPlatforms(node: unknown, off: readonly string[]): unknown {
  if (!off.length) return node;
  if (Array.isArray(node)) return node.map((x) => withoutPlatforms(x, off));
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    const isPlatformList = k === "enum" && Array.isArray(v) && PLATFORMS.every((p) => v.includes(p));
    out[k] = isPlatformList ? (v as unknown[]).filter((p) => typeof p !== "string" || !off.includes(p)) : withoutPlatforms(v, off);
  }
  return out;
}

export interface PlatformMeta {
  id: Platform;
  name: string;
  format: string; // "Reel", "Short", "Post"
  /** CSS custom property name for the brand accent */
  colorVar: string;
  gradient: string; // tailwind gradient classes
  captionLimit: number;
  titleLimit?: number;
  maxDurationSec: number;
  hashtagStyle: "many" | "few" | "none";
}

export const PLATFORM_META: Record<Platform, PlatformMeta> = {
  instagram: {
    id: "instagram",
    name: "Instagram",
    format: "Reel",
    colorVar: "--instagram",
    gradient: "from-[#f58529] via-[#dd2a7b] to-[#8134af]",
    captionLimit: 2200,
    maxDurationSec: 900,
    hashtagStyle: "many",
  },
  youtube: {
    id: "youtube",
    name: "YouTube",
    format: "Short",
    colorVar: "--youtube",
    gradient: "from-[#ff4d4d] to-[#c4002b]",
    captionLimit: 5000,
    titleLimit: 100,
    maxDurationSec: 180,
    hashtagStyle: "few",
  },
  x: {
    id: "x",
    name: "X",
    format: "Post",
    colorVar: "--x",
    gradient: "from-[#3a3a3a] to-[#0a0a0a]",
    captionLimit: 280,
    maxDurationSec: 140,
    hashtagStyle: "none",
  },
  tiktok: {
    id: "tiktok",
    name: "TikTok",
    format: "Video",
    colorVar: "--tiktok",
    gradient: "from-[#25f4ee] via-[#111111] to-[#fe2c55]",
    captionLimit: 2200,
    maxDurationSec: 600,
    hashtagStyle: "many",
  },
  threads: {
    id: "threads",
    name: "Threads",
    format: "Post",
    colorVar: "--threads",
    gradient: "from-[#2b2b2b] to-[#000000]",
    captionLimit: 500,
    maxDurationSec: 300,
    hashtagStyle: "few",
  },
  facebook: {
    id: "facebook",
    name: "Facebook",
    format: "Reel",
    colorVar: "--facebook",
    gradient: "from-[#4f9cff] to-[#0b5bd3]",
    captionLimit: 5000,
    maxDurationSec: 90,
    hashtagStyle: "few",
  },
  linkedin: {
    id: "linkedin",
    name: "LinkedIn",
    format: "Video",
    colorVar: "--linkedin",
    gradient: "from-[#2d8fd5] to-[#004182]",
    captionLimit: 3000,
    titleLimit: 200,
    maxDurationSec: 600,
    hashtagStyle: "few",
  },
  bluesky: {
    id: "bluesky",
    name: "Bluesky",
    format: "Post",
    colorVar: "--bluesky",
    gradient: "from-[#3d9bff] to-[#0560d6]",
    captionLimit: 300,
    maxDurationSec: 600,
    hashtagStyle: "few",
  },
  telegram: {
    id: "telegram",
    name: "Telegram",
    format: "Post",
    colorVar: "--telegram",
    gradient: "from-[#3fb6ee] to-[#1d8ccc]",
    captionLimit: 4096,
    // Telegram caps a bot's video by size (50 MB), not length. Infinity: no duration check ever fires or shows a number.
    maxDurationSec: Number.POSITIVE_INFINITY,
    hashtagStyle: "few",
  },
};

/** Where Outlly can post the creator's first comment (on X and Threads it is a reply to the post). Limit = the platform's comment length. */
export const FIRST_COMMENT_LIMIT: Partial<Record<Platform, number>> = { instagram: 2200, youtube: 10000, x: 280, threads: 500 };
export const supportsFirstComment = (p: string): p is Platform => p in FIRST_COMMENT_LIMIT;
/** R1505: the longest reply to a comment each platform takes, counted the way it counts (platformLength). */
export const REPLY_LIMIT: Partial<Record<Platform, number>> = { ...FIRST_COMMENT_LIMIT, facebook: 8000, tiktok: 150, linkedin: 1250, bluesky: 300, telegram: 4096 };
export const replyLimit = (p: string) => REPLY_LIMIT[p as Platform] ?? 1000;
const FIRST_COMMENT_IS_REPLY: readonly string[] = ["x", "threads"];
export const firstCommentIsReply = (p: string) => FIRST_COMMENT_IS_REPLY.includes(p);
export const firstCommentLabel = (p: string) => (firstCommentIsReply(p) ? "First reply" : "First comment");

/**
 * R1434: Threads counts an emoji as its UTF-8 bytes toward the 500 (developers.facebook.com/docs/threads/posts).
 * Every part of an emoji sequence counts its bytes (ZWJ, variation selectors, skin tones, flags, keycaps, tags), so
 * the count is never lower than Threads'. R1436: any other code point above U+FFFF (math letters, rare scripts) also
 * counts its 4 bytes: Threads documents only emoji, so the count stays on the safe side (never below code points,
 * code units or bytes). Anything else is 1 per code point. Other platforms keep .length.
 */
const EMOJI_PART = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u200D\uFE00-\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/u;
const utf8Bytes = (cp: number) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);
const threadsCount = (s: string) => {
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    n += cp > 0xffff || EMOJI_PART.test(ch) ? utf8Bytes(cp) : 1;
  }
  return n;
};
/**
 * R1435: X counts a post the way twitter-text 3.1.0 does (config/v3.json, parseTweet.js, extractUrlsWithIndices.js and
 * its regexp/*.js, read 12-09). The text is normalized to NFC; a link counts 23 however long it is; an emoji the library
 * knows (lib/x-emoji.ts, its own regex) counts 2; every other code point in U+0000-10FF, U+2000-200D, U+2010-201F or
 * U+2032-2037 counts 1 and the rest 2. 280 is the limit (PLATFORM_META.x.captionLimit).
 * The link finder below follows the library's link regex step by step without its backtracking, with its own lists of
 * endings (lib/x-tld.ts). For an a-z ending the library does not know we count the post both ways and keep the larger
 * number, so ours stays at or above the library's and X's even if X knows a newer ending.
 */
const X_LINK_WEIGHT = 23;
const xWeightOf = (cp: number) => (cp <= 0x10ff || (cp >= 0x2000 && cp <= 0x200d) || (cp >= 0x2010 && cp <= 0x201f) || (cp >= 0x2032 && cp <= 0x2037) ? 1 : 2);
const xLiteral = (s: string) => [...s].reduce((n, c) => n + xWeightOf(c.codePointAt(0)!), 0);

/** The library's character classes (regexp/spaces, validDomainChars, validUrlPrecedingChars, ...), one UTF-16 unit at a time. */
const X_SPACE = /[\t-\r \x85\xa0\u1680\u180e\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
const X_NOT_DOMAIN = /[!'#%&()*+,\\\-./:;<=>?@[\]^_{|}~$\t-\r \x85\xa0\u1680\u180e\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufffe\ufeff\uffff\u202a-\u202e\u061c\u200e\u200f\u2066-\u2069]/;
const X_BAD_BEFORE = /[a-z0-9@\uff20$#\uff03\ufffe\ufeff\uffff]/i;
const X_LATIN = "\\xc0-\\xd6\\xd8-\\xf6\\xf8-\\xff\\u0100-\\u024f\\u0253\\u0254\\u0256\\u0257\\u0259\\u025b\\u0263\\u0268\\u026f\\u0272\\u0289\\u028b\\u02bb\\u0300-\\u036f\\u1e00-\\u1eff";
const X_ASCII_LABEL = new RegExp(`[a-z0-9\\-${X_LATIN}]`, "i");
const X_PATH = new RegExp(`[a-z\\u0400-\\u04ff0-9!*';:=+,.$/%#[\\]\\-\\u2013_~@|&${X_LATIN}]`, "i");
const X_PATH_END = new RegExp(`[+\\-a-z\\u0400-\\u04ff0-9=_#/${X_LATIN}]`, "i");
const X_QUERY = /[a-z0-9!?*'@();:&=+$/%#[\]\-_.,~|]/i;
const X_QUERY_END = /[a-z0-9\-_&=#/]/i;
const X_AFTER_TLD = /[0-9a-z@+-]/i;
const X_PUNY = /xn--[-0-9a-z]+/iy;
const X_PROTOCOL = /https?:\/\//iy;
const X_TCO = /^https?:\/\/t\.co\/([a-z0-9]+)(?:\?[a-z0-9!?*'@();:&=+$/%#[\]\-_.,~|]*[a-z0-9\-_&=#/])?/i;
const xIsDomain = (c: string | undefined) => c !== undefined && !X_NOT_DOMAIN.test(c);
const xInHost = (c: string | undefined) => c !== undefined && (c === "_" || c === "-" || c === "." || !X_NOT_DOMAIN.test(c));

/** One thing X counts on its own: a link, an emoji, or a single code point. */
type XUnit = { from: number; to: number; weight: number };
type XMaybe = (tld: string) => boolean;

/** Length of the ending that starts at `p` (just after a dot), or 0. Unknown a-z endings are decided by `maybe`. */
function xTldAt(s: string, p: number, maybe: XMaybe) {
  let q = p;
  while (q < s.length && /[a-z]/i.test(s[q])) q++;
  if (q > p) {
    if (q < s.length && X_AFTER_TLD.test(s[q])) return xPunyAt(s, p);
    const t = s.slice(p, q).toLowerCase();
    return X_KNOWN_TLDS.has(t) || (t.length > 1 && maybe(t)) ? q - p : xPunyAt(s, p);
  }
  if (p < s.length && s.charCodeAt(p) > 0x7f)
    for (const t of xUnicodeTlds().get(s[p].toLowerCase()) ?? [])
      if (s.slice(p, p + t.length).toLowerCase() === t && !(p + t.length < s.length && X_AFTER_TLD.test(s[p + t.length]))) return t.length;
  return 0;
}
let xUnicodeByFirst: Map<string, string[]> | null = null;
/** The library's non a-z endings grouped by first character, in its order. */
function xUnicodeTlds() {
  if (!xUnicodeByFirst) {
    xUnicodeByFirst = new Map();
    for (const t of X_UNICODE_TLDS) xUnicodeByFirst.set(t[0], [...(xUnicodeByFirst.get(t[0]) ?? []), t]);
  }
  return xUnicodeByFirst;
}
function xPunyAt(s: string, p: number) {
  X_PUNY.lastIndex = p;
  const m = X_PUNY.exec(s);
  return m ? m[0].length : 0;
}

/** Unknown a-z endings in `s`: a run of two or more letters after a dot that only the library's long list could settle. */
function xUnknownTlds(s: string) {
  const out = new Set<string>();
  for (let i = s.indexOf("."); i >= 0; i = s.indexOf(".", i + 1)) {
    let q = i + 1;
    while (q < s.length && /[a-z]/i.test(s[q])) q++;
    const t = s.slice(i + 1, q).toLowerCase();
    if (t.length > 1 && !X_KNOWN_TLDS.has(t) && !(q < s.length && X_AFTER_TLD.test(s[q]))) out.add(t);
  }
  return out;
}

/** Length of a host label the way the library's punycode 1.4.1 toASCII writes it (only needed up to 64). */
function xPunyLength(label: string) {
  return label.split(/[.\u3002\uff0e\uff61]/).reduce((n, part, i) => n + (i ? 1 : 0) + (/[^\x20-\x7e]/.test(part) ? 4 + xPunyEncodedLength(part) : part.length), 0);
}
function xPunyEncodedLength(part: string) {
  const cps = [...part].map((c) => c.codePointAt(0)!);
  if (cps.length > 63) return 64;
  const basic = cps.filter((c) => c < 0x80).length;
  let out = basic + (basic ? 1 : 0);
  let n = 0x80;
  let delta = 0;
  let bias = 72;
  for (let h = basic; h < cps.length; ) {
    const m = Math.min(...cps.filter((c) => c >= n));
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta++;
      if (c !== n) continue;
      let q = delta;
      for (let k = 36; ; k += 36) {
        const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
        if (q < t) break;
        out++;
        q = Math.floor((q - t) / (36 - t));
      }
      out++;
      let d = h === basic ? Math.floor(delta / 700) : delta >> 1;
      d += Math.floor(d / (h + 1));
      let k = 0;
      for (; d > 455; k += 36) d = Math.floor(d / 35);
      bias = Math.floor(k + (36 * d) / (d + 38));
      delta = 0;
      h++;
    }
    delta++;
    n++;
  }
  return out;
}

/** The library's idna.toAscii check: false when it would refuse the host. */
function xHostOk(domain: string, maybe: XMaybe) {
  if (domain.startsWith("xn--") && !xAsciiDomains(domain, maybe).length) return false;
  return domain.split(".").every((l) => {
    const n = xPunyLength(l);
    return n >= 1 && n <= 63;
  });
}

/** regexp/validAsciiDomain run over a host: the plain hosts a link without http:// is cut down to. */
function xAsciiDomains(d: string, maybe: XMaybe): [number, number][] {
  const out: [number, number][] = [];
  for (let p = 0; p < d.length; ) {
    if (!X_ASCII_LABEL.test(d[p])) {
      p++;
      continue;
    }
    let q = p;
    let end = -1;
    for (;;) {
      let r = q;
      while (r < d.length && X_ASCII_LABEL.test(d[r])) r++;
      if (r === q || d[r] !== ".") {
        q = r;
        break;
      }
      const t = xTldAt(d, r + 1, maybe);
      if (t) end = r + 1 + t;
      q = r + 1;
    }
    if (end > 0) {
      out.push([p, end]);
      p = end;
    } else p = Math.max(q, p + 1);
  }
  return out;
}

/**
 * The hosts in `s`, as labels, so that "the longest host that starts here" is a lookup and a long run of dots stays linear.
 * A host is labels joined by dots: every label but the last two may hold "_", the one before the ending may not.
 */
function xHostTable(s: string, maybe: XMaybe) {
  const label = new Int32Array(s.length).fill(-1);
  const start: number[] = [];
  const end: number[] = [];
  const run: number[] = [];
  const under: number[] = [];
  for (let i = 0, r = 0; i < s.length; i++) {
    if (!xInHost(s[i])) continue;
    for (;;) {
      const from = i;
      let u = -1;
      while (i < s.length && xInHost(s[i]) && s[i] !== ".") {
        if (s[i] === "_") u = i;
        label[i++] = start.length;
      }
      if (i < s.length && s[i] === ".") label[i] = start.length;
      start.push(from);
      end.push(i);
      run.push(r);
      under.push(u);
      if (i < s.length && s[i] === ".") {
        i++;
        continue;
      }
      break;
    }
    r++;
  }
  const L = start.length;
  const dotAfter = (j: number) => end[j] < s.length && s[end[j]] === "." && j + 1 < L && run[j + 1] === run[j];
  const sub = (j: number, from: number) => end[j] > from && xIsDomain(s[from]) && xIsDomain(s[end[j] - 1]) && dotAfter(j);
  const tld = start.map((p, j) => (j > 0 && run[j - 1] === run[j] ? xTldAt(s, p, maybe) : 0));
  const stop = new Int32Array(L);
  for (let j = L - 1; j >= 0; j--) stop[j] = sub(j, start[j]) && j + 1 < L && run[j + 1] === run[j] ? stop[j + 1] : j;
  const lastGood = new Int32Array(L);
  for (let j = 0; j < L; j++) {
    const good = j > 0 && run[j - 1] === run[j] && tld[j] > 0 && sub(j - 1, start[j - 1]) && under[j - 1] < 0;
    lastGood[j] = good ? j : j > 0 && run[j - 1] === run[j] ? lastGood[j - 1] : -1;
  }
  /** End of the longest host starting at `from`, or -1. */
  return (from: number) => {
    const j = from < s.length ? label[from] : -1;
    if (j < 0 || !sub(j, from)) return -1;
    const best = lastGood[stop[j + 1]];
    if (best > j + 1) return start[best] + tld[best];
    return tld[j + 1] > 0 && under[j] < from ? start[j + 1] + tld[j + 1] : -1;
  };
}

/** Where the path after a host ends (regexp/validUrlPath: balanced brackets one level deep, a path ends on a letter, digit or /). */
function xPathEnd(s: string, from: number) {
  let last = from;
  let depth = 0;
  let inner = 0;
  let nested = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === "(") {
      if (depth === 0) [depth, inner, nested] = [1, 0, false];
      else if (depth === 1 && !nested) [depth, inner] = [2, 0];
      else break;
    } else if (c === ")") {
      if (depth === 2 && inner > 0) [depth, nested] = [1, true];
      else if (depth === 1 && (inner > 0 || nested)) {
        depth = 0;
        last = i + 1;
      } else break;
    } else if (X_PATH.test(c)) {
      if (depth) inner++;
      else if (X_PATH_END.test(c)) last = i + 1;
    } else break;
  }
  return last;
}

/** Where a query (after "?") ends, or `from` when there is no valid one. */
function xQueryEnd(s: string, from: number) {
  let last = from;
  for (let i = from + 1; i < s.length && X_QUERY.test(s[i]); i++) if (X_QUERY_END.test(s[i])) last = i + 1;
  return last;
}

/**
 * extractUrlsWithIndices over one piece of text that holds no space. `first`: the piece starts the post.
 * Each link is [start, end of what parseTweet counts as the link, end of the text the library marks as the link]: a link
 * without http:// whose host is cut down to its plain part keeps the full span but is counted for the shorter length.
 */
function xLinks(s: string, first: boolean, maybe: XMaybe): [number, number, number][] {
  if (!s.includes(".")) return [];
  const hostEnd = xHostTable(s, maybe);
  const links: [number, number, number][] = [];
  const tryAt = (before: string, from: number) => {
    X_PROTOCOL.lastIndex = from;
    const proto = X_PROTOCOL.exec(s)?.[0].length ?? 0;
    let host = from + proto;
    let hostTo = proto ? hostEnd(host) : -1;
    if (hostTo < 0) {
      host = from;
      hostTo = hostEnd(host);
      if (hostTo < 0) return -1;
    }
    const withProtocol = host > from;
    let e = hostTo;
    if (s[e] === ":" && /[0-9]/.test(s[e + 1] ?? "")) while (/[0-9]/.test(s[++e] ?? ""));
    const pathFrom = e;
    if (s[e] === "/") e = xPathEnd(s, e + 1);
    const hasPath = e > pathFrom;
    if (s[e] === "?") e = xQueryEnd(s, e);
    const domain = s.slice(host, hostTo);
    if (!xHostOk(domain, maybe) || (withProtocol ? proto : 8) + e - from > 4096) return e;
    if (withProtocol) {
      const url = s.slice(from, e);
      const tco = X_TCO.exec(url);
      if (tco && tco[1].length > 40) return e;
      const to = from + (tco ? tco[0].length : url.length);
      links.push([from, to, to]);
      return e;
    }
    if (/[-_./]$/.test(before)) return e;
    const plain = xAsciiDomains(domain, maybe);
    plain.forEach(([a, b], i) => {
      const last = i === plain.length - 1 && hasPath;
      links.push([host + a, host + (last ? b + e - hostTo : b), last ? e : host + b]);
    });
    return e;
  };
  for (let a = first ? 0 : -1; a < s.length; a++) {
    let e = -1;
    if (a < 0) e = tryAt(" ", 0);
    else {
      if (!X_BAD_BEFORE.test(s[a])) e = tryAt(s[a], a + 1);
      if (e < 0 && a === 0 && first) e = tryAt("", 0);
    }
    if (e >= 0) a = e - 1;
  }
  return links;
}

/** parseTweet's walk over one piece: a link where one starts, else an emoji where one starts, else one code point. */
function xUnitsOf(s: string, first: boolean, maybe: XMaybe, emoji: Map<number, number>, withLinks = true, noCut?: Set<number>): XUnit[] {
  const found = withLinks ? xLinks(s, first, maybe) : [];
  const links = new Map(found.map(([a, b]) => [a, b]));
  for (const [, b, c] of found) for (let i = b; i < c; i++) noCut?.add(i);
  const units: XUnit[] = [];
  for (let i = 0; i < s.length; ) {
    const link = links.get(i);
    const em = emoji.get(i);
    const cp = s.codePointAt(i)!;
    const to = link ?? em ?? i + (cp > 0xffff ? 2 : 1);
    units.push({ from: i, to, weight: link !== undefined ? X_LINK_WEIGHT : em !== undefined ? 2 : xWeightOf(cp) });
    i = to;
  }
  return units;
}

const X_MAX_UNKNOWN = 6;
const X_MAX_WORK = 12_000;
/**
 * One piece counted for every way the unknown endings in it could fall, keeping the largest total, plus the places a cut
 * may go (a boundary in every one of those readings). With more than X_MAX_UNKNOWN unknown endings in one piece, or a
 * piece so long that counting every reading would stall the editor, we give up on precision: every dot may start a
 * link. Every link holds a dot, so letters plus 23 per dot is never below any reading, of the piece or of any start of
 * it; a cut can then still go at every boundary outside the library's own links and emoji.
 */
function xPiece(s: string, first: boolean): { weight: number; cuts: number[]; upTo: Map<number, number> } {
  const emoji = new Map<number, number>();
  X_EMOJI.lastIndex = 0;
  if (/[#*0-9\u0080-\uffff]/.test(s)) for (let m = X_EMOJI.exec(s); m; m = X_EMOJI.exec(s)) emoji.set(m.index, X_EMOJI.lastIndex);
  const unknown = [...xUnknownTlds(s)];
  if (unknown.length > X_MAX_UNKNOWN || (unknown.length > 0 && s.length * 2 ** unknown.length > X_MAX_WORK)) {
    const upTo = new Map<number, number>();
    let weight = 0;
    for (const u of xUnitsOf(s, first, () => false, emoji, false)) {
      upTo.set(u.from, weight);
      weight += u.weight + (s[u.from] === "." ? X_LINK_WEIGHT : 0);
    }
    const noCut = new Set<number>();
    const cuts = xUnitsOf(s, first, () => false, emoji, true, noCut).map((u) => u.from).filter((c) => !noCut.has(c) && upTo.has(c));
    return { weight, cuts, upTo };
  }
  let weight = 0;
  let cuts: number[] | null = null;
  const upTo = new Map<number, number>();
  for (let mask = 0; mask < 1 << unknown.length; mask++) {
    const on = new Set(unknown.filter((_, i) => mask & (1 << i)));
    const noCut = new Set<number>();
    const units = xUnitsOf(s, first, (t) => on.has(t), emoji, true, noCut);
    let n = 0;
    for (const u of units) {
      upTo.set(u.from, Math.max(upTo.get(u.from) ?? 0, n));
      n += u.weight;
    }
    weight = Math.max(weight, n);
    // mask 0 is the library's own reading (lib/x-tld.ts carries its whole list): cut only where it would.
    if (mask === 0) cuts = units.map((u) => u.from).filter((c) => !noCut.has(c));
  }
  return { weight, cuts: cuts!, upTo };
}

/** The NFC text split into pieces with no space (a link or an emoji never holds one) and the spaces between them. */
function xPieces(raw: string) {
  const s = typeof raw.normalize === "function" ? raw.normalize() : raw;
  const pieces: { from: number; to: number; space: boolean }[] = [];
  for (let i = 0; i < s.length; ) {
    const space = X_SPACE.test(s[i]);
    let j = i + 1;
    if (!space) while (j < s.length && !X_SPACE.test(s[j])) j++;
    pieces.push({ from: i, to: j, space });
    i = j;
  }
  return { s, pieces };
}

function xCount(raw: string) {
  const { s, pieces } = xPieces(raw);
  return pieces.reduce((n, p) => n + (p.space ? xWeightOf(s.charCodeAt(p.from)) : xPiece(s.slice(p.from, p.to), p.from === 0).weight), 0);
}

/** Grapheme starts in `s` (cut only there), with a joiner aware fallback on a runtime with no Intl.Segmenter. */
function xGraphemeStarts(s: string) {
  const out = new Set<number>([0]);
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    for (const g of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)) out.add(g.index);
    return out;
  }
  const joins = (c: string) => c === "\u200D" || /[\uFE00-\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}\p{M}]/u.test(c);
  let i = 0;
  let prev = "";
  for (const c of s) {
    if (!(joins(c) || prev === "\u200D")) out.add(i);
    prev = c;
    i += c.length;
  }
  return out;
}

/** False when `pos` sits inside a grapheme that began before it (a stray joiner or mark after a space, LF after CR). */
function xStartsGrapheme(s: string, pos: number) {
  const from = Math.max(0, pos - 2);
  return xGraphemeStarts(s.slice(from, pos + 2)).has(pos - from);
}

/** The longest start of `raw` (as NFC) that X counts within `limit`, cut only between whole links, emoji and graphemes. */
function xCut(raw: string, limit: number, notWhole = false): string {
  const { s, pieces } = xPieces(raw);
  // A cut at the start of piece k; when its first character holds on to the one before (a stray joiner after a space),
  // the longest earlier cut of the text before it.
  const before = (k: number) => (k === 0 || xStartsGrapheme(s, pieces[k].from) ? s.slice(0, pieces[k].from) : xCut(s.slice(0, pieces[k].from), limit, true));
  let n = 0;
  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k];
    const text = s.slice(p.from, p.to);
    const piece = p.space ? null : xPiece(text, p.from === 0);
    const w = piece ? piece.weight : xWeightOf(s.charCodeAt(p.from));
    if (n + w <= limit && !(notWhole && k === pieces.length - 1)) {
      n += w;
      continue;
    }
    if (!piece) return before(k);
    // Every reading's running total is known at each place a cut may go and only grows along the piece, so halving
    // finds the place. The prefix is then counted on its own (a shorter text can read differently): we step back
    // until it fits, then try a few places further on, since the running total can be above the prefix's own count.
    const room = limit - n;
    let last = 0;
    for (let hi = piece.cuts.length - 1; last < hi; ) {
      const mid = (last + hi + 1) >> 1;
      if (piece.upTo.get(piece.cuts[mid])! <= room) last = mid;
      else hi = mid - 1;
    }
    const near = piece.cuts.slice(0, last + 10);
    const graphemes = xGraphemeStarts(text.slice(0, near[near.length - 1] + 16));
    const cuts = near.filter((c) => graphemes.has(c));
    const fits = (i: number) => n + xPiece(text.slice(0, cuts[i]), p.from === 0).weight <= limit;
    let i = cuts.length - 1;
    while (i > 0 && piece.upTo.get(cuts[i])! > room) i--;
    for (let tries = 0; i > 0 && tries < 8 && !fits(i); tries++) i--;
    if (i > 0 && !fits(i)) {
      let lo = 0;
      let hi = i - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (fits(mid)) lo = mid;
        else hi = mid - 1;
      }
      i = lo;
      while (i > 0 && !fits(i)) i--;
    }
    for (let tries = 0; tries < 8 && i + 1 < cuts.length && fits(i + 1); tries++) i++;
    return cuts[i] ? s.slice(0, p.from + cuts[i]) : before(k);
  }
  return s;
}

export function platformLength(p: string, text: string) {
  if (p === "threads") return threadsCount(text);
  if (p === "x") return xCount(text);
  // R1425/R1426: Bluesky counts graphemes; LinkedIn counts the backslashes its markup escapes add.
  if (p === "bluesky") return graphemeCount(text);
  if (p === "linkedin") return littleTextLength(text);
  return text.length;
}
/** The longest start of `text` that fits `limit` as `p` counts it. Threads and X cut between whole emoji and never inside a link; on X the answer is the NFC text, which is what X counts. */
/** No Intl.Segmenter (old runtimes): cut by code points, then drop a dangling joiner, selector or half a flag. */
function cutByCodePoints(text: string, limit: number) {
  const cps: string[] = [];
  let n = 0;
  for (const ch of text) {
    const c = threadsCount(ch);
    if (n + c > limit) break;
    cps.push(ch);
    n += c;
  }
  const isRI = (ch: string) => /[\u{1F1E6}-\u{1F1FF}]/u.test(ch);
  for (;;) {
    const last = cps[cps.length - 1];
    if (last === undefined) break;
    if (last === "\u200D" || /[\uFE00-\uFE0F]/.test(last) || /[\u{E0020}-\u{E007F}]/u.test(last)) {
      cps.pop();
      continue;
    }
    let ri = 0;
    while (ri < cps.length && isRI(cps[cps.length - 1 - ri])) ri++;
    if (ri % 2 === 1) {
      cps.pop();
      continue;
    }
    break;
  }
  return cps.join("");
}

export function platformCut(p: string, text: string, limit: number) {
  if (p === "x") return xCut(text, limit);
  if (p !== "threads") return text.slice(0, Math.max(0, limit));
  if (threadsCount(text) <= limit) return text;
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return cutByCodePoints(text, limit);
  let out = "";
  let n = 0;
  for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)) {
    const c = threadsCount(segment);
    if (n + c > limit) break;
    out += segment;
    n += c;
  }
  return out;
}

/**
 * Why a platform's number can differ from the letters the creator sees, as one short clause. Only where it is true:
 * Threads counts an emoji as its bytes (R1434) and X weighs some letters double and every link as 23 (R1435).
 */
const COUNT_CLAUSE: Partial<Record<Platform, string>> = {
  threads: "counts an emoji as more than one",
  x: "counts some letters as two and every link as 23",
};
/** R1436: Threads text with no emoji that still counts more (a letter above U+FFFF, such as math bold). */
const THREADS_RARE_CLAUSE = "counts some rare letters and symbols as more than one";
const clauseFor = (p: Platform, text: string) => (p === "threads" && ![...text].some((ch) => EMOJI_PART.test(ch)) ? THREADS_RARE_CLAUSE : COUNT_CLAUSE[p]);
/** True when this platform's count is not the number of characters in the text. */
export const countsDifferently = (p: string, text: string) => p in COUNT_CLAUSE && platformLength(p, text) !== [...text].length;
/** With `text`, the clause that fits it (Threads: emoji, or rare letters when it has no emoji). */
export const countClause = (p: Platform, text?: string) => (text === undefined ? COUNT_CLAUSE[p] : clauseFor(p, text)) ?? "";
/** One sentence to add after an over-limit message, or "" when the count matches what the creator typed. */
export const charactersOver = (n: number) => `${n} character${n === 1 ? "" : "s"} over`;
export const countNote = (p: Platform, text: string) => (countsDifferently(p, text) ? ` ${PLATFORM_META[p].name} ${clauseFor(p, text)}.` : "");

/**
 * 1083: what each platform does with a custom cover image. "upload" = its API takes the image (YouTube only from
 * verified channels); "frame" = it only picks a frame from the video; "none" = no way to set one from an app.
 */
export const COVER_SUPPORT: Record<Platform, "upload" | "frame" | "none"> = {
  youtube: "upload",
  instagram: "upload",
  facebook: "upload",
  linkedin: "upload",
  tiktok: "frame",
  x: "none",
  threads: "none",
  bluesky: "none",
  telegram: "none",
};
export const supportsCover = (p: string): p is Platform => p in COVER_SUPPORT && COVER_SUPPORT[p as Platform] === "upload";
/** Platforms that take the cover after the post is live (a separate call), not with the upload. */
export const COVER_AFTER_LIVE: readonly Platform[] = ["youtube", "facebook"];
/** The cover is stored as one JPEG; YouTube's 2 MB cap is the tightest, so it is everyone's. */
export const COVER_MAX_BYTES = 2 * 1024 * 1024;

/** Human copy for every error code. Technical detail stays behind a disclosure. */
export function humanError(platform: Platform, code: ErrorCode | string | null | undefined) {
  const name = PLATFORM_META[platform].name;
  switch (code) {
    case "AUTH_EXPIRED":
    case "NOT_CONNECTED":
      return { title: `${name} needs you to reconnect.`, action: `Reconnect ${name}`, kind: "reconnect" as const };
    case "RATE_LIMITED":
      return { title: `${name} asked us to slow down for a minute.`, action: "Let's try again", kind: "retry" as const };
    case "MEDIA_REJECTED":
      return { title: `${name} didn't take this post.`, action: "Let's try again", kind: "retry" as const };
    case "NETWORK":
    case "PLATFORM_DOWN":
      return { title: `We couldn't reach ${name} just now.`, action: "Let's try again", kind: "retry" as const };
    case "CANCELED":
      return { title: `You stopped this one before it reached ${name}.`, action: "Send it again", kind: "retry" as const };
    case "OUT_OF_CREDITS":
      // R1407: HTTP 402. X is pay-per-use: the app behind the connection had no API credit left.
      return { title: `${name} paused posts from Outlly: the ${name} app behind your connection ran out of API credit. We've been alerted.`, action: "Try again", kind: "retry" as const };
    case "TOO_LONG":
      return { title: `The text couldn't be shortened to fit ${name}'s limit, so it didn't go up. Edit it and try again.`, action: "Edit and retry", kind: "retry" as const };
    default:
      return { title: "Something got in the way.", action: "Let's try again", kind: "retry" as const };
  }
}

export const TARGET_COPY: Record<TargetStatus, string> = {
  pending: "Waiting its turn",
  queued: "Lining up…",
  uploading: "Uploading…",
  processing: "Making it ready…",
  published: "Published",
  failed: "Something got in the way",
};

/**
 * Taking a live post down from inside Outlly, per platform API:
 * delete = the API can delete it; hide = it can also be made private and public again (YouTube only);
 * app = the API refuses (Instagram, TikTok), so the creator removes it in the platform's own app.
 */
export const REMOVAL: Record<Platform, { delete: boolean; hide: boolean }> = {
  instagram: { delete: false, hide: false },
  youtube: { delete: true, hide: true },
  x: { delete: true, hide: false },
  tiktok: { delete: false, hide: false },
  threads: { delete: true, hide: false },
  facebook: { delete: true, hide: false },
  linkedin: { delete: true, hide: false },
  bluesky: { delete: true, hide: false },
  telegram: { delete: true, hide: false },
};
/** "deleting" = the platform call has started; it only stays if the save after a successful delete failed,
 *  and the next Delete click then finishes the job (still counts as live until then). */
export type RemoveMode = "deleted" | "hidden" | "deleting";

/** Statuses a creator can still stop: nothing has asked the platform to go public yet. */
export const STOPPABLE: readonly TargetStatus[] = ["pending", "queued", "uploading"];

/**
 * R1209: saved drafts are never removed automatically. An upload that no post or draft uses moves to Trash after
 * this many days, and Trash is deleted for good 30 days later (lib/storage/lifecycle.ts, run by the retention cron).
 */
export const DRAFT_TTL_DAYS = 3;

export function isPlatform(v: unknown): v is Platform {
  return typeof v === "string" && (PLATFORMS as readonly string[]).includes(v);
}

export function derivePostStatus(targets: { platformStatus: string }[], scheduled: boolean): PostStatus {
  if (targets.length === 0) return "draft";
  const s = targets.map((t) => t.platformStatus);
  if (s.every((x) => x === "published")) return "published";
  if (s.some((x) => ["queued", "uploading", "processing"].includes(x))) return "publishing";
  if (s.every((x) => x === "failed")) return "failed";
  if (s.some((x) => x === "failed")) return s.some((x) => x === "published") ? "partial" : "failed";
  if (s.every((x) => x === "pending")) return scheduled ? "scheduled" : "draft";
  return "publishing";
}
