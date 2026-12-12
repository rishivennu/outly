/**
 * R1458: tracked short links, the pure half (unit tested). A short link is outlly.com/l/<code>: a visitor who taps it
 * is counted (people only) and sent on to the creator's address. Create's "Track links" swaps the https links in a
 * caption for short ones, so each post's links have their own tap count.
 */
import { cleanBioUrl } from "@/lib/bio/core";

export const SHORT_CODE_LEN = 7;
export const SHORT_CODE_RE = /^[a-z0-9]{7}$/;
/** Links a studio may keep, and how many one "Track links" may make at once. */
export const MAX_SHORT_LINKS = 500;
export const MAX_PER_SHORTEN = 10;
/**
 * R1458 review: a new account (under a week old, or its email not proven yet) keeps far fewer, so a throwaway sign-up
 * can't turn outlly.com into a redirect service for scams.
 */
export const NEW_ACCOUNT_SHORT_LINKS = 25;
export const NEW_ACCOUNT_DAYS = 7;
export function shortCap(u: { createdAt: Date; emailVerifiedAt: Date | null }, now = Date.now()): number {
  const settled = !!u.emailVerifiedAt && now - u.createdAt.getTime() >= NEW_ACCOUNT_DAYS * 864e5;
  return settled ? MAX_SHORT_LINKS : NEW_ACCOUNT_SHORT_LINKS;
}
export const capWords = (cap: number) =>
  cap >= MAX_SHORT_LINKS
    ? `A studio keeps up to ${MAX_SHORT_LINKS} short links. Remove some you no longer use.`
    : `New accounts keep up to ${cap} short links. That goes up to ${MAX_SHORT_LINKS} once your email is proven and the account is a week old.`;
export const SHORT_LABEL_MAX = 60;

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A random code, lowercase letters and digits only (so it reads the same in any case). */
export function makeCode(rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let out = "";
  while (out.length < SHORT_CODE_LEN) {
    for (const b of rand(SHORT_CODE_LEN * 2)) {
      // 252 = 7 * 36: drop the top values so every character is equally likely.
      if (b < 252 && out.length < SHORT_CODE_LEN) out += ALPHABET[b % 36];
    }
  }
  return out;
}

export const shortPath = (code: string) => `/l/${code}`;
export const shortUrl = (site: string, code: string) => site.replace(/\/$/, "") + shortPath(code);

/** "shop.example.com/presets" for a link with no name of its own. */
export function linkName(url: string, max = SHORT_LABEL_MAX): string {
  try {
    const u = new URL(url);
    const s = (u.hostname.replace(/^www\./, "") + (u.pathname === "/" ? "" : u.pathname)).replace(/\/$/, "");
    return [...s].length > max ? [...s].slice(0, max - 1).join("") + "…" : s;
  } catch {
    return [...url].slice(0, max).join("");
  }
}

/** One link found in a caption: where it sits and what was typed. */
export interface FoundLink {
  start: number;
  end: number;
  raw: string;
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`\u00a0\u2028\u2029]+/gi;
const TRAILING = /[.,!?;:'"\u2019\u201d…]+$/;

/** Cut the punctuation a sentence puts after a link, and a closing bracket that isn't the link's own. */
function trimEnd(raw: string): string {
  let s = raw;
  for (;;) {
    const before = s;
    s = s.replace(TRAILING, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
      if (s.endsWith(close) && s.split(open).length < s.split(close).length) s = s.slice(0, -1);
    }
    if (s === before) return s;
  }
}

/** Is this one of ours already (a short link or a link-in-bio page)? Those are never shortened again. */
export function isOwnLink(url: string, site: string): boolean {
  try {
    const u = new URL(url);
    const own = new URL(site).hostname.replace(/^www\./, "");
    return u.hostname.replace(/^www\./, "").toLowerCase() === own && (/^\/l\/[a-z0-9]+\/?$/i.test(u.pathname) || u.pathname.startsWith("/@"));
  } catch {
    return false;
  }
}

/** The http(s) links in a caption, in order, without our own links. */
export function findLinks(text: string, site: string): FoundLink[] {
  const out: FoundLink[] = [];
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const raw = trimEnd(m[0]);
    if (raw.length < 10 || isOwnLink(raw, site)) continue;
    out.push({ start: m.index!, end: m.index! + raw.length, raw });
  }
  return out;
}

/** The links worth offering: found, usable (lib/bio/core.ts cleanBioUrl rules), at most MAX_PER_SHORTEN distinct. */
export function trackable(text: string, site: string): { raw: string; url: string }[] {
  const seen = new Map<string, string>();
  for (const f of findLinks(text, site)) {
    if (seen.has(f.raw)) continue;
    const url = cleanBioUrl(f.raw, site);
    if (url) seen.set(f.raw, url);
    if (seen.size >= MAX_PER_SHORTEN) break;
  }
  return [...seen].map(([raw, url]) => ({ raw, url }));
}

/** Put the short links in place of the ones typed. Links with no short link are left as they were. */
export function replaceLinks(text: string, site: string, short: Map<string, string>): string {
  let out = "";
  let at = 0;
  for (const f of findLinks(text, site)) {
    const to = short.get(f.raw);
    if (!to) continue;
    out += text.slice(at, f.start) + to;
    at = f.end;
  }
  return out + text.slice(at);
}

/** Where a short link was made, as the list shows it. */
export function sourceLabel(source: string | null | undefined, platformName: (p: string) => string | null): string {
  if (!source || source === "manual") return "Made here";
  const m = /^create:([a-z]+)$/.exec(source);
  if (m) {
    const name = platformName(m[1]);
    return name ? `From Create, ${name}` : "From Create";
  }
  return "Made here";
}
