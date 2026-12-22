/**
 * R1572 agent replies drawn as markdown: the parser in components/agent/markdown-core.ts is read directly (every
 * block and inline kind, the link allow list, the size limits, the time it takes), and Markdown.tsx is pinned in
 * its source (React elements only, memoised, safe new tabs).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MD_MAX_BLOCKS,
  MD_MAX_COLS,
  MD_MAX_ROWS,
  parseInline,
  parseMarkdown,
  plainText,
  safeHref,
  type Block,
  type Inline,
} from "../components/agent/markdown-core";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const DASH_OR_EMOJI = /[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const text = (v: string): Inline => ({ t: "text", v });
const links = (c: Inline[]): string[] => c.flatMap((t) => (t.t === "link" ? [t.href] : "c" in t ? links(t.c) : []));
const flat = (c: Inline[]): string => c.map((t) => (t.t === "text" || t.t === "code" ? t.v : t.t === "br" ? "\n" : flat(t.c))).join("");
const allLinks = (blocks: Block[]): string[] =>
  blocks.flatMap((b) => {
    if (b.t === "p" || b.t === "h") return links(b.c);
    if (b.t === "ul" || b.t === "ol") return b.items.flatMap((it) => [...links(it.c), ...(it.sub ? allLinks([it.sub]) : [])]);
    if (b.t === "table") return [...b.head, ...b.rows.flat()].flatMap(links);
    if (b.t === "quote") return allLinks(b.c);
    return [];
  });

describe("R1572 blocks", () => {
  test("paragraphs split on blank lines; a single newline is a line break", () => {
    expect(parseMarkdown("one\ntwo\n\nthree")).toEqual([
      { t: "p", c: [text("one"), { t: "br" }, text("two")] },
      { t: "p", c: [text("three")] },
    ]);
  });

  test("CRLF reads the same as LF", () => {
    expect(parseMarkdown("a\r\nb\r\n\r\nc")).toEqual(parseMarkdown("a\nb\n\nc"));
  });

  test("headings keep their level (clamped to 3) and drop closing hashes", () => {
    const b = parseMarkdown("# One\n## Two ##\n### Three\n#### Four\n#nospace\n# C#");
    expect(b.slice(0, 4)).toEqual([
      { t: "h", level: 1, c: [text("One")] },
      { t: "h", level: 2, c: [text("Two")] },
      { t: "h", level: 3, c: [text("Three")] },
      { t: "h", level: 3, c: [text("Four")] },
    ]);
    expect(b[4]).toEqual({ t: "p", c: [text("#nospace")] });
    expect(b[5]).toEqual({ t: "h", level: 1, c: [text("C#")] });
  });

  test("bullet lists with -, * and +", () => {
    for (const m of ["-", "*", "+"]) {
      expect(parseMarkdown(`${m} a\n${m} b`)).toEqual([{ t: "ul", items: [{ c: [text("a")], sub: null }, { c: [text("b")], sub: null }] }]);
    }
  });

  test("numbered lists with 1. and 1) keep their start", () => {
    expect(parseMarkdown("1. a\n2. b")).toEqual([{ t: "ol", start: 1, items: [{ c: [text("a")], sub: null }, { c: [text("b")], sub: null }] }]);
    const b = parseMarkdown("3) c\n4) d")[0]!;
    expect(b.t === "ol" && b.start).toBe(3);
    expect(b.t === "ol" && b.items.length).toBe(2);
  });

  test("one level of nesting, mixed kinds, and wrapped lines stay in their item", () => {
    const b = parseMarkdown("1. Plan\n   - draft\n   - check\n2. Post\n   later today")[0]!;
    expect(b.t).toBe("ol");
    if (b.t !== "ol") return;
    expect(b.items[0]!.sub).toEqual({ t: "ul", items: [{ c: [text("draft")], sub: null }, { c: [text("check")], sub: null }] });
    expect(b.items[1]).toEqual({ c: [text("Post"), { t: "br" }, text("later today")], sub: null });
  });

  test("a blank line between items keeps one list; a paragraph after it ends the list", () => {
    const b = parseMarkdown("- a\n\n- b\n\nafter");
    expect(b.length).toBe(2);
    expect(b[0]!.t === "ul" && b[0]!.items.length).toBe(2);
    expect(b[1]).toEqual({ t: "p", c: [text("after")] });
  });

  test("a bullet list followed by a numbered list is two lists", () => {
    expect(parseMarkdown("- a\n1. b").map((b) => b.t)).toEqual(["ul", "ol"]);
  });

  test("pipe tables: header, alignment, inline cells, ragged rows padded and cut", () => {
    const b = parseMarkdown("| Post | Views | Note |\n|:--|--:|:-:|\n| **A** | 10 |\n| B | 20 | x | extra |\nnot a row")[0]!;
    expect(b.t).toBe("table");
    if (b.t !== "table") return;
    expect(b.align).toEqual(["left", "right", "center"]);
    expect(b.head.map(flat)).toEqual(["Post", "Views", "Note"]);
    expect(b.rows[0]).toEqual([[{ t: "strong", c: [text("A")] }], [text("10")], []]);
    expect(b.rows[1]!.map(flat)).toEqual(["B", "20", "x"]);
    expect(b.rows.length).toBe(2);
  });

  test("tables without outer pipes and escaped pipes in a cell", () => {
    const b = parseMarkdown("a | b\n--- | ---\n1 \\| 2 | 3")[0]!;
    expect(b.t === "table" && b.rows[0]!.map(flat)).toEqual(["1 | 2", "3"]);
  });

  test("a line with a pipe but no separator row is a paragraph", () => {
    expect(parseMarkdown("this | that")[0]!.t).toBe("p");
  });

  test("tables are capped at 50 rows and 8 columns", () => {
    const cols = Array.from({ length: 12 }, (_, i) => `c${i}`);
    const src = [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`, ...Array.from({ length: 80 }, (_, r) => `| ${cols.map(() => r).join(" | ")} |`), "", "after"].join("\n");
    const b = parseMarkdown(src);
    const t = b[0]!;
    expect(t.t === "table" && t.head.length).toBe(MD_MAX_COLS);
    expect(t.t === "table" && t.rows.length).toBe(MD_MAX_ROWS);
    expect(t.t === "table" && t.rows.every((r) => r.length === MD_MAX_COLS)).toBe(true);
    expect(b[1]).toEqual({ t: "p", c: [text("after")] });
  });

  test("fenced code keeps its text exactly, no inline parsing, and the language", () => {
    expect(parseMarkdown("```ts\nconst a = **b**;\n  [x](javascript:1)\n```\nafter")).toEqual([
      { t: "code", lang: "ts", v: "const a = **b**;\n  [x](javascript:1)" },
      { t: "p", c: [text("after")] },
    ]);
  });

  test("an unclosed fence runs to the end", () => {
    expect(parseMarkdown("```\nopen")).toEqual([{ t: "code", lang: "", v: "open" }]);
  });

  test("blockquotes hold blocks of their own", () => {
    expect(parseMarkdown("> **Note**\n> - one\n\nafter")).toEqual([
      { t: "quote", c: [{ t: "p", c: [{ t: "strong", c: [text("Note")] }] }, { t: "ul", items: [{ c: [text("one")], sub: null }] }] },
      { t: "p", c: [text("after")] },
    ]);
  });

  test("deep quotes stop nesting", () => {
    let b = parseMarkdown(">".repeat(50) + " deep")[0]!;
    let depth = 0;
    while (b.t === "quote") {
      depth++;
      b = b.c[0]!;
    }
    expect(depth).toBeLessThanOrEqual(4);
  });

  test("horizontal rules", () => {
    expect(parseMarkdown("a\n\n---\n\n***\n- - -\nb").map((x) => x.t)).toEqual(["p", "hr", "hr", "hr", "p"]);
  });

  test("a paragraph ends where a heading, list, quote or fence starts", () => {
    expect(parseMarkdown("text\n# H\ntext\n- l\n\ntext\n> q\n\ntext\n```\nc\n```").map((x) => x.t)).toEqual(["p", "h", "p", "ul", "p", "quote", "p", "code"]);
  });

  test("a plain line right under a list item continues it", () => {
    expect(parseMarkdown("- l\ntext")).toEqual([{ t: "ul", items: [{ c: [text("l"), { t: "br" }, text("text")], sub: null }] }]);
  });

  test("empty and odd input", () => {
    expect(parseMarkdown("")).toEqual([]);
    expect(parseMarkdown("   \n\n  ")).toEqual([]);
    expect(parseMarkdown(undefined as unknown as string)).toEqual([]);
  });
});

describe("R1572 inline", () => {
  test("strong, em and code", () => {
    expect(parseInline("**a** __b__ *c* _d_ `e`")).toEqual([
      { t: "strong", c: [text("a")] },
      text(" "),
      { t: "strong", c: [text("b")] },
      text(" "),
      { t: "em", c: [text("c")] },
      text(" "),
      { t: "em", c: [text("d")] },
      text(" "),
      { t: "code", v: "e" },
    ]);
  });

  test("nesting: em inside strong, link inside strong", () => {
    expect(parseInline("**bold _and_ more**")).toEqual([{ t: "strong", c: [text("bold "), { t: "em", c: [text("and")] }, text(" more")] }]);
    expect(parseInline("**see [it](/calendar)**")).toEqual([{ t: "strong", c: [text("see "), { t: "link", href: "/calendar", c: [text("it")] }] }]);
  });

  test("snake_case and __init__ inside words are not emphasis", () => {
    expect(parseInline("use snake_case_name here")).toEqual([text("use snake_case_name here")]);
    expect(parseInline("call foo__init__bar")).toEqual([text("call foo__init__bar")]);
    expect(parseInline("a _b_c_ d")).toEqual([text("a "), { t: "em", c: [text("b_c")] }, text(" d")]);
  });

  test("lone stars and spaced stars are literal", () => {
    expect(parseInline("2 * 3 * 4")).toEqual([text("2 * 3 * 4")]);
    expect(parseInline("**open only")).toEqual([text("**open only")]);
    expect(parseInline("* not a list in inline")).toEqual([text("* not a list in inline")]);
  });

  test("inline code holds markdown as text", () => {
    expect(parseInline("run `a **b** [c](d)` now")).toEqual([text("run "), { t: "code", v: "a **b** [c](d)" }, text(" now")]);
    expect(parseInline("``a ` b``")).toEqual([{ t: "code", v: "a ` b" }]);
    expect(parseInline("one ` tick")).toEqual([text("one ` tick")]);
  });

  test("backslash escapes", () => {
    expect(parseInline("\\*not em\\* and \\[x\\](y)")).toEqual([text("*not em* and [x](y)")]);
  });

  test("links: external, app path, parentheses in the url", () => {
    expect(parseInline("[Docs](https://example.com/a?b=1)")).toEqual([{ t: "link", href: "https://example.com/a?b=1", c: [text("Docs")] }]);
    expect(parseInline("[Open](/editor/abc)")).toEqual([{ t: "link", href: "/editor/abc", c: [text("Open")] }]);
    expect(links(parseInline("[w](https://example.com/wiki/A_(b))."))).toEqual(["https://example.com/wiki/A_(b)"]);
    expect(links(parseInline("[mail](mailto:team@example.com)"))).toEqual(["mailto:team@example.com"]);
  });

  test("a link label never holds another link", () => {
    expect(parseInline("[go https://example.com](/x)")).toEqual([{ t: "link", href: "/x", c: [text("go https://example.com")] }]);
  });

  test("bare https urls link, trailing punctuation stays outside", () => {
    expect(parseInline("see https://example.com/a.")).toEqual([text("see "), { t: "link", href: "https://example.com/a", c: [text("https://example.com/a")] }, text(".")]);
    expect(links(parseInline("(https://example.com/x), ok"))).toEqual(["https://example.com/x"]);
    expect(links(parseInline("https://example.com/wiki/A_(b)!"))).toEqual(["https://example.com/wiki/A_(b)"]);
    expect(links(parseInline("done?https://example.com"))).toEqual([]);
  });

  test("app paths link only when they start a word, like noteParts", () => {
    expect(parseInline("Open /editor/abc now.")).toEqual([text("Open "), { t: "link", href: "/editor/abc", c: [text("/editor/abc")] }, text(" now.")]);
    expect(links(parseInline("go to /calendar."))).toEqual(["/calendar"]);
    expect(links(parseInline("and/or 1/2 //evil.com /Upper"))).toEqual([]);
    expect(parseInline("/calendar")).toEqual([{ t: "link", href: "/calendar", c: [text("/calendar")] }]);
  });

  test("unsafe link targets render their words as plain text", () => {
    const bad = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "java\u0000script:alert(1)",
      "&#106;avascript:alert(1)",
      "&#x6A;avascript:alert(1)",
      "javascript&colon;alert(1)",
      "%6Aavascript:alert(1)",
      "//evil.com",
      "/\\evil.com",
      "data:text/html;base64,PHNjcmlwdD4=",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "relative/path",
      "https:evil.com",
      "",
    ];
    for (const h of bad) {
      const out = parseInline(`[click](${h})`);
      expect(links(out)).toEqual([]);
      expect(flat(out)).toContain("click");
    }
  });
});

describe("R1572 safeHref", () => {
  test("allows the web, mail and this app", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com");
    expect(safeHref("HTTP://example.com/x")).toBe("HTTP://example.com/x");
    expect(safeHref("mailto:a@example.com")).toBe("mailto:a@example.com");
    expect(safeHref("/calendar?view=week")).toBe("/calendar?view=week");
    expect(safeHref("  /posts  ")).toBe("/posts");
  });

  test("drops everything else", () => {
    for (const h of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "\u0001javascript:alert(1)",
      "jav\nascript:alert(1)",
      "data:text/html,x",
      "DATA:image/png;base64,AAAA",
      "vbscript:x",
      "//evil.com",
      "/\\evil.com",
      "\\\\evil.com",
      "relative",
      "#top",
      "?q=1",
      "https://",
      "https:/evil.com",
      "mailto:",
      "/a b",
      "https://example.com/a\u2028b",
      "x".repeat(3000),
      null,
      42,
    ]) {
      expect(safeHref(h as string)).toBeNull();
    }
  });
});

describe("R1572 limits and speed", () => {
  test("input is clipped at 20000 characters", () => {
    const b = parseMarkdown("a".repeat(30_000));
    expect(b[0]!.t === "p" && flat(b[0]!.c).length).toBe(20_000);
  });

  test("at most 400 blocks", () => {
    expect(parseMarkdown(Array.from({ length: 900 }, (_, i) => `p${i}`).join("\n\n")).length).toBe(MD_MAX_BLOCKS);
  });

  test("a 5000 line message parses in under 200 ms", () => {
    const lines = Array.from({ length: 5_000 }, (_, i) =>
      ["# Head **b**", "- item _em_ https://example.com/x", "| a | b |", "|---|---|", "text with `code` and [l](/calendar) snake_case", "> quote", "1. one", ""][i % 8]!,
    );
    const src = lines.join("\n");
    parseMarkdown(src);
    const t0 = performance.now();
    const b = parseMarkdown(src);
    const ms = performance.now() - t0;
    expect(b.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(200);
  });

  test("hostile inputs stay fast", () => {
    for (const src of [
      "*".repeat(20_000),
      "_a".repeat(10_000),
      "[".repeat(20_000),
      "[a](".repeat(5_000),
      "`".repeat(20_000),
      "**a ".repeat(5_000),
      "| ".repeat(10_000) + "\n" + "|-".repeat(10_000),
      " ".repeat(19_990) + "#",
      "https://" + "a".repeat(19_000),
      "> ".repeat(10_000),
      "- ".repeat(10_000),
    ]) {
      const t0 = performance.now();
      parseMarkdown(src);
      expect(performance.now() - t0).toBeLessThan(200);
    }
  });

  test("every link in a mixed document passes safeHref", () => {
    const b = parseMarkdown("[a](javascript:x) https://example.com\n- [b](/posts) [c](data:x)\n| [d](//evil) | /calendar |\n|---|---|\n| x | y |");
    const found = allLinks(b);
    expect(found).toEqual(["https://example.com", "/posts", "/calendar"]);
    for (const h of found) expect(safeHref(h)).toBe(h);
  });
});

describe("R1572 plainText", () => {
  test("takes the markdown out and keeps the words", () => {
    expect(plainText("# Plan\n\n**Bold** and _em_ with `code` and [a link](https://example.com)\n- one\n- two\n\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |")).toBe(
      "Plan\nBold and em with code and a link\none\ntwo\nA B\n1 2",
    );
    expect(plainText("> quoted [x](javascript:alert(1))")).toBe("quoted x");
    expect(plainText("```\ncode **raw**\n```")).toBe("code **raw**");
    expect(plainText("")).toBe("");
  });
});

describe("R1572 Markdown.tsx in the source", () => {
  const src = read("components/agent/Markdown.tsx");
  const core = read("components/agent/markdown-core.ts");

  test("React elements only: no raw HTML anywhere", () => {
    expect(src).not.toContain("dangerouslySetInnerHTML");
    expect(core).not.toContain("dangerouslySetInnerHTML");
    expect(src).not.toContain("innerHTML");
  });

  test("a client component, memoised, parse memoised on the text", () => {
    expect(src.startsWith('"use client";')).toBe(true);
    expect(src).toMatch(/export const Markdown = memo\(function Markdown\(\{ text, className \}: \{ text: string; className\?: string \}\)/);
    expect(src).toContain("useMemo(() => parseMarkdown(text), [text])");
  });

  test("every new tab carries noopener noreferrer, app paths use next/link", () => {
    const blanks = src.match(/target="_blank"[^>]*/g) ?? [];
    expect(blanks.length).toBeGreaterThan(0);
    for (const b of blanks) expect(b).toContain('rel="noopener noreferrer"');
    expect(src).toContain('import Link from "next/link"');
    expect(src).toContain("isExternalHref(t.href)");
  });

  test("scrollers are only the table and code blocks, and the table is a labelled focusable region", () => {
    expect(src).toContain('role="region" aria-label="Table" tabIndex={0}');
    expect((src.match(/overflow-x-auto/g) ?? []).length).toBe(2);
    expect(src).toContain("[overflow-wrap:anywhere]");
    for (const c of ["text-[15px] leading-6", "space-y-2", "list-disc", "list-decimal", "pl-5", "rounded bg-secondary px-1 py-0.5", "font-mono text-[13px]", "rounded-xl bg-secondary/60 p-3 text-[13px]", "px-2 py-1.5 border-b border-border/60", "font-semibold"]) {
      expect(src).toContain(c);
    }
  });

  test("no new packages, no dashes or emoji, no Studio", () => {
    const imports = [...src.matchAll(/from "([^"]+)"/g), ...core.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["./markdown-core", "@/lib/utils", "next/link", "react"]);
    for (const s of [src, core]) {
      expect(s).not.toMatch(DASH_OR_EMOJI);
      expect(s).not.toContain("Studio");
    }
  });
});
