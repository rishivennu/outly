import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
const la = read("components/admin/liveassist/LiveAssistConsole.tsx");
const menu = read("components/admin/liveassist/menu.tsx");

/** The source of one function, from its declaration to the next top-level line that closes it. */
const fnBody = (src: string, start: string) => {
  const at = src.indexOf(start);
  expect(at).toBeGreaterThan(-1);
  return src.slice(at, src.indexOf("\n  }, [", at) + 200);
};

describe("R1381 Live Support: a Refresh for chats that have not shown up", () => {
  test("the queue header has a Refresh beside its title, before Filters", () => {
    const head = la.slice(la.indexOf('aria-label="Queue"'), la.indexOf("<FiltersButton open={showFilters}") + 1);
    expect(head).toContain('<RefreshButton state={reload} onClick={() => void reloadNow()} label="Refresh conversations" />');
    expect(head.indexOf("<RefreshButton")).toBeGreaterThan(head.indexOf("</h2>"));
  });

  test("Refresh reads the queue now, the open chat in full, and wakes paused updates", () => {
    const body = fnBody(la, 'const reloadNow = useCallback(async (from?: "menu") => {');
    expect(body).toContain("if (reloading.current) return;");
    expect(body).toContain("activity.current = Date.now();");
    expect(body).toContain("setPaused(false);");
    expect(body).toContain("loadQueue(), id ? loadDetail(id, true) : Promise.resolve(true)");
    expect(body).toContain("const ok = okQ && okD;");
    expect(body).toContain('setReload(ok ? "done" : "failed");');
    expect(body).toContain('setTimeout(() => setReload("idle"), RELOAD_NOTE_MS)');
    expect(la).toContain("useEffect(() => () => clearTimeout(reloadTimer.current), []);");
  });

  test("the reads say whether they worked, a stale answer still counts as fine", () => {
    expect(la).toContain("const loadQueue = useCallback(async (): Promise<boolean> => {");
    expect(la).toContain("const loadDetail = useCallback(async (id: string, full = false): Promise<boolean> => {");
    const q = fnBody(la, "const loadQueue = useCallback(");
    expect(q).toContain("if (key !== qsRef.current) return true;");
    expect(q).toContain("setQErr(true);\n      return false;");
    const d = fnBody(la, "const loadDetail = useCallback(");
    expect(d.match(/return false;/g)?.length).toBe(1);
  });

  test("a full read (Refresh) that lands after a newer poll still adds what it found; a late poll is dropped", () => {
    const d = fnBody(la, "const loadDetail = useCallback(");
    expect(d).toContain("const late = n < detailShown.current;");
    expect(d).toContain("if (late && !full) return true;");
    expect(d).toContain("if (!late) {\n        detailShown.current = n;\n        setD(r);\n        setDErr(null);\n      }");
    expect(d).toContain("if (r.customer) setInfo(r.customer);");
    expect(d).toContain("mergeLive(r.full && !late ? m.filter((x) => x.pending || x.failed) : m, r.messages, toMsg)");
    // A late full read that fails reports the failure but leaves the newer chat on screen.
    expect(d).toContain("if (n < detailShown.current) return !full;");
    expect(d).not.toContain("selRef.current !== id || n < detailShown.current");
  });

  test("the button: a 44px icon button, turns while busy (stays still under reduced motion), a tick after, heard by screen readers", () => {
    const at = la.indexOf("function RefreshButton(");
    const btn = la.slice(at, la.indexOf("\nfunction QueueList(", at));
    expect(btn).toContain('size="icon"');
    expect(btn).toContain("aria-label={label}");
    expect(btn).toContain('aria-busy={state === "busy" || undefined}');
    expect(btn).toContain('state === "busy" && "animate-spin motion-reduce:animate-none"');
    expect(btn).toContain('<Check className="h-4 w-4 text-success-ink" aria-hidden />');
    expect(btn).toContain('<span role="status" className="sr-only">');
    expect(la).toContain('const RELOAD_SAID: Record<ReloadState, string> = { idle: "", busy: "Refreshing", done: "Up to date", failed: "Couldn\'t refresh. Check the connection and try again." };');
    expect(la).toContain("const RELOAD_MIN_MS = 450;");
  });

  test("inside a chat (a phone has no list on screen) the chat menu has Refresh this chat", () => {
    expect(menu).toContain("onRefresh: () => void;");
    expect(menu).toContain('<button type="button" onClick={done(p.onRefresh)} className={row}>\n            <RefreshCw className="h-4 w-4 text-muted-foreground" aria-hidden />\n            Refresh this chat\n          </button>');
    expect(menu).toContain("MoreHorizontal, RefreshCw, RotateCcw");
    expect(la).toContain('onRefresh={() => void reloadNow("menu")}');
  });

  test("the menu's Refresh says how it went in a toast (the queue header and its tick are hidden behind a chat on a phone)", () => {
    const body = fnBody(la, 'const reloadNow = useCallback(async (from?: "menu") => {');
    expect(body).toContain('if (from === "menu") toast(ok ? "This chat is up to date." : RELOAD_SAID.failed, ok ? "ok" : "error");');
    expect(body).toContain("}, [activity, loadQueue, loadDetail, toast]);");
  });

  test("beside an open chat (a list as narrow as 260px) Filters is an icon with its name kept, so the title still reads", () => {
    const at = la.indexOf("function FiltersButton(");
    const fb = la.slice(at, la.indexOf("\n}\n", at));
    expect(fb).toContain('compact ? "min-w-11 px-2.5" : "px-3"');
    expect(fb).toContain('<span className={cn(compact && "sr-only")}>Filters</span>');
    expect(fb).toContain('<Tooltip text="Filters" side="bottom">');
    expect(la).toContain("compact={!!sel}");
  });

  test("the R1380 note on compact still sits right above QueueList", () => {
    expect(la).toContain("only. */\nfunction QueueList(");
    expect(la.indexOf("R1380: `compact`")).toBeGreaterThan(la.indexOf("function RefreshButton("));
  });

  test("no em or en dashes in the new copy", () => {
    for (const s of [la.slice(la.indexOf("R1381"), la.indexOf("function QueueList(")), menu]) expect(s).not.toMatch(/[\u2013\u2014]/);
  });
});
