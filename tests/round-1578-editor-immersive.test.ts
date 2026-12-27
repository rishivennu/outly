/**
 * R1578 (Phase 1 of the Editor brief): an Editor project is its own full-screen workspace. The studio's navigation
 * steps out, the page is exactly the visible part of the screen (a phone keyboard shrinks it, never pushes it), Pip
 * and the background preload stay away, the render loops tell the screen their progress four times a second instead
 * of on every frame, and Pip's small-talk table is built on the first message instead of when its code loads.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isEditorWorkspace } from "../lib/client/editor-workspace";
import { throttledProgress } from "../lib/client/progress";
import { preloadOrder } from "../lib/client/preload";
import { smallTalk } from "../lib/support/smalltalk";
import { PIP_HIDDEN_ON } from "@/components/support/LazyChat";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");
const START = "/* ---------- R1578: the Editor is its own full-screen workspace ----------";
const block = css.slice(css.indexOf(START), css.indexOf("/* ---------- 1120: creator profile card"));
const screen = read("components/editor/ProjectScreen.tsx");
const page = read("app/(studio)/editor/[id]/page.tsx");

describe("R1578 which pages are the Editor workspace", () => {
  test("an Editor project, with or without a query, a hash or a trailing slash; never the list or anything deeper", () => {
    for (const p of ["/editor/abc", "/editor/abc/", "/editor/abc?x=1", "/editor/abc#t"]) expect(isEditorWorkspace(p)).toBe(true);
    for (const p of ["/editor", "/editor/", "/editor/abc/def", "/editors/abc", "/create", "", null, undefined]) expect(isEditorWorkspace(p)).toBe(false);
  });
  test("Pip is not rendered in it, and the Agent and every other page keep their rule", () => {
    expect(PIP_HIDDEN_ON("/editor/abc")).toBe(true);
    expect(PIP_HIDDEN_ON("/editor")).toBe(false);
    expect(PIP_HIDDEN_ON("/agent")).toBe(true);
    expect(PIP_HIDDEN_ON("/agent/auto-replies")).toBe(false);
    expect(PIP_HIDDEN_ON("/home")).toBe(false);
  });
  test("nothing is preloaded in the background from the Editor or the Clipper; the Editor's list still preloads", () => {
    expect(preloadOrder("/editor/abc")).toEqual([]);
    expect(preloadOrder("/clipper")).toEqual([]);
    expect(preloadOrder("/clipper/job1")).toEqual([]);
    expect(preloadOrder("/editor")).toEqual(["/home", "/analytics", "/calendar", "/inbox", "/content"]);
  });
});

describe("R1578 the shell steps out (globals.css)", () => {
  test("the block exists once, outside the R1283 edge sweep block, and reads no env()", () => {
    expect(css.split(START).length).toBe(2);
    const r1283 = css.indexOf("/* R1283 edge sweep */");
    expect(r1283).toBeGreaterThan(-1);
    expect(css.indexOf(START)).toBeLessThan(r1283);
    expect(block).not.toContain("env(");
  });
  test("every bar and floating control of the studio is hidden while a project is open", () => {
    const rule = block.split("\n").find((l) => l.includes("{ display: none !important; }")) ?? "";
    expect(rule.startsWith("html:has([data-editor-workspace]) :is(")).toBe(true);
    for (const c of [".mtop", ".app-nav", ".dtop-slot", ".mtab", ".app-tabbar-wrap", ".rail-wrap", ".studio-dock", ".sp-wrap", ".install-card"]) expect(rule).toContain(c);
    // The bars that say whose studio this is (and the maintenance countdown) stay.
    expect(rule).not.toContain("mtop-pre");
  });
  test("those classes are still the ones the shell renders", () => {
    const nav = read("components/shell/Nav.tsx");
    expect(nav).toContain('className="mtop web-only sticky top-0 z-30 lg:hidden"');
    expect(nav).toContain('className="mtab web-only fixed inset-x-0 z-40 flex items-stretch lg:hidden"');
    const app = read("components/shell/AppChrome.tsx");
    expect(app).toContain('<div className="app-only app-nav lg:hidden">');
    expect(app).toContain('<div className="app-only app-tabbar-wrap lg:hidden"');
    expect(read("components/shell/PulseRail.tsx")).toContain('className="rail-wrap sticky top-0 hidden h-dvh shrink-0 p-3 lg:block"');
    expect(read("components/shell/StudioDock.tsx")).toContain('className="studio-dock ');
    expect(read("components/shell/SendingPill.tsx")).toContain('className="sp-wrap ');
    expect(read("components/shell/InstallPrompt.tsx")).toContain('className="install-card ');
    const layout = read("app/(studio)/layout.tsx");
    expect(layout).toContain('<div className="dtop-slot" data-status-slot="" />');
    expect(layout).toMatch(/<main id="main" /);
    expect(read("components/shell/NavStyleProvider.tsx")).toContain('<div className="studio-root flex min-h-dvh" data-nav={style}>');
    expect(layout).toContain('<div className="studio-col flex min-h-dvh min-w-0 flex-1 flex-col overflow-x-clip">');
  });
  test("the page column is pinned to the visible part of the screen, so a keyboard shrinks it and the page never scrolls", () => {
    // R1593: the column by its class, not by a nested :has() (that restyled every page whole on each DOM change).
    expect(block).toContain("html:has([data-editor-workspace]) .studio-root > .studio-col { position: fixed; left: 0; right: 0; top: var(--vv-top, 0px); height: var(--vvh, 100dvh); min-height: 0; }");
    expect(block).toContain("html:has([data-editor-workspace]) #main { display: flex; flex-direction: column; min-height: 0; padding-bottom: 0 !important; }");
    expect(block).toContain("html:has([data-editor-workspace]) { overscroll-behavior: none; }");
    // A workspace or maintenance bar above clears the notch itself (.mtop-pre:first-child), so the wrapper does not.
    expect(block).toContain("html:has([data-editor-workspace]) .mtop-pre ~ #main [data-editor-workspace] { padding-top: .5rem; }");
    // Between #main and the page sits exactly one block, the studio template's (so the page can fill #main).
    expect(block).toContain("html:has([data-editor-workspace]) #main > :is([data-route-stage], [data-page-block]) { display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; }");
    expect(read("app/(studio)/template.tsx")).toContain('return <PageTransition variant="app">{children}</PageTransition>;');
    expect(read("components/shared/RouteStage.tsx")).toContain('<div ref={ref} data-route-stage="">');
    expect(read("components/shared/PageTransition.tsx")).toContain('<div ref={ref} data-page-block="" className=');
    expect(css).toContain(".mtop-pre:first-child { padding-top: calc(var(--sa-t) + 0.5rem); }");
  });
});

