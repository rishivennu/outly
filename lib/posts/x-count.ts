/**
 * R1425: how X counts a post, from https://docs.x.com/fundamentals/counting-characters and the weights it points to
 * (twitter-text config/v3.json): the text is NFC, every link counts 23 whatever its length, an emoji counts 2 however
 * many code points it joins, and any other code point counts 1 inside these ranges and 2 outside them (CJK and most
 * other scripts). Pure and client-safe; lib/posts/limits.ts re-exports it.
 */
import { X_CCTLDS, X_GTLDS } from "./x-tlds";

const LIGHT: readonly [number, number][] = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];
export const X_URL_LENGTH = 23;
export const X_TEXT_LIMIT = 280;
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

const weight = (cp: number) => (LIGHT.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2);
const codePoints = (s: string) => Array.from(s, (c) => c.codePointAt(0)!);

function graphemes(s: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) return Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s), (g) => g.segment);
  return Array.from(s);
}

/**
 * What X takes for a link, ported from twitter-text's extractUrlsWithIndices and the js/src/regexp files it uses
 * (same commit as x-tlds.ts): a bare domain needs a listed TLD, a character before it that is not a letter, digit,
 * @, $ or #, and none of - _ . / right before; an e-mail address is not a link. Built on first use.
 */
type Rules = { url: RegExp; ascii: RegExp; asciiOne: RegExp; tco: RegExp };
let rules: Rules | null = null;
function urlRules(): Rules {
  if (rules) return rules;
  const tld = (l: readonly string[]) => String.raw`(?:(?:${l.join("|")})(?=[^0-9a-zA-Z@+-]|$))`;
  const punct = String.raw`\!'#%&'\(\)*\+,\\\-\.\/:;<=>\?@\[\]\^_{|}~\$`;
  const spaces = String.raw`\x09-\x0D\x20\x85\xA0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000`;
  const invalid = String.raw`\uFFFE\uFEFF\uFFFF`;
  const marks = String.raw`\u202A-\u202E\u061C\u200E\u200F\u2066\u2067\u2068\u2069`;
  const latin = String.raw`\xC0-\xD6\xD8-\xF6\xF8-\xFF\u0100-\u024F\u0253\u0254\u0256\u0257\u0259\u025B\u0263\u0268\u026F\u0272\u0289\u028B\u02BB\u0300-\u036F\u1E00-\u1EFF`;
  const cyrillic = String.raw`\u0400-\u04FF`;
  const top = String.raw`(?:${tld(X_GTLDS)}|${tld(X_CCTLDS)}|(?:xn--[\-0-9a-z]+))`;
  const ch = `[^${punct}${spaces}${invalid}${marks}]`;
  const sub = String.raw`(?:(?:${ch}(?:[_-]|${ch})*)?${ch}\.)`;
  const name = String.raw`(?:(?:${ch}(?:-|${ch})*)?${ch}\.)`;
  const domain = `(?:${sub}*${name}${top})`;
  const before = `(?:[^A-Za-z0-9@＠$#＃${invalid}]|[${marks}]|^)`;
  const pathCh = String.raw`[a-z${cyrillic}0-9!\*';:=\+,\.\$\/%#\[\]\-\u2013_~@\|&${latin}]`;
  const parens = String.raw`\((?:${pathCh}+|(?:${pathCh}*\(${pathCh}+\)${pathCh}*))\)`;
  const pathEnd = String.raw`[\+\-a-z${cyrillic}0-9=_#\/${latin}]|(?:${parens})`;
  const path = `(?:(?:${pathCh}*(?:${parens}${pathCh}*)*${pathEnd})|(?:@${pathCh}+/))`;
  const query = String.raw`[a-z0-9!?\*'@\(\);:&=\+\$\/%#\[\]\-_\.,~|]`;
  const queryEnd = String.raw`[a-z0-9\-_&=#\/]`;
  const ascii = String.raw`(?:(?:[\-a-z0-9${latin}]+)\.)+${top}`;
  rules = {
    url: new RegExp(String.raw`((${before})((https?:\/\/)?(${domain})(?::([0-9]+))?(\/${path}*)?(\?${query}*${queryEnd})?))`, "gi"),
    ascii: new RegExp(ascii, "gi"),
    asciiOne: new RegExp(ascii, "i"),
    tco: new RegExp(String.raw`^https?:\/\/t\.co\/([a-z0-9]+)(?:\?${query}*${queryEnd})?`, "i"),
  };
  return rules;
}

