/**
 * R1593 (speed round, 12-27): the public pages stuttered on scroll and took seconds to settle after load. A trace of the
 * live landing showed the whole page (about 5,400 elements) restyled 7 to 8 times a second, 64 ms each on a desktop:
 * 7 of every 18 seconds of main-thread time. The cause was two rules in the Editor block (R1578) that ended in a nested
 * :has(), plus a tag (span, svg) at the end of two other :has() rules. Chrome keeps one shared list of what to restyle
 * when any :has() might have changed, and re-checks the html anchor whenever an element is added anywhere; those rules
 * put "everything" (or every span and svg) on that list for every page. Served the fixed sheet in place of the live one,
 * the same landing restyled itself whole 6 to 7 times in total, and the scroll lost its long frames (about 50 to 0-3).
 *
 * Guard: no :has() rule in any stylesheet may end in a compound without a class, an id or an attribute (html and body
 * are single elements, so they may), and the hooks the rewritten rules use stay in the markup.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

function cssFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules" && !name.startsWith(".")) cssFiles(p, out);
    } else if (p.endsWith(".css")) out.push(p);
  }
  return out;
}

/** Splits at the top level only (never inside parentheses or brackets). */
function splitTop(s: string, at: (c: string) => boolean): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    if (depth === 0 && at(c)) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const compounds = (sel: string) => splitTop(sel.trim().replace(/\s*([>+~])\s*/g, "$1"), (c) => c === " " || c === ">" || c === "+" || c === "~");
/** The compound without the insides of its functional pseudo-classes, escapes neutralised. */
const bare = (c: string) => {
  let r = "";
  let depth = 0;
  for (const ch of c.replace(/\\./g, "x")) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0) r += ch;
  }
  return r;
};
/** Chrome can restyle just the matching elements when the compound names a class, an id or an attribute. */
function keyed(c: string): boolean {
  if (/[.#[]/.test(bare(c))) return true;
  if (/^(html|body)\b/.test(c)) return true; // one element each
  const m = c.match(/^:(is|where)\((.*)\)$/);
  return !!m && splitTop(m[2], (ch) => ch === ",").every((arg) => keyed(compounds(arg).at(-1) ?? ""));
}

/** Every selector in a sheet that has a :has() before its last compound, and whose last compound is not keyed. */
export function broadHas(css: string): string[] {
  const bad: string[] = [];
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of src.matchAll(/([^{};]+)\{/g)) {
    const head = m[1].trim();
    if (head.startsWith("@") || !head.includes(":has(")) continue;
    for (const sel of splitTop(head, (c) => c === ",")) {
      const cs = compounds(sel);
      const first = cs.findIndex((c) => c.includes(":has("));
      if (first < 0 || first === cs.length - 1) continue; // a :has() on the subject itself only restyles that element
      if (!keyed(cs[cs.length - 1])) bad.push(sel);
    }
  }
  return bad;
}

describe("R1593 :has() rules never restyle the whole page", () => {
  test("the check catches the forms that did it, and passes their rewrites", () => {
    expect(broadHas("html:has([data-editor-workspace]) .studio-root > :has(> #main) { position: fixed; }")).toHaveLength(1);
    expect(broadHas("html:has([data-editor-workspace]) #main > :has(> [data-editor-workspace]) { display: flex; }")).toHaveLength(1);
    expect(broadHas("html[data-app] .app-bar:has(.sp-bar) .app-back > span{display:none}")).toHaveLength(1);
    expect(broadHas(".mtab:has(.mtab-item:hover) .mtab-item[aria-current]:not(:hover) .mtab-pill > svg { color: red; }")).toHaveLength(1);
    expect(broadHas("html:has(.x) #main > * { flex: 1; }")).toHaveLength(1);
    const fixed = [
      "html:has([data-editor-workspace]) .studio-root > .studio-col { position: fixed; }",
      "html:has([data-editor-workspace]) #main > :is([data-route-stage], [data-page-block]) { display: flex; }",
      "html:has([data-editor-workspace]) :is(.mtop, .app-nav) { display: none !important; }",
      "html[data-app] .app-bar:has(.sp-bar) .app-back > .app-back-name{display:none}",
      "html[data-welcome]:has([data-pwa-welcome]) body { overflow: hidden; }",
      ".mtab:has(.mtab-item:hover) .mtab-item[aria-current]:not(:hover) .mtab-pill > .mtab-ico { color: red; }",
      "html:has(.studio-root) { scroll-padding-bottom: 24px; }",
      ".dtop-slot:has(.sp-bar){padding:0}",
    ].join("\n");
    expect(broadHas(fixed)).toEqual([]);
  });

  test("no stylesheet in the app has one", () => {
    const files = [...cssFiles("app"), ...cssFiles("components")];
    expect(files.length).toBeGreaterThan(5);
    const found = files.flatMap((f) => broadHas(read(f)).map((s) => `${f}: ${s}`));
    expect(found).toEqual([]);
  });

  test("the hooks the rewritten rules name are in the markup", () => {
    const css = read("app/globals.css");
    expect(css).toContain("html:has([data-editor-workspace]) .studio-root > .studio-col { position: fixed;");
    expect(css).toContain("html:has([data-editor-workspace]) #main > :is([data-route-stage], [data-page-block]) {");
    expect(css).toContain("html[data-app] .app-bar:has(.sp-bar) .app-back > .app-back-name{display:none}");
    expect(css).toContain(".mtab:has(.mtab-item:hover) .mtab-item[aria-current]:not(:hover) .mtab-pill > .mtab-ico {");
    expect(read("app/(studio)/layout.tsx")).toContain('<div className="studio-col flex min-h-dvh min-w-0 flex-1 flex-col overflow-x-clip">');
    expect(read("components/shared/PageTransition.tsx")).toContain('<div ref={ref} data-page-block="" className=');
    expect(read("components/shared/RouteStage.tsx")).toContain('<div ref={ref} data-route-stage="">');
    expect(read("components/shell/AppChrome.tsx")).toContain('<span className="app-back-name truncate">{parent.label}</span>');
    expect(read("components/shell/Nav.tsx")).toContain('<Icon className="mtab-ico relative h-[22px] w-[22px]"');
    const admin = read("components/admin/AdminTabBar.tsx");
    expect(admin).toContain('<Icon className="mtab-ico relative h-[22px] w-[22px]"');
    expect(admin).toContain('<Ellipsis className="mtab-ico relative h-[22px] w-[22px]"');
  });

  test("the CSP report address is the site's own, not the container's", () => {
    const mw = read("middleware.ts");
    expect(mw).toContain('csp="${(siteBase(req) || req.nextUrl.origin).replace(/\\/+$/, "")}${CSP_REPORT_PATH}"');
    expect(mw).not.toContain('csp="${req.nextUrl.origin}${CSP_REPORT_PATH}"');
  });
});