describe("R1578 the Editor page and screen", () => {
  test("the page wrapper marks the workspace and pads every safe area itself; the R1562 guards stay", () => {
    const cls = page.match(/<div data-editor-workspace="" data-lenis-prevent className="([^"]+)">/)![1].split(" ");
    for (const c of ["flex", "min-h-0", "flex-1", "flex-col", "overflow-y-auto", "pt-[max(0.375rem,var(--sa-t))]", "pb-[max(0.5rem,var(--sa-b))]", "lg:pt-[max(0.75rem,var(--sa-t))]", "lg:pb-[max(0.75rem,var(--sa-b))]"]) expect(cls).toContain(c);
    expect(page).not.toContain("page-frame");
    // The loader is the workspace already, so the studio's navigation never flashes in while a project opens.
    expect(read("app/(studio)/editor/[id]/loading.tsx")).toContain('<div data-editor-workspace="" aria-busy="true"');
    expect(page).toContain("await editorOpenFor(user.id))) notFound();");
    expect(page).toContain("exportMaxP(e.planSlug, e.editorExportP)");
  });
  test("the screen fills the room it is given: no measuring, no ResizeObserver on the body, no sticky picture", () => {
    expect(screen).toContain('<div data-testid="editor-screen" className="flex min-h-0 flex-1 flex-col gap-2 lg:gap-3">');
    expect(screen).not.toContain("ro.observe(document.body)");
    expect(screen).not.toContain("fitH");
    expect(screen).not.toMatch(/className=[^>]*\bsticky\b/);
  });
  test("one header row; history and the exports are in its menu, Export stays in the lime", () => {
    expect(screen).toContain('<div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5" role="group" aria-label="Project">');
    expect(screen).not.toContain("flex-wrap items-center gap-x-2 gap-y-1.5");
    expect(screen).toContain('<PopMenu label="More for this project" items={more} testId="editor-more"');
    expect(screen).toContain('{ id: "history", label: "History", icon: History, onSelect: () => void openHistory() }');
    expect(screen).toContain('{ id: "exports", label: "Exports of this project", icon: ListVideo, onSelect: () => setExportList(true) }');
    expect(screen).toContain('<Button variant="lime" size="sm" data-testid="editor-export" className={cn("shrink-0 max-sm:w-11 max-sm:px-0", (ed.save === "failed" || (ed.conflict && mergeLater)) && "max-[380px]:hidden")} onClick={() => void openExport()}>\n            <Upload className="h-4 w-4" aria-hidden />\n            <span className="max-sm:sr-only">Export</span>');
    // A phone shows the save state as an icon (and a short word when it needs the eye); screen readers get the words.
    // The live region holds the state word only, so the ticking "Saved 3 minutes ago" is never read out each minute.
    expect(screen).toMatch(/<span role="status" className="sr-only">\s*\{state\.short\}\s*<\/span>/);
    expect(screen).not.toContain('aria-live="polite"');
    // With Retry showing on a narrow phone, Export moves into the menu.
    expect(screen).toContain('{ id: "export", label: "Export", icon: Upload, onSelect: () => void openExport() }');
  });
  test("under 1024px the picture takes what is left over one of the timeline, Add or Edit, sized from the visible height", () => {
    expect(screen).toContain('const [side, setSide] = useState<"timeline" | "add" | "edit">("timeline");');
    expect(screen).toContain('"max-lg:h-[clamp(160px,calc(var(--vvh,100dvh)*0.36),340px)]"');
    expect(screen).toContain('"max-lg:h-[clamp(220px,calc(var(--vvh,100dvh)*0.5),520px)]"');
    expect(screen).toContain('<Preview className={cn(CARD, "min-h-[150px] flex-1 max-lg:p-2 lg:col-start-2 lg:row-start-1 lg:min-h-0 [html[data-kb=open]_&]:min-h-[96px]")} />');
    // While typing on a phone the panel bar steps out, like the tab bar.
    expect(screen).toContain('className="grid shrink-0 grid-cols-3 gap-1 rounded-full bg-secondary/60 p-1 lg:hidden [html[data-kb=open]_&]:hidden"');
    for (const id of ["editor-open-timeline", "editor-open-add", "editor-open-inspector"]) expect(screen).toContain(`data-testid="${id}"`);
    // On a desktop the middle box is display: contents, so the panels stay cells of the three-column grid.
    expect(screen).toContain('"flex shrink-0 flex-col lg:contents"');
    expect(screen).toContain("lg:grid-cols-[300px_minmax(0,1fr)_320px] lg:grid-rows-[minmax(320px,1fr)_minmax(230px,36%)]");
  });
  test("the timeline and the picture are their own stacking layers, so the ruler never paints over the picture", () => {
    expect(read("components/editor/Timeline.tsx")).toContain('<section aria-label="Timeline" className={cn("isolate flex min-h-0 flex-col", className)}>');
    // R1579: the section also carries the full-screen ref and classes; it stays its own layer.
    expect(read("components/editor/Preview.tsx")).toContain('<section ref={sectionRef} aria-label="Preview" data-full={full || undefined} className={cn("isolate flex min-h-0 flex-col gap-2", className,');
  });
  test("the safe-area guides are a small menu with a tick on the one shown, not a select", () => {
    const p = read("components/editor/Preview.tsx");
    expect(p).not.toContain("<select");
    expect(p).toContain('testId="editor-guides"');
    const m = read("components/shared/PopMenu.tsx");
    expect(m).toContain('role={it.checked === undefined ? "menuitem" : "menuitemradio"}');
    expect(m).toContain("aria-checked={it.checked}");
  });
});