/** RFC 3492 Punycode, only for the length of a label (twitter-text refuses a host label over 63 encoded characters). */
function punycode(label: string): string {
  const cps = codePoints(label);
  const digit = (d: number) => String.fromCharCode(d + 22 + (d < 26 ? 75 : 0));
  const adapt = (delta: number, points: number, first: boolean) => {
    delta = first ? Math.floor(delta / 700) : delta >> 1;
    delta += Math.floor(delta / points);
    let k = 0;
    for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
    return Math.floor(k + (36 * delta) / (delta + 38));
  };
  let out = cps.filter((c) => c < 128).map((c) => String.fromCharCode(c)).join("");
  const basic = out.length;
  if (basic) out += "-";
  let n = 128;
  let delta = 0;
  let bias = 72;
  for (let h = basic; h < cps.length; n++, delta++) {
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
        out += digit(t + ((q - t) % (36 - t)));
        q = Math.floor((q - t) / (36 - t));
      }
      out += digit(q);
      bias = adapt(delta, h + 1, h === basic);
      delta = 0;
      h++;
    }
  }
  return out;
}

function validHost(url: string, protocol: string, domain: string, r: Rules) {
  if (domain.startsWith("xn--") && !r.asciiOne.test(domain)) return false;
  let encoded = 0;
  for (const label of domain.split(".")) {
    const ascii = /[^\0-\x7F]/.test(label) ? `xn--${punycode(label)}` : label;
    if (ascii.length < 1 || ascii.length > 63) return false;
    encoded += ascii.length + 1;
  }
  return protocol.length + url.length + encoded - 1 - domain.length <= 4096;
}

function linkRanges(text: string): [number, number][] {
  if (!text.includes(".")) return [];
  const r = urlRules();
  const found: [number, number][] = [];
  r.url.lastIndex = 0;
  for (let m = r.url.exec(text); m; m = r.url.exec(text)) {
    const [, , before, url, protocol, domain, , path] = m;
    let end = r.url.lastIndex;
    const start = end - url.length;
    if (!validHost(url, protocol || "https://", domain, r)) continue;
    if (!protocol) {
      if (/[-_./]$/.test(before)) continue;
      let last: [number, number] | null = null;
      let from = 0;
      for (const a of domain.match(r.ascii) ?? []) {
        const at = domain.indexOf(a, from);
        from = at + a.length;
        last = [start + at, start + from];
        found.push(last);
      }
      if (last && path) last[1] = end;
    } else {
      const tco = r.tco.exec(url);
      if (tco && tco[1].length > 40) continue;
      if (tco) end = start + tco[0].length;
      found.push([start, end]);
    }
  }
  return found;
}

function plainLength(s: string) {
  let n = 0;
  for (const g of graphemes(s)) {
    const cps = codePoints(g);
    const emoji = EMOJI.test(g) && (cps.some((c) => c > 4351) || g.includes("\uFE0F") || g.includes("\u20E3"));
    n += emoji ? 2 : cps.reduce((s, c) => s + weight(c), 0);
  }
  return n;
}

export function xWeightedLength(text: string): number {
  const s = text.normalize("NFC");
  let n = 0;
  let at = 0;
  for (const [a, b] of linkRanges(s)) {
    n += plainLength(s.slice(at, a)) + X_URL_LENGTH;
    at = b;
  }
  return n + plainLength(s.slice(at));
}
