/**
 * R1620: the dynamic Liquid Glass dock (the phone tab bar). The pure core (lib/client/dock-core.ts), the settle and the
 * device copy of the preferences, the routes against the throwaway database, and the source rules the browser keeps.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import {
  DOCK, DOCK_DEFAULT, DOCK_HREF, DOCK_INTRO_VERSION, DOCK_QUICKS, applyDock, dockAnswer, dockForcedOpen, dockFullWidth, dockGeometry, dockIntroDue,
  dockLowEnd, dockOrder, dockHrefs, dockScrollAt, dockSettleTarget, dockSmooth, dockSpring, dockStep, dockY, newestDock, parseDock, parseDockIntro, type DockScroll,
} from "../lib/client/dock-core";
import { parseUiPrefs, serializeUiPrefs } from "../lib/nav-config";
import { runSettle } from "../lib/client/dock-motion";

type Jar = Map<string, { value: string; opts: Record<string, unknown> }>;
const jar: Jar = ((globalThis as { __testCookieJar?: Jar }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const run = (from: DockScroll, ys: number[], dt = 16) => ys.reduce((s, y) => dockStep(s, y, s.t + dt), from);

describe("order", () => {
  test("the quick action sits in the centre, the other four keep their home order", () => {
    expect(dockOrder("create")).toEqual(["home", "calendar", "create", "inbox", "analytics"]);
    expect(dockOrder("analytics")).toEqual(["home", "create", "analytics", "calendar", "inbox"]);
    expect(dockOrder("home")).toEqual(["create", "calendar", "home", "inbox", "analytics"]);
    expect(dockOrder("calendar")).toEqual(["home", "create", "calendar", "inbox", "analytics"]);
    expect(dockOrder("inbox")).toEqual(["home", "create", "inbox", "calendar", "analytics"]);
  });
  test("every choice keeps all five destinations", () => {
    for (const q of DOCK_QUICKS) {
      expect(dockHrefs(q)[2]).toBe(DOCK_HREF[q]);
      expect([...dockHrefs(q)].sort()).toEqual(Object.values(DOCK_HREF).sort());
    }
  });
});

describe("scroll progress", () => {
  test("under 10px nothing moves; past it only the rest counts, so there is no jump", () => {
    const at = dockScrollAt(300, 0);
    expect(run(at, [305, 310]).p).toBe(0);
    expect(run(at, [305, 310, 321]).p).toBeCloseTo(11 / DOCK.down, 6);
  });
  test("the same distance folds it the same, in one fast move or many slow ones", () => {
    const at = dockScrollAt(300, 0);
    expect(run(at, [420]).p).toBeCloseTo(run(at, [320, 340, 360, 380, 400, 420]).p, 6);
    expect(run(at, [2000]).p).toBe(1);
  });
  test("a turn reverses from where it is, faster than it folded, never from an end", () => {
    const mid = run(dockScrollAt(300, 0), [420]);
    expect(mid.p).toBeCloseTo(110 / 220, 6);
    const jitter = run(mid, [414]);
    expect(jitter.p).toBe(mid.p);
    const back = run(mid, [396]);
    expect(back.p).toBeCloseTo(mid.p - 14 / DOCK.up, 6);
    expect(run(back, [380]).p).toBeCloseTo(back.p - 16 / DOCK.up, 6);
  });
  test("p stays inside 0..1 through rapid direction changes", () => {
    let s = dockScrollAt(500, 0);
    for (let i = 0; i < 200; i++) {
      s = dockStep(s, 500 + (i % 2 ? 1 : -1) * ((i * 37) % 400), s.t + 8);
      expect(s.p).toBeGreaterThanOrEqual(0);
      expect(s.p).toBeLessThanOrEqual(1);
    }
  });
  test("overscroll at either end is not a scroll", () => {
    expect(dockY(-80, 3000, 800)).toBe(0);
    expect(dockY(2300, 3000, 800)).toBe(2200);
    expect(dockY(50, 600, 800)).toBe(0);
  });
});

describe("held open", () => {
  const far = { y: 600, scrollHeight: 3000, viewport: 800, mode: "dynamic" as const };
  test("a long page mid-read is free to fold", () => expect(dockForcedOpen(far)).toBe(false));
  test("the top, a short page, always expanded, the keyboard and assistive focus hold it", () => {
    expect(dockForcedOpen({ ...far, y: 23 })).toBe(true);
    expect(dockForcedOpen({ ...far, y: 24 })).toBe(false);
    expect(dockForcedOpen({ ...far, scrollHeight: 999 })).toBe(true);
    expect(dockForcedOpen({ ...far, scrollHeight: 1000 })).toBe(false);
    expect(dockForcedOpen({ ...far, mode: "expanded" })).toBe(true);
    expect(dockForcedOpen({ ...far, keyboard: true })).toBe(true);
    expect(dockForcedOpen({ ...far, assistive: true })).toBe(true);
  });
});

describe("settle", () => {
  test("fast: the way it was going; slow: the nearer end", () => {
    expect(dockSettleTarget(0.1, 0.5)).toBe(1);
    expect(dockSettleTarget(0.9, -0.5)).toBe(0);
    expect(dockSettleTarget(0.4, 0.3)).toBe(0);
    expect(dockSettleTarget(0.6, -0.3)).toBe(1);
  });
  test("the spring lands on both ends within a second, from anywhere, with a small overshoot", () => {
    for (const to of [0, 1]) {
      let s = { x: 0.5, v: 0, done: false };
      let n = 0;
      let past = 0;
      while (!s.done && n++ < 60) {
        s = dockSpring(s.x, s.v, to, 1 / 60);
        past = Math.max(past, to ? s.x - 1 : -s.x);
      }
      expect(s).toEqual({ x: to, v: 0, done: true });
      expect(past).toBeLessThan(0.05);
    }
  });
  test("smooth takes 260ms, only ever forward", () => {
    let last = 0;
    for (let ms = 0; ms <= 260; ms += 10) {
      const { x } = dockSmooth(0, 1, ms);
      expect(x).toBeGreaterThanOrEqual(last);
      last = x;
    }
    expect(dockSmooth(0, 1, 260)).toEqual({ x: 1, done: true });
    expect(dockSmooth(0, 1, 250).done).toBe(false);
  });
  test("runSettle starts at the current progress, lands once, and a stop ends it", () => {
    const g = globalThis as unknown as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
    const was = [g.requestAnimationFrame, g.cancelAnimationFrame];
    let next: ((t: number) => void) | null = null;
    g.requestAnimationFrame = (f: (t: number) => void) => ((next = f), 1);
    g.cancelAnimationFrame = () => void (next = null);
    try {
      const seen: number[] = [];
      let landed = 0;
      runSettle({ from: 0.4, to: 1, motion: "spring", frame: (p) => seen.push(p), done: () => landed++ });
      for (let t = 0; next && t < 2000; t += 16) {
        const f = next as (t: number) => void;
        next = null;
        f(t);
      }
      expect(Math.abs(seen[0]! - 0.4)).toBeLessThan(0.1);
      expect(seen.at(-1)).toBe(1);
      expect(landed).toBe(1);
      const stop = runSettle({ from: 1, to: 0, motion: "smooth", frame: () => {}, done: () => landed++ });
      stop();
      expect(next).toBeNull();
      expect(landed).toBe(1);
      // reduced motion never passes through the middle
      const jump: number[] = [];
      runSettle({ from: 0, to: 1, motion: "reduced", frame: (p) => jump.push(p), done: () => landed++ });
      expect(jump).toEqual([1]);
      expect(landed).toBe(2);
    } finally {
      [g.requestAnimationFrame, g.cancelAnimationFrame] = was;
    }
  });
});

describe("geometry", () => {
  test("open: the full pill, nothing moved; folded: a 60px circle with only the centre left", () => {
    const open = dockGeometry(0, 366);
    expect(open).toMatchObject({ w: 366, h: 60, radius: 30, scale: 1, sidesTap: true });
    for (const i of open.items) expect(i).toMatchObject({ scale: 1, opacity: 1 });
    const shut = dockGeometry(1, 366);
    expect(shut.w).toBe(shut.h);
    expect(shut.items[2]).toEqual({ x: 0, scale: 1, opacity: 1 });
    expect(shut.items[0]!.x).toBeCloseTo(2 * shut.slot, 6);
    expect(shut.items[4]!.x).toBeCloseTo(-2 * shut.slot, 6);
    expect(shut.items[0]!.opacity).toBe(0);
    expect(shut.sidesTap).toBe(false);
  });
  test("symmetrical all the way, the sides gone by 0.7, the bar's scale at its floor by 0.35", () => {
    for (let p = 0; p <= 1; p += 0.05) {
      const { items } = dockGeometry(p, 366);
      expect(items[0]!.x + items[4]!.x).toBeCloseTo(0, 6);
      expect(items[1]!.x + items[3]!.x).toBeCloseTo(0, 6);
    }
    expect(dockGeometry(0.7, 366).sideOpacity).toBeCloseTo(0, 6);
    expect(dockGeometry(0.35, 366).scale).toBeCloseTo(0.92, 6);
    expect(dockGeometry(1, 366).scale).toBeCloseTo(0.92, 6);
  });
  test("targets stay at least 44 x 44 on a 320px phone, open and folded", () => {
    expect(dockGeometry(0, dockFullWidth(320)).slot).toBeGreaterThanOrEqual(44);
    expect(DOCK.circle * DOCK.barScale).toBeGreaterThanOrEqual(44);
    expect(dockFullWidth(768)).toBe(440);
  });
  test("low-end phones are found by cores or memory, unknown is not low", () => {
    expect(dockLowEnd(4, undefined)).toBe(true);
    expect(dockLowEnd(8, 4)).toBe(true);
    expect(dockLowEnd(8, 8)).toBe(false);
    expect(dockLowEnd(undefined, undefined)).toBe(false);
  });
});

describe("preferences", () => {
  const A = "2026-12-29T10:00:00.000Z";
  const B = "2026-12-29T11:00:00.000Z";
  test("absent or junk values are the defaults, never a throw", () => {
    for (const v of [null, undefined, 3, "x", [], { mode: "sideways", quick: 7, motion: null, look: {}, at: "yesterday" }]) expect(parseDock(v)).toEqual(DOCK_DEFAULT);
    expect(parseDock({ quick: "inbox", look: "wood" })).toEqual({ ...DOCK_DEFAULT, quick: "inbox" });
  });
  test("a change keeps the other fields, reset brings the defaults back, both stamped", () => {
    const p = applyDock(DOCK_DEFAULT, { quick: "inbox" }, A);
    expect(applyDock(p, { look: "solid" }, B)).toEqual({ ...DOCK_DEFAULT, quick: "inbox", look: "solid", at: B });
    expect(applyDock(p, "reset", B)).toEqual({ ...DOCK_DEFAULT, at: B });
  });
  test("the newer copy wins; a tie or an unstamped local copy goes to the account", () => {
    const old = { ...DOCK_DEFAULT, quick: "home" as const, at: A };
    const fresh = { ...DOCK_DEFAULT, quick: "inbox" as const, at: B };
    expect(newestDock(fresh, old)).toBe(fresh);
    expect(newestDock(old, fresh)).toBe(fresh);
    expect(newestDock({ ...old }, old)).toBe(old);
    expect(newestDock({ ...old, at: null }, DOCK_DEFAULT)).toBe(DOCK_DEFAULT);
    expect(newestDock(null, old)).toBe(old);
  });
  test("User.uiPrefs carries them beside the rest and drops junk", () => {
    const p = parseUiPrefs(JSON.stringify({ v: 1, nav: "dock", dock: { quick: "inbox", junk: 1, at: A }, dockIntro: { v: 1, state: "customized", at: A } }));
    expect(p.nav).toBe("dock");
    expect(p.dock).toEqual({ ...DOCK_DEFAULT, quick: "inbox", at: A });
    expect(parseUiPrefs(serializeUiPrefs(p))).toEqual(p);
    const bad = parseUiPrefs(JSON.stringify({ dock: "x", dockIntro: { v: "1", state: "maybe" } }));
    expect(bad).toEqual({ v: 1 });
  });
  test("the announcement is due until this version is answered", () => {
    expect(dockIntroDue(undefined)).toBe(true);
    expect(dockIntroDue({ v: DOCK_INTRO_VERSION - 1, state: "dismissed", at: A })).toBe(true);
    expect(dockIntroDue({ v: DOCK_INTRO_VERSION, state: "dismissed", at: A })).toBe(false);
    expect(parseDockIntro({ v: 1, state: "tried" })).toBeUndefined();
    expect(dockAnswer(undefined, undefined)).toEqual({ dock: DOCK_DEFAULT, intro: { version: 1, seen: false } });
  });
});

describe("the device copy (dock-prefs.ts)", () => {
  test("a newer local change is sent up, but never someone else's", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const had = ["localStorage", "fetch"].map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
    const store = new Map<string, string>();
    const sent: { url: string; body: unknown }[] = [];
    Object.defineProperty(g, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    Object.defineProperty(g, "fetch", {
      configurable: true,
      writable: true,
      value: async (url: string, init: RequestInit) => {
        sent.push({ url, body: JSON.parse(String(init.body)) });
        return Response.json({ dock: { ...DOCK_DEFAULT, quick: "home", at: "2026-12-29T12:00:00.000Z" } });
      },
    });
    try {
      const { seedDock } = await import("../lib/client/dock-prefs");
      store.set("outlly:dock", JSON.stringify({ ...DOCK_DEFAULT, quick: "inbox", at: "2026-12-29T11:00:00.000Z", who: "ann" }));
      seedDock("bob", DOCK_DEFAULT);
      expect(sent).toEqual([]);
      expect(JSON.parse(store.get("outlly:dock")!)).toMatchObject({ who: "bob", quick: "create" });
      store.set("outlly:dock", JSON.stringify({ ...DOCK_DEFAULT, quick: "inbox", at: "2026-12-29T11:00:00.000Z", who: "ann" }));
      seedDock("ann", { ...DOCK_DEFAULT, at: "2026-12-29T10:00:00.000Z" });
      expect(sent).toEqual([{ url: "/api/me/dock", body: { mode: "dynamic", quick: "inbox", motion: "spring", look: "glass" } }]);
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      for (const [k, d] of had) d ? Object.defineProperty(g, k, d) : delete g[k];
    }
  });
});

describe("GET/PUT /api/me/dock, POST /api/me/dock/intro", () => {
  let db: typeof import("../lib/db").db;
  let cookie = "";
  let id = "";
  // biome-ignore lint: route handlers
  const R: Record<string, any> = {};
  beforeAll(async () => {
    db = (await import("../lib/db")).db;
    const auth = await import("../lib/auth");
    cookie = (await import("../lib/session-cookie")).SESSION_COOKIE;
    R.dock = await import("../app/api/me/dock/route");
    R.intro = await import("../app/api/me/dock/intro/route");
    const u = await db.user.create({ data: { name: "R1620", email: `r1620-${Date.now()}@test.dev`, uiPrefs: JSON.stringify({ v: 1, nav: "dock" }) } });
    id = u.id;
    jar.clear();
    await auth.createSession(id);
  }, 60_000);
  afterAll(async () => {
    jar.clear();
    await db.user.deleteMany({ where: { id } });
  });
  const call = async (h: (r: NextRequest, c: never) => Promise<Response>, path: string, method: string, body?: unknown, signedIn = true) => {
    const s = signedIn ? jar.get(cookie)?.value : undefined;
    const kept = new Map(jar);
    if (!signedIn) jar.clear();
    const res = await h(new NextRequest(`http://localhost${path}`, { method, headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": "10.16.20.1", "content-type": "application/json", ...(s ? { cookie: `${cookie}=${s}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: {} } as never);
    if (!signedIn) for (const [k, v] of kept) jar.set(k, v);
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  const put = (body: unknown) => call(R.dock.PUT, "/api/me/dock", "PUT", body);

  test("signed out: 401", async () => {
    expect((await call(R.dock.GET, "/api/me/dock", "GET", undefined, false)).status).toBe(401);
  });
  test("defaults first, never cached", async () => {
    const r = await call(R.dock.GET, "/api/me/dock", "GET");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.body).toEqual({ dock: DOCK_DEFAULT, intro: { version: 1, seen: false } });
  });
  test("a partial change keeps the rest, stamps it and leaves the other preferences alone", async () => {
    expect((await put({ quick: "inbox" })).body.dock).toMatchObject({ quick: "inbox", mode: "dynamic", look: "glass" });
    const r = await put({ look: "solid" });
    expect(r.body.dock).toMatchObject({ quick: "inbox", look: "solid" });
    expect(Number.isNaN(Date.parse(r.body.dock.at))).toBe(false);
    expect(parseUiPrefs((await db.user.findUnique({ where: { id } }))!.uiPrefs).nav).toBe("dock");
  });
  test("unknown keys, unknown values and an empty change: 400", async () => {
    for (const b of [{ size: 3 }, { quick: "settings" }, { quick: "home", at: "2030-01-01T00:00:00Z" }, {}, [], null, { reset: false }, { reset: true, quick: "home" }]) expect((await put(b)).status).toBe(400);
  });
  test("reset", async () => {
    const r = await put({ reset: true });
    expect(r.body.dock).toEqual({ ...DOCK_DEFAULT, at: r.body.dock.at });
    expect(r.body.dock.at).toBeString();
  });
  test("the announcement's answer is kept on the account and does not touch the dock", async () => {
    await put({ quick: "calendar" });
    expect((await call(R.intro.POST, "/api/me/dock/intro", "POST", { state: "later" })).status).toBe(400);
    expect((await call(R.intro.POST, "/api/me/dock/intro", "POST", { state: "dismissed" })).body).toEqual({ ok: true });
    const r = await call(R.dock.GET, "/api/me/dock", "GET");
    expect(r.body.intro).toEqual({ version: 1, seen: true });
    expect(r.body.dock.quick).toBe("calendar");
  });
});

describe("the bar (source rules)", () => {
  const nav = src("components/shell/Nav.tsx");
  const hook = nav.slice(nav.indexOf("function useDock"), nav.indexOf("function useSlideTabs"));
  const css = src("app/globals.css");
  test("one nav, no React state on the scroll path, a passive listener, page size read only on resize", () => {
    expect(nav.match(/aria-label="Primary"/g)?.length).toBe(1);
    expect(hook).not.toContain("useState");
    expect(hook).toContain('window.addEventListener("scroll", onScroll, { passive: true });');
    const frame = hook.slice(hook.indexOf("const frame = "), hook.indexOf("const onScroll = "));
    expect(frame).not.toMatch(/scrollHeight(?!: st\.page)|getBoundingClientRect|offsetWidth|getComputedStyle/);
    expect(hook).toContain("st.page = root.scrollHeight;");
  });
  test("opening on purpose drops the waiting settle and rides out the browser's scroll restore", () => {
    expect(hook).toContain("const open = (quiet = 0) => {\n      clearTimeout(idle);");
    expect(hook).toContain("ctl.current?.open(ROUTE_QUIET);");
    expect(hook).toContain("if (t < st.quietTo || held()) {");
    expect(hook).toContain("if (st.p > 0 && st.p < 1) idle = setTimeout(rest, 300);");
  });
  test("dialogs, full screen, drags and typing hold it", () => {
    expect(nav).toContain('body[data-scroll-locked], [role="dialog"][data-state="open"]');
    expect(hook).toContain("st.drag || !!document.fullscreenElement || !!document.activeElement?.matches(TYPING)");
  });
  test("reduced motion cross-fades; all five stay links, never inert or aria-hidden", () => {
    expect(hook).toContain('still.matches ? "reduced" : cfg.current.motion');
    const bar = nav.slice(nav.indexOf("export function MobileNav"), nav.indexOf("export function MobileTopBar"));
    expect(bar).not.toContain("inert");
    expect(bar).toContain('aria-current={active ? "page" : undefined}');
    expect(bar).toContain("data-tour={TOUR[href]}");
  });
  test("CSS: same centre, no transition on what the frames write, no new lime, no transition-all", () => {
    // the lime pill rides its icon through the fold: a separate `scale` would shorten its slide
    expect(readFileSync("app/globals.css", "utf8")).toMatch(/\[data-ind-side\]:not\(\[data-none\]\) \.mtab-ind \{ opacity: var\(--dock-io, 1\); transform: translateX\([^;]+\) scale\(var\(--dock-is, 1\)\); \}/);
    const dock = css.slice(css.indexOf("/* R1620: the dynamic dock"), css.indexOf("R1214: one liquid glass button system"));
    expect(dock).toContain("transition: translate .3s var(--ease-liquid), opacity .3s var(--ease-liquid);");
    expect(dock).toContain(".mtab[data-dock][data-folding] .mtab-item:not([data-quick]) { pointer-events: none; }");
    expect(dock).not.toMatch(/transition: ?all|#[0-9a-f]{3,8}\b/i);
  });
});

describe("the panel and the announcement", () => {
  const panel = src("components/shell/DockPanel.tsx");
  const intro = src("components/shell/DockIntro.tsx");
  test("the user's words, word for word", () => {
    expect(intro).toContain('title="Your navigation. Your way."');
    expect(intro).toContain("Your navigation now adapts as you scroll, giving your content more space while keeping your favorite action within reach. Choose what stays visible and make Outlly work the way you do.");
    expect(intro).toContain("Customize my navigation");
    expect(intro).toContain("Maybe later");
  });
  test("phones only, never on Create or the Editor, never over work or another card", () => {
    expect(intro).toContain('matchMedia("(max-width: 1023.98px)")');
    expect(intro).toContain("/^\\/(create|editor)(\\/|$)/");
    expect(intro).toContain('[role="progressbar"]:not(${METERS})');
    // Home keeps finished "Published" step bars: only a bar still filling counts as work
    expect(intro).toContain('Number(now) < Number(b.getAttribute("aria-valuemax") ?? 100)');
    expect(intro).toContain(".some(running)");
    // the meters Home always shows must not read as an upload, or the introduction never appears there
    expect(intro).toContain('[aria-labelledby],[aria-label="Setup progress"]');
    expect(src("components/onboarding/SetupChecklist.tsx")).toContain('aria-label="Setup progress"');
    expect(src("components/billing/StorageMeter.tsx")).toContain('role="progressbar" aria-labelledby={id}');
    // both navigation cards are on the Settings page: one anchor each
    expect(src("components/shell/DockPanel.tsx")).toContain('id="phone-navigation"');
    expect(src("components/settings/NavStylePref.tsx")).toContain('id="navigation"');
    expect(intro).toContain('[role="dialog"]');
  });
  test("one customizer in all three places, with every setting", () => {
    expect(src("components/settings/SettingsView.tsx")).toContain("<DockPref />");
    expect(intro).toContain("<DockCustomizer />");
    for (const l of ["Navigation mode", "Quick action", "Animation", "Appearance"]) expect(panel).toContain(`label="${l}"`);
    // the slider's row may shrink: "Collapsed" stays inside the card on a 320px phone
    expect(panel).toContain('<label className="flex min-h-11 min-w-0 flex-1 items-center gap-3');
    // the preview fits a 320px phone and its pill stays centred on the icon
    expect(panel).toContain("`min(${PREVIEW_W}px, 100cqw - 16px)`");
    expect(src("app/globals.css")).toContain(".mtab.dock-prev .mtab-ind { place-content: center; }");
    expect(panel).toContain("Reset to default");
  });
  test("plain words: no em or en dashes in the new files", () => {
    for (const f of ["components/shell/DockPanel.tsx", "components/shell/DockIntro.tsx", "lib/client/dock-core.ts", "lib/client/dock-prefs.ts", "lib/client/dock-motion.ts"]) expect(src(f)).not.toMatch(/[\u2013\u2014]/);
  });
});
