/**
 * R1572: agent replies are untrusted text, so they are parsed here into plain data and drawn by Markdown.tsx with
 * React elements only. Every scan is bounded (input size, block count, search windows) so no message can stall a tab.
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "br" };

export type ListItem = { c: Inline[]; sub: ListBlock | null };
export type ListBlock = { t: "ul"; items: ListItem[] } | { t: "ol"; start: number; items: ListItem[] };
export type Align = "left" | "center" | "right" | null;

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "h"; level: 1 | 2 | 3; c: Inline[] }
  | ListBlock
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "code"; lang: string; v: string }
  | { t: "quote"; c: Block[] }
  | { t: "hr" };

export const MD_MAX_CHARS = 20_000;
export const MD_MAX_BLOCKS = 400;
export const MD_MAX_ROWS = 50;
export const MD_MAX_COLS = 8;
const MAX_QUOTE_DEPTH = 3;
const MAX_INLINE_DEPTH = 4;
/** How far a "**", "[" or "`" looks for its partner; past this it is just a character. */
const WINDOW = 1_000;
const MAX_HREF = 2_048;

const SAFE_SCHEME = /^(?:https?:\/\/[^/?#]|mailto:.)/i;
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f-\u009f\u2028\u2029\u00a0\ufeff]/;

/** The only places a link may go: the web, an email, or a page of this app. Anything else is shown as words. */
export function safeHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const s = href.trim();
  if (!s || s.length > MAX_HREF || CONTROL_OR_SPACE.test(s)) return null;
  if (s[0] === "/") return s[1] === "/" || s[1] === "\\" ? null : s;
  if (!SAFE_SCHEME.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:" ? s : null;
  } catch {
    return null;
  }
}

export const isExternalHref = (href: string): boolean => href[0] !== "/";

/* ---------- blocks ---------- */

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const QUOTE = /^ {0,3}> ?/;
const LIST = /^( *)([-*+]|\d{1,9}[.)])[ \t]+/;
const CELL_SEP = /^:?-+:?$/;

function isHr(line: string): boolean {
  const s = line.replace(/[ \t]/g, "");
  if (s.length < 3 || line.length - line.trimStart().length > 3) return false;
  const ch = s[0];
  if (ch !== "-" && ch !== "*" && ch !== "_") return false;
  for (let i = 1; i < s.length; i++) if (s[i] !== ch) return false;
  return true;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function separatorAlign(line: string | undefined): Align[] | null {
  if (line === undefined || !line.includes("-")) return null;
  const cells = splitRow(line);
  if (!cells.every((c) => CELL_SEP.test(c))) return null;
  return cells.map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
}

const isTableStart = (lines: string[], i: number): boolean => lines[i]!.includes("|") && separatorAlign(lines[i + 1]) !== null;

function startsBlock(lines: string[], i: number): boolean {
  const l = lines[i]!;
  return FENCE.test(l) || HEADING.test(l) || QUOTE.test(l) || isHr(l) || LIST.test(l) || isTableStart(lines, i);
}

function headingText(rest: string): string {
  let s = rest.trimEnd();
  let j = s.length;
  while (j > 0 && s[j - 1] === "#") j--;
  if (j < s.length && (j === 0 || s[j - 1] === " " || s[j - 1] === "\t")) s = s.slice(0, j).trimEnd();
  return s;
}

function parseList(lines: string[], i: number, out: Block[]): number {
  const first = LIST.exec(lines[i]!)!;
  const base = first[1]!.length;
  const ordered = /\d/.test(first[2]![0]!);
  const list: ListBlock = ordered ? { t: "ol", start: Math.min(parseInt(first[2]!, 10), 1e9), items: [] } : { t: "ul", items: [] };
  type Raw = { text: string; sub: { ordered: boolean; start: number; items: string[] } | null };
  const raws: Raw[] = [];
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      const next = lines[i + 1];
      const m = next !== undefined ? LIST.exec(next) : null;
      if (m && m[1]!.length >= base && raws.length) {
        i++;
        continue;
      }
      break;
    }
    const m = LIST.exec(line);
    if (m && !isHr(line)) {
      const indent = m[1]!.length;
      const isOrd = /\d/.test(m[2]![0]!);
      const text = line.slice(m[0].length);
      if (indent >= base + 2 && raws.length) {
        const last = raws[raws.length - 1]!;
        if (!last.sub) last.sub = { ordered: isOrd, start: isOrd ? Math.min(parseInt(m[2]!, 10), 1e9) : 1, items: [] };
        last.sub.items.push(text);
      } else {
        if (isOrd !== ordered) break;
        raws.push({ text, sub: null });
      }
      i++;
      continue;
    }
    // A wrapped line indented under an item belongs to it; anything else that is not a new block also does (lazy).
    if (!raws.length || (line[0] !== " " && line[0] !== "\t" && startsBlock(lines, i))) break;
    const last = raws[raws.length - 1]!;
    if (last.sub && last.sub.items.length) last.sub.items[last.sub.items.length - 1] += "\n" + line.trim();
    else last.text += "\n" + line.trim();
    i++;
  }
  for (const r of raws) {
    let sub: ListBlock | null = null;
    if (r.sub) {
      const items = r.sub.items.map((s) => ({ c: parseInline(s), sub: null }));
      sub = r.sub.ordered ? { t: "ol", start: r.sub.start, items } : { t: "ul", items };
    }
    list.items.push({ c: parseInline(r.text), sub });
  }
  out.push(list);
  return i;
}

