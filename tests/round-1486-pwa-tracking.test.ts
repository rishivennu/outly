/**
 * R1486: the installed web app in App Analytics. Every tracking call names its shell and, running installed, its
 * install id, so the install's last visit stays current; the header beats the shared cookie; an install report is
 * marked sent only once the server answered; an installed web app not opened in 30 days counts as idle, not installed;
 * the web app has no versions to list. Throwaway database (tests/preload.ts), next/headers on a test jar.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PWA_IDLE_DAYS, clientInfo, installState, parseRange, runningInstalled, shellOf } from "../lib/analytics/activity-core";

type Jar = Map<string, { value: string; opts: Record<string, unknown> }>;
const jar: Jar = ((globalThis as { __testCookieJar?: Jar }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
let hdrs = new Headers();
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => hdrs }));

let db: typeof import("../lib/db").db;
let act: typeof import("../lib/analytics/activity");
let adm: typeof import("../lib/admin/app-analytics");
const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const tag = `r1486${Date.now().toString(36)}`;
const users: string[] = [];
const installs: string[] = [];
const DAY = 86_400_000;
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const PWA = { platform: "pwa" as const, device: "phone" as const, os: "iOS", browser: "Safari", version: null };

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  act = await import("../lib/analytics/activity");
  adm = await import("../lib/admin/app-analytics");
});
afterAll(async () => {
  jar.clear();
  hdrs = new Headers();
  await db.activityEvent.deleteMany({ where: { userId: { in: users } } });
  await db.usageSession.deleteMany({ where: { userId: { in: users } } });
  await db.appInstall.deleteMany({ where: { id: { in: installs } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
});
const mkUser = async () => {
  const u = await db.user.create({ data: { name: `R1486 ${users.length}`, email: `${tag}-u${users.length}@test.dev`, passwordHash: "x" } });
  users.push(u.id);
  return u;
};
const mkInstall = (suffix: string) => {
  const id = `${tag}-${suffix}`;
  installs.push(id);
  return id;
};

describe("R1486 shell and install state (pure)", () => {
  test("the header says pwa or web and beats the cookie; anything else falls back to the cookie", () => {
    expect(shellOf("pwa", null)).toBe("pwa");
    expect(shellOf("web", "pwa")).toBe("web");
    expect(shellOf(null, "pwa")).toBe("pwa");
    expect(shellOf("bogus", "pwa")).toBe("pwa");
    expect(shellOf(undefined, undefined)).toBeNull();
    expect(clientInfo({ ua: PHONE, native: null, shell: shellOf("web", "pwa") }).platform).toBe("web");
    expect(runningInstalled()).toBe(false);
  });
  test("an installed web app idles after 30 days without a visit; the Android app stays installed until its token dies", () => {
    const now = new Date("2026-12-14T08:00:00Z");
    const ago = (d: number) => new Date(now.getTime() - d * DAY);
    expect(PWA_IDLE_DAYS).toBe(30);
    expect(installState({ platform: "pwa", status: "active", lastSeenAt: ago(29) }, now)).toBe("active");
    expect(installState({ platform: "pwa", status: "active", lastSeenAt: ago(31) }, now)).toBe("idle");
    expect(installState({ platform: "pwa", status: "uninstalled", lastSeenAt: ago(1) }, now)).toBe("uninstalled");
    expect(installState({ platform: "android", status: "active", lastSeenAt: ago(90) }, now)).toBe("active");
    expect(installState({ platform: "android", status: "uninstalled", lastSeenAt: ago(1) }, now)).toBe("uninstalled");
    expect(installState({ platform: "pwa", status: "active", lastSeenAt: ago(31).toISOString() }, now)).toBe("idle");
  });
});

describe("R1486 placement reads the shell header", () => {
  test("header pwa with an install id: the request is the installed app and carries its install", async () => {
    jar.clear();
    const id = mkInstall("place-aaaaaaaa");
    hdrs = new Headers({ "user-agent": PHONE, "x-outlly-shell": "pwa", "x-outlly-install": id });
    const p = await act.requestPlacement();
    expect(p?.client.platform).toBe("pwa");
    expect(p?.installId).toBe(id);
  });
  test("a stale pwa cookie in a browser tab no longer wins over the tab's own header", async () => {
    jar.clear();
    jar.set("outly_shell", { value: "pwa", opts: {} });
    hdrs = new Headers({ "user-agent": PHONE, "x-outlly-shell": "web" });
    expect((await act.requestPlacement())?.client.platform).toBe("web");
    hdrs = new Headers({ "user-agent": PHONE });
    expect((await act.requestPlacement())?.client.platform).toBe("pwa");
    jar.clear();
  });
});

describe("R1486 an installed web app's visits keep its install current", () => {
  test("events and heartbeats with the install id refresh last seen; the first report still creates the row once", async () => {
    const u = await mkUser();
    const id = mkInstall("seen-bbbbbbbb");
    const first = new Date(Date.now() - 20 * DAY);
    expect(await act.registerInstall({ id, userId: u.id, platform: "pwa", source: "standalone", client: PWA }, first)).toBe(true);
    expect((await db.appInstall.findUnique({ where: { id } }))?.lastSeenAt.getTime()).toBe(first.getTime());
    const t1 = new Date(Date.now() - 2 * DAY);
    expect(await act.recordEvents(u.id, [{ name: "page_view", meta: { section: "home" } }], { client: PWA, key: `${tag}-s1`, installId: id }, t1)).toBe(1);
    expect((await db.appInstall.findUnique({ where: { id } }))?.lastSeenAt.getTime()).toBe(t1.getTime());
    expect((await db.activityEvent.findFirst({ where: { userId: u.id, name: "page_view" } }))?.installId).toBe(id);
    const t2 = new Date();
    await act.heartbeat(u.id, { client: PWA, key: `${tag}-s1`, installId: id }, t2);
    expect((await db.appInstall.findUnique({ where: { id } }))?.lastSeenAt.getTime()).toBe(t2.getTime());
    // The v2 re-report of an install that already has its row only refreshes it: no second pwa_installed event.
    expect(await act.registerInstall({ id, userId: u.id, platform: "pwa", source: "standalone", client: PWA })).toBe(false);
    expect(await db.activityEvent.count({ where: { userId: u.id, name: "pwa_installed" } })).toBe(1);
    // ...and /api/track still reports it stored, so the client stops re-sending.
    expect(await act.installKnown(id)).toBe(true);
    expect(await act.installKnown(`${tag}-nope-cccccccc`)).toBe(false);
  });
});

describe("R1486 admin installs", () => {
  test("installed now leaves out an installed web app not opened in 30 days; it shows as idle", async () => {
    const u = await mkUser();
    const now = new Date();
    const fresh = mkInstall("fresh-cccccccc");
    const stale = mkInstall("stale-dddddddd");
    await db.appInstall.create({ data: { id: fresh, userId: u.id, platform: "pwa", source: "standalone", firstSeenAt: new Date(now.getTime() - 50 * DAY), lastSeenAt: new Date(now.getTime() - DAY) } });
    await db.appInstall.create({ data: { id: stale, userId: u.id, platform: "pwa", source: "standalone", firstSeenAt: new Date(now.getTime() - 50 * DAY), lastSeenAt: new Date(now.getTime() - 40 * DAY) } });
    const all = await db.appInstall.findMany({ where: { platform: "pwa" }, select: { platform: true, status: true, lastSeenAt: true } });
    const q = adm.parseQuery({}, parseRange({ from: "2025-02-01", to: "2025-02-07" }, now));
    const row = (await adm.overview(q, now)).installs.find((r) => r.platform === "pwa")!;
    expect(row.active).toBe(all.filter((r) => installState(r, now) === "active").length);
    expect(row.idle).toBe(all.filter((r) => installState(r, now) === "idle").length);
    expect(row.idle).toBeGreaterThanOrEqual(1);
    expect(row.active + row.idle + row.uninstalled).toBe(all.length);
  });
  test("the installed web app has no versions to list; Android keeps its own", async () => {
    const id = mkInstall("andr-eeeeeeee");
    await db.appInstall.create({ data: { id, platform: "android", version: "3.17.0", source: "app_signin" } });
    const q = adm.parseQuery({}, parseRange({ from: "2025-03-01", to: "2025-03-07" }, new Date()));
    const p = await adm.platforms(q);
    expect(p.installs.find((r) => r.platform === "pwa")?.versions).toEqual([]);
    expect(p.installs.find((r) => r.platform === "android")?.versions.some((v) => v.version === "3.17.0")).toBe(true);
  });
});

describe("R1486 wiring", () => {
  const tracker = read("components/shared/ActivityTracker.tsx");
  test("the tracker names its shell on every call and sends the install id only while running installed", () => {
    expect(tracker).toContain("headers: trackHeaders()");
    const fn = tracker.slice(tracker.indexOf("function trackHeaders"), tracker.indexOf("function send"));
    expect(fn.indexOf("INSTALL_HEADER")).toBeGreaterThan(fn.indexOf("if (runningInstalled())"));
    expect(fn.indexOf("INSTALL_HEADER")).toBeLessThan(fn.indexOf("} else {"));
    expect(fn).toContain('h[SHELL_HEADER] = "web"');
  });
  test("an install is marked sent only after the server answered, under a new key so lost reports retry", () => {
    const fn = tracker.slice(tracker.indexOf("async function reportInstall"));
    expect(tracker).toContain('"outly_install_sent_v2"');
    expect(fn.indexOf("localStorage.setItem(INSTALL_SENT_KEY")).toBeGreaterThan(fn.indexOf("await send("));
    expect(fn).toContain("body?.stored === true");
    const route = read("app/api/track/route.ts");
    expect(route).toContain("stored = installed || (await installKnown(id))");
    expect(route).toContain("json({ ok: true, written, installed, stored }");
  });
  test("the cookie follows the shell each time the window comes to the front", () => {
    expect(tracker).toContain("Max-Age=0");
    for (const ev of ['"focus", front', '"online", front', '"visibilitychange", onVisibility']) expect(tracker).toContain(ev);
  });
  test("api() names the shell on same-origin calls only; the admin card has Idle and no web app versions", () => {
    const api = read("lib/client/api.ts");
    expect(api).toContain("...shellHeader(url)");
    expect(api).toContain('url.startsWith("/") && !url.startsWith("//")');
    expect(read("lib/analytics/shell.ts")).not.toMatch(/^import /m);
    const page = read("app/admin/(panel)/app-analytics/page.tsx");
    expect(page).toContain('`New in range`, "Idle", "Uninstalled"]');
    expect(page).not.toContain('"Change", "Idle"');
    expect(page).toContain('label="Installs by platform" minWidth={500}');
    expect(page).toContain("PWA_IDLE_DAYS");
    expect(read("lib/analytics/activity.ts")).toContain("shellOf(h.get(SHELL_HEADER), c.get(SHELL_COOKIE)?.value)");
  });
});
