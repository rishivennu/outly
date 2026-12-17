/**
 * R1503: the kit's Sweep (components/liquid-glass/glass-sweep.ts) wherever a job is done and the screen becomes
 * another: a post goes out or is booked, a batch is booked in full, a send ends with every place out, Liquid Glass
 * goes on or off. The turn helper (components/glass/turn.ts) against a stand-in kit and page, then the wiring at
 * every place that uses it, so classic keeps changing at once and a failed job never turns anything.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");

/* ---------- a stand-in page ---------- */
class El {
  isConnected = true;
  attrs = new Set<string>();
  box = { left: 100, top: 200, width: 120, height: 44, right: 220, bottom: 244 };
  inner: El | null = null;
  closest() {
    return this;
  }
  matches() {
    return true;
  }
  hasAttribute(a: string) {
    return this.attrs.has(a);
  }
  querySelector() {
    return this.inner;
  }
  getBoundingClientRect() {
    return this.box;
  }
}
class Input extends El {}
const page = { ui: "glass" as string | undefined, hidden: false, reduce: false, vt: true, gl: true, active: null as El | null };
const doc = {
  get hidden() {
    return page.hidden;
  },
  documentElement: {
    dataset: {
      get ui() {
        return page.ui;
      },
    },
  },
  get startViewTransition() {
    return page.vt ? () => {} : undefined;
  },
  body: new El(),
  get activeElement() {
    return page.active;
  },
};
const win = {
  addEventListener: () => {},
  matchMedia: () => ({ matches: page.reduce }),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
};

/* ---------- a stand-in kit ---------- */
type Opts = { at: { x: number; y: number }; keep?: unknown; under?: unknown; from?: string; work: Promise<unknown>; change: () => unknown };
const kit = {
  calls: [] as Opts[],
  warmed: 0,
  plays: true,
  /** How the stand-in turns: at once, never (a stalled frame), or twice (the late timer and the kit). */
  runs: "now" as "now" | "never" | "twice",
  sweepFrom: (control: El, from: string) => ({ at: { x: control.box.left + 60, y: control.box.top + 22 }, keep: control, from }),
  sweepPage(o: Opts) {
    kit.calls.push(o);
    if (!kit.plays) return false;
    if (kit.runs !== "never") queueMicrotask(() => void o.work.then(() => o.change()));
    if (kit.runs === "twice") setTimeout(() => o.change(), 5);
    return true;
  },
  warmSweep: () => {
    kit.warmed++;
    return () => {};
  },
};
let loads = 0;
let load: () => Promise<typeof kit> = () => Promise.reject(new Error("offline"));

let T: typeof import("../components/glass/turn");
const G = globalThis as Record<string, unknown>;
const KEYS = ["window", "document", "Element", "HTMLInputElement", "innerWidth", "innerHeight"];
const saved = new Map<string, unknown>();
const LAZY = "../components/glass/lazy";
let real: Record<string, unknown> = {};
beforeAll(async () => {
  // A copy of the real slots first: a module mock lasts for the whole run, and the button imports this module too.
  real = { ...(await import(LAZY)) };
  for (const k of KEYS) if (k in G) saved.set(k, G[k]);
  Object.assign(globalThis, { window: win, document: doc, Element: El, HTMLInputElement: Input, innerWidth: 1280, innerHeight: 800 });
  mock.module(LAZY, () => ({
    ...real,
    hasWebGL2: () => page.gl,
    loadSweep: () => {
      loads++;
      return load();
    },
  }));
  T = await import("../components/glass/turn");
});
// The suite runs every file in one process: the next file gets the real slots and the globals it had.
afterAll(() => {
  mock.module(LAZY, () => real);
  for (const k of KEYS) {
    if (saved.has(k)) G[k] = saved.get(k);
    else delete G[k];
  }
});
const reset = () => {
  Object.assign(page, { ui: "glass", hidden: false, reduce: false, vt: true, gl: true, active: null });
  kit.calls = [];
  kit.plays = true;
  kit.runs = "now";
};