describe("R1578 the main thread", () => {
  test("throttledProgress: at most four a second, whole percents only, the first and the finished one always", () => {
    let t = 0;
    const got: number[] = [];
    const p = throttledProgress((x) => got.push(x), 250, () => t);
    p(0);
    t = 10;
    p(0.5); // too soon
    t = 300;
    p(0.004); // still 0 %
    t = 600;
    p(0.02);
    t = 610;
    p(1); // finished: always
    expect(got).toEqual([0, 0.02, 1]);
    expect(throttledProgress(undefined)(0.5)).toBeUndefined();
  });
  test("the Clipper and the caption burner report through it; the finished report stays direct", () => {
    const clip = read("lib/client/clipper.ts");
    expect(clip).toContain("const progress = throttledProgress(o.onProgress);");
    expect(clip).toContain("progress(Math.min(0.99, Math.max(0, video.currentTime - clip.start) / total));");
    const cap = read("lib/client/captions.ts");
    expect(cap.split("const progress = throttledProgress(opts.onProgress);").length).toBe(3);
    expect(cap).toContain("progress(Math.min(0.99, video.currentTime / (video.duration || 1)));");
    expect(cap).not.toMatch(/opts\.onProgress\?\.\(Math\.min/);
  });
  test("the picture's editing marks never ask the layout for the canvas width on a frame", () => {
    const pl = read("components/editor/player.ts");
    expect(pl).toContain("const px = Math.max(1, cv.width / Math.max(1, this.shownW || cv.clientWidth || cv.width));");
    expect(read("components/editor/Preview.tsx")).toContain("player.attach(cv, Math.max(2, Math.round(W * k)), Math.max(2, Math.round(H * k)), size.w);");
    // The timeline's playhead reads its width from the ResizeObserver too.
    expect(read("components/editor/Timeline.tsx")).toContain("const room = (widthRef.current || sc.clientWidth) - headRef.current;");
  });
  test("the playhead never asks the layout where the timeline is scrolled to on a frame; the scroll event tells it", () => {
    const tl = read("components/editor/Timeline.tsx");
    const place = tl.slice(tl.indexOf("const place = useCallback(() => {"), tl.indexOf("useEffect(() => ed.clock.on(place)"));
    expect(place.length).toBeGreaterThan(100);
    // Only writes to scrollLeft are left in it, no reads.
    expect(place.replace(/sc\.scrollLeft = /g, "")).not.toContain("scrollLeft");
    expect(place).toContain("const left = leftRef.current;");
    expect(place).toContain("sc.scrollLeft = leftRef.current = Math.max(0, x - 40);");
    expect(tl).toContain("leftRef.current = e.currentTarget.scrollLeft;\n          syncView();\n          place();");
    // A zoom or a new size may clamp the scroll, so both read it back once.
    expect(tl).toContain("if (sc) leftRef.current = sc.scrollLeft;\n    place();");
    expect(tl).toContain("widthRef.current = sc.clientWidth;\n      leftRef.current = sc.scrollLeft;");
  });
  test("Pip's small-talk table is built on the first message, not when the module loads, and still answers", () => {
    const s = read("lib/support/smalltalk.ts");
    expect(s).toContain("const ENTRIES = (): Entry[] => (entries ??= buildEntries());");
    expect(s).toContain("for (const e of ENTRIES())");
    expect(smallTalk("hi")?.intent).toBeTruthy();
    expect(smallTalk("schedule my reel for friday at 6pm")).toBeNull();
  });
});