function parseLines(lines: string[], depth: number, out: Block[]): void {
  let i = 0;
  while (i < lines.length && out.length < MD_MAX_BLOCKS) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const l = lines[i]!.trim();
        if (l.startsWith(mark) && l.replace(/[`~]/g, "") === "" && l[0] === mark[0]) break;
        body.push(lines[i]!);
        i++;
      }
      i++;
      out.push({ t: "code", lang: fence[2]!.slice(0, 20), v: body.join("\n") });
      continue;
    }
    if (isHr(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      const level = Math.min(h[1]!.length, 3) as 1 | 2 | 3;
      out.push({ t: "h", level, c: parseInline(headingText(line.slice(h[0].length))) });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && lines[i]!.trim()) {
        const q = QUOTE.exec(lines[i]!);
        if (!q && (inner.length === 0 || startsBlock(lines, i))) break;
        inner.push(q ? lines[i]!.slice(q[0].length) : lines[i]!);
        i++;
      }
      if (depth >= MAX_QUOTE_DEPTH) out.push({ t: "quote", c: [{ t: "p", c: parseInline(inner.join("\n")) }] });
      else {
        const c: Block[] = [];
        parseLines(inner, depth + 1, c);
        out.push({ t: "quote", c });
      }
      continue;
    }
    if (LIST.test(line)) {
      i = parseList(lines, i, out);
      continue;
    }
    if (isTableStart(lines, i)) {
      const headCells = splitRow(line);
      const cols = Math.min(headCells.length, MD_MAX_COLS);
      const align = separatorAlign(lines[i + 1])!.slice(0, cols);
      while (align.length < cols) align.push(null);
      const fit = (cells: string[]) => {
        const row = cells.slice(0, cols).map((c) => parseInline(c));
        while (row.length < cols) row.push([]);
        return row;
      };
      const head = fit(headCells);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
        if (rows.length < MD_MAX_ROWS) rows.push(fit(splitRow(lines[i]!)));
        i++;
      }
      out.push({ t: "table", align, head, rows });
      continue;
    }
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i)) {
      para.push(lines[i]!.trim());
      i++;
    }
    out.push({ t: "p", c: parseInline(para.join("\n")) });
  }
}

export function parseMarkdown(src: string): Block[] {
  if (typeof src !== "string" || !src) return [];
  const text = src.slice(0, MD_MAX_CHARS).replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  const out: Block[] = [];
  parseLines(text.split("\n"), 0, out);
  return out;
}

/* ---------- inline ---------- */

const PUNCT = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
const TRAIL = ".,;:!?)";
const isWordChar = (ch: string | undefined): boolean => !!ch && /[\p{L}\p{N}_]/u.test(ch);
const isSpace = (ch: string | undefined): boolean => ch === undefined || ch === " " || ch === "\t" || ch === "\n";
const APP_PATH_CHAR = /[\w\-/?=&%]/;
const URL_STOP = /[\s<>"`]/;

function trimTrail(s: string): string {
  let end = s.length;
  while (end > 0 && TRAIL.includes(s[end - 1]!)) {
    if (s[end - 1] === ")") {
      const body = s.slice(0, end);
      if (body.split("(").length > body.split(")").length - 1) break;
    }
    end--;
  }
  return s.slice(0, end);
}

/** Where "(href)" ends, counting balanced parentheses so "/wiki/A_(b)" stays whole; -1 when it never closes. */
function hrefEnd(s: string, from: number): number {
  const limit = Math.min(s.length, from + MAX_HREF);
  let open = 0;
  for (let j = from; j < limit; j++) {
    const ch = s[j];
    if (ch === "\n") return -1;
    if (ch === "(") open++;
    else if (ch === ")") {
      if (open === 0) return j;
      open--;
    }
  }
  return -1;
}

function push(out: Inline[], tok: Inline): void {
  const last = out[out.length - 1];
  if (tok.t === "text" && last && last.t === "text") last.v += tok.v;
  else if (tok.t !== "text" || tok.v) out.push(tok);
}

/** The closing delimiter for an emphasis run at `from`, or -1. Bounded by WINDOW. */
function findClose(s: string, from: number, delim: string): number {
  const limit = Math.min(s.length, from + WINDOW);
  let j = from;
  while (j < limit) {
    const k = s.indexOf(delim, j);
    if (k < 0 || k >= limit) return -1;
    if (s[k - 1] === "\\") {
      j = k + 1;
      continue;
    }
    const before = s[k - 1];
    const after = s[k + delim.length];
    const okLeft = !isSpace(before);
    const okRight = delim[0] === "_" ? !isWordChar(after) : true;
    // "**a**" must not end on the first "*" of a "**" for single "*".
    const lone = delim.length === 2 || (s[k + 1] !== delim[0] && s[k - 1] !== delim[0]);
    if (k > from && okLeft && okRight && lone) return k;
    j = k + delim.length;
  }
  return -1;
}

function inlineRec(s: string, depth: number, links: boolean): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) push(out, { t: "text", v: buf });
    buf = "";
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    const prev = s[i - 1];
    if (ch === "\\" && i + 1 < s.length && PUNCT.includes(s[i + 1]!)) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (ch === "\n") {
      flush();
      out.push({ t: "br" });
      i++;
      continue;
    }
    if (ch === "`") {
      let n = 1;
      while (s[i + n] === "`") n++;
      const tick = "`".repeat(n);
      const k = s.indexOf(tick, i + n);
      if (k > 0 && k - i < WINDOW && s[k + n] !== "`") {
        flush();
        let v = s.slice(i + n, k).replace(/\n/g, " ");
        if (v.length > 2 && v[0] === " " && v[v.length - 1] === " ") v = v.slice(1, -1);
        out.push({ t: "code", v });
        i = k + n;
        continue;
      }
      buf += tick;
      i += n;
      continue;
    }
    if (ch === "[" && links) {
      const close = s.indexOf("]", i + 1);
      if (close > i && close - i < WINDOW && s[close + 1] === "(") {
        const end = hrefEnd(s, close + 2);
        if (end > 0) {
          let raw = s.slice(close + 2, end).trim();
          if (raw.startsWith("<") && raw.endsWith(">")) raw = raw.slice(1, -1);
          const label = s.slice(i + 1, close);
          const kids = depth < MAX_INLINE_DEPTH ? inlineRec(label, depth + 1, false) : [{ t: "text" as const, v: label }];
          const href = safeHref(raw);
          flush();
          if (href) out.push({ t: "link", href, c: kids.length ? kids : [{ t: "text", v: href }] });
          else for (const k of kids) push(out, k);
          i = end + 1;
          continue;
        }
      }
    }
    if ((ch === "*" || ch === "_") && depth < MAX_INLINE_DEPTH) {
      const dbl = s[i + 1] === ch;
      const delim = dbl ? ch + ch : ch;
      const after = s[i + delim.length];
      const leftOk = ch === "*" || !isWordChar(prev);
      if (leftOk && !isSpace(after) && after !== ch) {
        const k = findClose(s, i + delim.length, delim);
        if (k > 0) {
          flush();
          out.push({ t: dbl ? "strong" : "em", c: inlineRec(s.slice(i + delim.length, k), depth + 1, links) });
          i = k + delim.length;
          continue;
        }
      }
      buf += delim;
      i += delim.length;
      continue;
    }
    const wordStart = prev === undefined || isSpace(prev);
    if (links && (ch === "h" || ch === "H") && (wordStart || prev === "(") && /^https?:\/\//i.test(s.slice(i, i + 8))) {
      let j = i;
      const limit = Math.min(s.length, i + MAX_HREF);
      while (j < limit && !URL_STOP.test(s[j]!)) j++;
      const url = trimTrail(s.slice(i, j));
      const href = safeHref(url);
      if (href) {
        flush();
        out.push({ t: "link", href, c: [{ t: "text", v: url }] });
        i += url.length;
        continue;
      }
    }
    if (links && ch === "/" && wordStart && /[a-z]/.test(s[i + 1] ?? "")) {
      let j = i + 1;
      while (j < s.length && j - i < MAX_HREF && APP_PATH_CHAR.test(s[j]!)) j++;
      const path = trimTrail(s.slice(i, j));
      const href = safeHref(path);
      if (href) {
        flush();
        out.push({ t: "link", href, c: [{ t: "text", v: path }] });
        i += path.length;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

export const parseInline = (s: string): Inline[] => inlineRec(s, 0, true);

/* ---------- plain text ---------- */

function inlineText(c: Inline[]): string {
  let s = "";
  for (const t of c) s += t.t === "text" || t.t === "code" ? t.v : t.t === "br" ? "\n" : inlineText(t.c);
  return s;
}

function blockText(b: Block): string {
  switch (b.t) {
    case "p":
    case "h":
      return inlineText(b.c);
    case "ul":
    case "ol":
      return b.items.map((it) => [inlineText(it.c), it.sub ? blockText(it.sub) : ""].filter(Boolean).join("\n")).join("\n");
    case "table":
      return [b.head, ...b.rows].map((r) => r.map(inlineText).filter(Boolean).join(" ")).filter(Boolean).join("\n");
    case "code":
      return b.v;
    case "quote":
      return b.c.map(blockText).filter(Boolean).join("\n");
    case "hr":
      return "";
  }
}

/** The words of a message with the markdown taken out, for labels and one-line summaries. */
export function plainText(src: string): string {
  return parseMarkdown(src).map(blockText).filter(Boolean).join("\n").trim();
}