describe("R1503 when a turn can play", () => {
  test("only on Liquid Glass, or while turning it on (always)", () => {
    reset();
    expect(T.canTurn()).toBe(true);
    page.ui = undefined;
    expect(T.canTurn()).toBe(false);
    expect(T.canTurn(true)).toBe(true);
  });
  test("never under reduced motion, without view transitions, without WebGL2, or in a hidden tab", () => {
    for (const k of ["reduce", "vt", "gl", "hidden"] as const) {
      reset();
      (page as Record<string, unknown>)[k] = k === "reduce" || k === "hidden";
      expect(T.canTurn(true)).toBe(false);
    }
  });
});

describe("R1503 the turn helper", () => {
  test("classic: the screen changes at once and the wave's code is never fetched", async () => {
    reset();
    page.ui = undefined;
    const before = loads;
    const turn = T.beginTurn();
    let ran = 0;
    const p = turn(() => void ran++);
    expect(ran).toBe(1);
    await p;
    expect(loads).toBe(before);
    expect(kit.calls.length).toBe(0);
  });
  test("a wave whose code can't load changes the screen at once, and the next job tries the fetch again", async () => {
    reset();
    load = () => Promise.reject(new Error("offline"));
    const before = loads;
    let ran = 0;
    await T.beginTurn()(() => void ran++);
    expect(ran).toBe(1);
    expect(kit.calls.length).toBe(0);
    load = async () => kit;
    await T.beginTurn()(() => void ran++);
    expect(loads).toBe(before + 2);
    expect(ran).toBe(2);
  });
  test("on glass: fetched and warmed as the job starts, a ring out of what was pressed once it is done", async () => {
    reset();
    // The focused control (a key press). A click is tracked the same way, by a listener set up as the module loads.
    const btn = new El();
    page.active = btn;
    const warmed = kit.warmed;
    const turn = T.beginTurn();
    await new Promise((r) => setTimeout(r, 0));
    expect(kit.warmed).toBe(warmed + 1);
    let ran = 0;
    await turn(() => void ran++);
    expect(ran).toBe(1);
    expect(kit.calls.length).toBe(1);
    const o = kit.calls[0]!;
    expect(o.from).toBe("center");
    expect(o.keep).toBe(btn);
    expect(o.at).toEqual({ x: 160, y: 222 });
    expect("under" in o).toBe(false);
  });
  test("a pressed glass control is crossed by the ring (under: null), never kept as a hole in it", async () => {
    reset();
    const host = new El();
    host.attrs.add("data-glass-host");
    await T.beginTurn({ control: host })(() => {});
    expect(kit.calls[0]!.under).toBeNull();
    reset();
    const outer = new El();
    outer.inner = new El();
    await T.beginTurn({ control: outer })(() => {});
    expect(kit.calls[0]!.under).toBeNull();
  });
  test("a change nobody made here (press: false) opens from the middle, even with a control focused", async () => {
    reset();
    page.active = new El();
    await T.beginTurn({ press: false })(() => {});
    expect(kit.calls[0]!.at).toEqual({ x: 640, y: 400 });
    expect("keep" in kit.calls[0]!).toBe(false);
  });
  test("nothing pressed on screen: the ring opens from the middle of the screen", async () => {
    reset();
    const gone = new El();
    gone.isConnected = false;
    await T.turnPage(() => {}, { control: gone });
    expect(kit.calls[0]!.at).toEqual({ x: 640, y: 400 });
    expect(kit.calls[0]!.from).toBe("center");
  });
  test("a wave that can't start (one already on screen) changes the screen at once", async () => {
    reset();
    kit.plays = false;
    let ran = 0;
    await T.turnPage(() => void ran++);
    expect(kit.calls.length).toBe(1);
    expect(ran).toBe(1);
  });
  test("the screen changes once, even when the late timer and the kit both get to it", async () => {
    reset();
    kit.runs = "twice";
    let ran = 0;
    await T.turnPage(() => void ran++);
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toBe(1);
  });
  test("a change that throws rejects the turn (the job's own catch shows it)", async () => {
    reset();
    await expect(
      T.turnPage(() => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
  test("a finished job never waits long for the wave, and a stalled one still gets its screen", () => {
    expect(T.TURN_WAIT_MS).toBe(700);
    expect(T.TURN_LATE_MS).toBe(3000);
    const s = read("components/glass/turn.ts");
    expect(s).toContain("Promise.race([opts.ready ?? fetchSweep(), wait(TURN_WAIT_MS).then(() => null)])");
    expect(s).toContain("if (!ran) late = window.setTimeout(apply, TURN_LATE_MS);");
    expect(s).toContain("window.clearTimeout(late);");
    expect(s).toContain("flushSync(change);");
    // The press a job was started from: every click, in the capture phase, before the job's own handler runs.
    expect(s).toContain('window.addEventListener(\n    "click",');
    expect(s).toContain("{ capture: true, passive: true },");
    // One press anchors one turn: a send that ends right after its launch opens from the middle instead.
    expect(s).toContain("const control = shown(opts.control) ?? (opts.press === false ? null : recent());\n  // One press starts one job: a later turn in the same moment (a send that ends) doesn't leave from it again.\n  pressed = null;");
  });
});

/** The body of `const name = async ...` up to its closing line at the given indent. */
const body = (src: string, start: string, indent = "  ") => {
  const i = src.indexOf(start);
  expect(i).toBeGreaterThan(-1);
  const end = src.indexOf(`\n${indent}};\n`, i);
  return src.slice(i, end);
};
/** beginTurn is taken inside the press: before the job's first wait. */
const takenInPress = (fn: string) => {
  const b = fn.indexOf("beginTurn(");
  expect(b).toBeGreaterThan(-1);
  expect(b).toBeLessThan(fn.indexOf("await "));
};

describe("R1503 every finished job that turns a screen", () => {
  test("the Sweep is the fourth lazy chunk, and turn.ts only ever imports its types", () => {
    expect(read("components/glass/lazy.tsx")).toContain('export const loadSweep = () => import("./kit/sweep");');
    expect(read("components/glass/kit/sweep.ts")).toContain('export { sweepFrom, sweepPage, warmSweep } from "@/components/liquid-glass/glass-sweep";');
    const t = read("components/glass/turn.ts");
    expect(t).toContain('import type * as SweepKit from "./kit/sweep";');
    expect(t).not.toMatch(/^import\s+(?!type)[^;]*kit\//m);
  });
  test("a video post: launched in the press, turned once it is out or booked", () => {
    const fn = body(read("components/create/CreateWorkspace.tsx"), "const launch = async (how");
    takenInPress(fn);
    expect(fn).toMatch(/await turn\(\(\) => \{\n\s+if \(how === "now"\) \{\n\s+setLivePost\(r\.post\);\n\s+setPhase\("publishing"\);[\s\S]*?setPhase\("scheduled"\);[\s\S]*?window\.scrollTo\(\{ top: 0 \}\);\n\s+\}\);/);
    // A failed launch only shows its error.
    expect(fn).toContain('setLaunchError(e instanceof ApiError ? e.message : "Something got in the way. Let\'s try again.");');
  });
  test("a photo, carousel or text post: the same", () => {
    const fn = body(read("components/create/FormatComposer.tsx"), "const launch = async () =>");
    takenInPress(fn);
    expect(fn).toMatch(/await turn\(\(\) => \{\n\s+if \(mode === "now"\) \{\n\s+setLivePost\(r\.post\);\n\s+setPhase\("publishing"\);[\s\S]*?setPhase\("scheduled"\);[\s\S]*?window\.scrollTo\(\{ top: 0 \}\);\n\s+\}\);/);
  });
  test("the calendar: a booking turns, a new time just saves", () => {
    const fn = body(read("components/calendar/MoveDialog.tsx"), "const save = async (book: boolean)");
    const bk = fn.slice(fn.indexOf("if (book) {"), fn.indexOf("} else {"));
    takenInPress(bk);
    expect(bk).toContain("await turn(() => onSaved(r.post));");
    const other = fn.slice(fn.indexOf("} else {"));
    expect(other).toContain("onSaved(r.post);");
    expect(other).not.toContain("turn");
  });
  test("a batch of videos: turns only when every one is booked", () => {
    const fn = body(read("components/create/BulkPlanner.tsx"), "const book = async () =>");
    takenInPress(fn);
    expect(fn).toContain("const all = !out.failed.length && !out.skipped.length;\n      if (all) await turn(() => setDone(out));\n      else setDone(out);");
    expect(fn.indexOf('if (out.error) return toast(out.error, "error");')).toBeLessThan(fn.indexOf("await turn("));
  });
  test("a batch of photo or text posts: the same, and the press is taken before the focus moves", () => {
    const fn = body(read("components/create/BulkPostsPlanner.tsx"), "const book = async () =>");
    takenInPress(fn);
    expect(fn.indexOf("beginTurn(")).toBeLessThan(fn.indexOf('document.getElementById("bulk-status")?.focus();'));
    expect(fn).toContain("if (!r.failed.length) await turn(() => setDone(booked));\n      else setDone(booked);");
  });
  test("a send: turns once, when the check that sees it end finds every place out", () => {
    const s = read("components/create/PublishingView.tsx");
    const fn = body(s, "const refresh = useCallback(async () =>");
    expect(fn).toContain("if (turning.current) return;");
    // A slow check that left before the one that turned can't put the old screen back.
    expect(fn).toContain("if (n < shownCheck.current) return;\n      shownCheck.current = n;");
    expect(fn).toContain("if (running.current && !still && sendOutcome(next.targets, false).allDone) {");
    expect(fn).toContain("await turnPage(() => setPost(next)).catch(() => setPost(next));");
    expect(fn).toContain("} else setPost(next);");
    // No press started it: the ring opens from the middle of the screen.
    expect(fn).not.toContain("control");
    expect(s).toContain("if (active) warmTurn();");
  });
  test("Liquid Glass on or off: turns once the account saved it; without a wave it still changes at once", () => {
    const src = read("components/glass/UiStyleProvider.tsx");
    const at = src.indexOf("const set = useCallback(");
    const fn = src.slice(at, src.indexOf("}, [style]);", at));
    expect(fn.length).toBeGreaterThan(200);
    expect(fn).toContain("const turn = canTurn(true) ? beginTurn({ always: true }) : null;\n      if (!turn) setStyle(next);");
    expect(fn.indexOf("beginTurn(")).toBeLessThan(fn.indexOf("await "));
    expect(fn.indexOf('await api<{ style: UiStyle }>("/api/me/ui"')).toBeLessThan(fn.indexOf("await turn(apply)"));
    expect(fn).toContain("if (turn && r.style !== prev) await turn(apply).catch(apply);\n        else apply();");
    expect(fn).toContain("setStyle(prev);\n        throw e;");
    // Other tabs are told before this one turns; a second change asked for meanwhile gets the first one's answer.
    expect(fn.indexOf("chan.current?.postMessage({ style: r.style });")).toBeLessThan(fn.indexOf("await turn(apply)"));
    expect(fn).toContain("if (pending.current) return pending.current;");
  });
  test("light or dark: on Liquid Glass the theme turns behind the Sweep; elsewhere the cross-fade stays", () => {
    const t = read("components/shared/ThemeToggle.tsx");
    const apply = t.slice(t.indexOf("function apply("), t.indexOf("export const THEME_EVENT"));
    // After the reduced-motion and first-paint exits, before the cross-fade.
    const glass = apply.indexOf("if (canTurn() && !isIosHomeScreenApp()) {");
    expect(glass).toBeGreaterThan(apply.indexOf('if (!animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return paint();'));
    expect(glass).toBeLessThan(apply.indexOf("startViewTransition"));
    // One ring for the several controls that follow the OS; it leaves the pressed control only for a tap.
    expect(apply).toContain("if (turning) return;\n    turning = true;\n    void beginTurn({ press: pressed })(latest)\n      .catch(latest)\n      .finally(() => {\n        turning = false;");
    expect(t).toContain("apply(choice, true, true);");
    expect(t).toContain("apply(c, true);");
    expect(t).toContain('stored() === "system" && apply("system", true);');
    // The turn paints the theme asked for last, read when it lands.
    expect(apply).toContain("const c = el.dataset.theme;");
    // The fetch happens while the glass page is idle, so the pick doesn't wait for it.
    expect(read("components/glass/UiStyleProvider.tsx")).toContain("idle(() => {\n      preloadGlass();\n      warmTurn();\n    });");
  });
  test("Settings: while the look is saved, the picked tile is the one that says so", () => {
    const s = read("components/settings/UiStylePref.tsx");
    expect(s).toContain("const shown = busy && want ? want : cur;");
    expect(s).toContain("const on = shown === t.id;");
    expect(s).toContain("} finally {\n      setWant(null);\n    }");
  });
});
