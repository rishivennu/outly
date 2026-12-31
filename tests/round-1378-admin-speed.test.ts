/*
 * R1378: the admin console felt slow on every page, the Users tab had uneven controls and no way to fold its
 * panels, and Live Support spent the top of a phone screen on five large cards.
 *
 *  Speed
 *  1. A move between pages is one step. There is no route loading.tsx, so the page on screen stays until the next
 *     is ready; the tap itself answers (the nav entry lights, the page dims and a line runs once the wait is felt).
 *  2. The page entrance is one 140 ms fade: no GSAP, no measuring of the new page.
 *  3. The sidebar pill travels (framer layoutId) only where the sidebar is on screen; elsewhere it is a plain span.
 *  4. html and body no longer hang on :has(.admin-root); <html data-area="admin"> marks the console instead.
 *  5. The other pages' script files are fetched once the console is idle (/api/admin/warm, from the build manifest).
 *  6. The middleware reads the site switches over loopback on Render, the public address only as a fallback.
 *  7. An expired Search Console report answers from the kept copy and refreshes behind the response.
 *  Users tab
 *  8. Every panel folds (Fold), with one "Collapse all"; filter controls share one height and one grid.
 *  Live Support
 *  9. Under 640px the five counts are one block and "N of M specialists online" sits beside the heading.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { __resetFlags, loopbackBase, middleware } from "../middleware";
import { warmList } from "../lib/admin/warm";
import { goalOf, nudgeWorthy, NUDGE_AFTER, NUDGE_WHILE } from "../components/admin/nav-intent";
import { onlineLine } from "../components/admin/liveassist/online";
import { TOKEN_URL } from "../lib/seo/gsc";

const { db } = await import("../lib/db");
const { gscBlogReport } = await import("../lib/seo/gsc-cache");
const { readJson } = await import("../lib/seo/snapshot");

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");
const shell = read("components/admin/AdminShell.tsx");
const layout = read("app/admin/(panel)/layout.tsx");

describe("R1378 one step between pages", () => {
  test("no route loading file; the skeleton is the layout's own boundary, for a first load", () => {
    expect(existsSync("app/admin/(panel)/loading.tsx")).toBe(false);
    expect(layout).toContain("<Suspense fallback={<AdminLoading />}>{children}</Suspense>");
    const skel = read("components/admin/AdminLoading.tsx");
    expect(skel).toContain("export function AdminLoading");
    expect(skel).toContain("data-route-skeleton");
  });

  test("goalOf: only a plain move to another admin address counts", () => {
    const o = "https://console.example";
    expect(goalOf("/admin/users", "/admin", o)).toEqual({ path: "/admin/users", key: "/admin/users" });
    expect(goalOf("/admin/users?plan=free", "/admin/users", o)).toEqual({ path: "/admin/users", key: "/admin/users?plan=free" });
    expect(goalOf("?page=2", "/admin/users", o)).toEqual({ path: "/admin/users", key: "/admin/users?page=2" });
    expect(goalOf(`${o}/admin/tickets`, "/admin", o)).toEqual({ path: "/admin/tickets", key: "/admin/tickets" });
    // The address already on screen, a hash on it, another origin, outside the console, a new tab, a download.
    expect(goalOf("/admin/users", "/admin/users", o)).toBeNull();
    expect(goalOf("#main", "/admin/users", o)).toBeNull();
    expect(goalOf("https://other.example/admin/users", "/admin", o)).toBeNull();
    expect(goalOf("/home", "/admin", o)).toBeNull();
    expect(goalOf("/administrator", "/admin", o)).toBeNull();
    expect(goalOf("/admin/users", "/admin", o, { target: "_blank" })).toBeNull();
    expect(goalOf("/admin/users", "/admin", o, { target: "_self" })).not.toBeNull();
    expect(goalOf("/admin/export.csv", "/admin", o, { download: true })).toBeNull();
    expect(goalOf("", "/admin", o)).toBeNull();
    // The same address spelled another way is still the address on screen: the page would stay dimmed for 10 s.
    expect(goalOf("/admin/users?q=a%20b", "/admin/users?q=a+b", o)).toBeNull();
    expect(goalOf("/admin/users/", "/admin/users", o)).toBeNull();
    expect(goalOf("/admin/users?q=a%20b", "/admin", o)).toEqual({ path: "/admin/users", key: "/admin/users?q=a+b" });
    expect(goalOf("/admin/tickets/", "/admin", o)).toEqual({ path: "/admin/tickets", key: "/admin/tickets" });
  });

  test("both shells mark the tap and flag the page while it waits", () => {
    for (const s of [shell, read("components/admin/aurora/AuroraShell.tsx")]) {
      expect(s).toContain("useNavIntent(path)");
      expect(s).toContain("onClickCapture={onClickCapture}");
      expect(s).toContain('data-pending={pending ? "" : undefined}');
    }
    // The sidebar list and footer, the dock and the tab bar. The drawer's footer keeps `path`: the drawer closes on the tap.
    expect(shell.match(/path=\{navPath\}/g)?.length).toBeGreaterThanOrEqual(4);
    const hook = read("components/admin/nav-intent.ts");
    expect(hook).toContain("setTimeout(() => setGoal(null), 10_000)"); // a cancelled move never leaves the page dimmed
    expect(hook).toContain("e.metaKey || e.ctrlKey || e.shiftKey || e.altKey");
  });

  test("the wait is shown only once it is felt, and never moves for reduced motion", () => {
    expect(css).toContain(".admin-main[data-pending] > [data-route-stage] { opacity: .5; transition: opacity .2s ease-out .22s; }");
    expect(css).toMatch(/\.admin-main\[data-pending\]::before \{[^}]*height: 2px;[^}]*pointer-events: none;[^}]*animation: admin-wait [^;]* \.22s /);
    // Reduced motion: nothing slides or fades, and the fifth of a second of grace stays, so a quick move never flashes.
    expect(css).toContain("@keyframes admin-wait-still { from { opacity: 0; } to { opacity: .9; } }");
    expect(css).toContain(".admin-main[data-pending]::before { animation: admin-wait-still 0s linear .22s both; transform: none; }");
    expect(css).toContain(".admin-main > [data-route-stage] { transition: none; }");
    expect(css).toContain(".admin-main[data-pending] > [data-route-stage] { transition: opacity 0s linear .22s; }");
  });

  test("the admin entrance is one short fade, the studio keeps its own", () => {
    const stage = read("components/shared/RouteStage.tsx");
    expect(stage).toContain('const QUICK = new Set(["/admin"]);');
    expect(stage).toContain("if (quick) return quickEnter(ref.current);");
    expect(stage).toContain("quick ? undefined : onIdle(() => void loadGsap()");
    const fn = read("lib/motion/route.ts").split("export function quickEnter")[1].split("\n}\n")[0];
    expect(fn).toContain("reduced()");
    expect(fn).toContain("root.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 140");
    expect(fn).not.toMatch(/gsap|getBoundingClientRect|offset(Top|Height)/);
  });

  test("the sidebar pill travels only where the sidebar is on screen", () => {
    expect(shell).toContain('const WIDE = "(min-width: 1024px)";');
    expect(shell).toContain('layoutId={wide ? "admin-pill" : undefined}');
    expect(shell).not.toContain("admin-pill-m"); // the drawer closes on a tap: a glide there was never seen
    expect(shell).toContain("{on && layoutId && (");
    expect(shell).toContain('{on && !layoutId && <span className="admin-nav-on absolute inset-0 rounded-2xl bg-lime');
    expect(css).toContain(".admin-nav-on { animation: admin-nav-on .16s ease-out both; }");
  });
});

describe("R1378 a waiting move is woken", () => {
  test("nudgeWorthy: page data and the build's script files, nothing else", () => {
    expect(nudgeWorthy("https://x.test/admin/users?_rsc=abc", "fetch")).toBe(true);
    expect(nudgeWorthy("https://x.test/admin/users?plan=free&_rsc=abc", "fetch")).toBe(true);
    expect(nudgeWorthy("https://x.test/_next/static/chunks/123-abc.js", "script")).toBe(true);
    expect(nudgeWorthy("https://x.test/api/admin/warm", "fetch")).toBe(false);
    expect(nudgeWorthy("https://x.test/admin/users?q=_rsc", "fetch")).toBe(false);
    expect(nudgeWorthy("https://x.test/_next/static/chunks/123-abc.js", "link")).toBe(false); // the idle warm-up
    expect(nudgeWorthy("https://x.test/_next/static/css/a.css", "link")).toBe(false);
    expect(nudgeWorthy("https://cdn.test/widget.js", "script")).toBe(false);
    expect(nudgeWorthy("https://x.test/admin/users?_rsc=abc", "navigation")).toBe(false);
  });

  test("the beat is short, slows down and ends before the 10 s timeout", () => {
    expect(NUDGE_AFTER).toBeGreaterThanOrEqual(30);
    expect(NUDGE_AFTER).toBeLessThanOrEqual(100);
    expect(NUDGE_WHILE.every((ms, i) => ms >= 500 && (i === 0 || ms >= NUDGE_WHILE[i - 1]))).toBe(true);
    expect(NUDGE_WHILE.reduce((a, b) => a + b, 0)).toBeLessThan(10_000);
  });

  test("both shells mount it, and it wakes React with a state update of its own", () => {
    for (const s of [shell, read("components/admin/aurora/AuroraShell.tsx")]) expect(s).toContain("<MoveNudge on={pending} />");
    const hook = read("components/admin/nav-intent.ts");
    const fn = hook.split("export function MoveNudge")[1];
    expect(fn).toContain('po.observe({ type: "resource" });');
    expect(fn.match(/poke\(\(n\) => n \+ 1\)/g)?.length).toBe(2);
    expect(fn).toContain("po?.disconnect();");
    expect(fn).toContain("return null;"); // it draws nothing: only the commit matters
    // The panel keeps ONE boundary for every page (no route loading.tsx): that is what makes a move wait, and why it needs waking.
    expect(read("app/admin/(panel)/layout.tsx")).toContain("<Suspense fallback={<AdminLoading />}>{children}</Suspense>");
  });
});

describe("R1378 no :has() on html or body for the admin", () => {
  test("the sheet matches an attribute", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, ""); // the comments still tell the story
    expect(rules).not.toMatch(/(html|body):has\(\.admin-root\)/);
    expect(css.match(/html\[data-area="admin"\]/g)?.length).toBeGreaterThanOrEqual(10);
  });
  test("the attribute is there before the first paint and on a client move", () => {
    const boot = read("components/admin/AdminBoot.tsx");
    // A plain module, not the "use client" one: a server layout importing a value from a client file gets a reference.
    expect(read("lib/admin/area.ts")).toContain('document.documentElement.setAttribute("data-area","admin")');
    expect(read("lib/admin/area.ts")).not.toMatch(/^\s*["']use client["']/m); // its comment names the directive, the file does not carry it
    expect(layout).toContain('import { ADMIN_AREA_SCRIPT } from "@/lib/admin/area";');
    expect(boot).toContain('d.setAttribute("data-area", "admin");');
    expect(boot).toContain('return () => d.removeAttribute("data-area");');
    expect(layout).toContain("<script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: ADMIN_AREA_SCRIPT }} />");
    expect(layout).toContain("<AdminArea />");
  });
});

describe("R1378 page scripts fetched ahead", () => {
  const pages = {
    "/layout": ["static/chunks/main.js", "static/css/app.css"],
    "/admin/(panel)/layout": ["static/chunks/main.js", "static/chunks/shell.js"],
    "/admin/(panel)/template": ["static/chunks/stage.js"],
    "/admin/(panel)/page": ["static/chunks/main.js", "static/chunks/charts.js", "static/chunks/app/admin/(panel)/page-1.js"],
    "/admin/(panel)/users/page": ["static/chunks/shell.js", "static/chunks/table.js", "static/chunks/app/admin/(panel)/users/page-2.js"],
    "/admin/(panel)/users/[id]/page": ["static/chunks/table.js", "static/chunks/app/admin/(panel)/users/[id]/page-3.js", "static/css/user.css"],
    "/admin/(panel)/costs/page": ["static/chunks/charts.js", "static/chunks/stage.js", "static/chunks/app/admin/(panel)/costs/page-4.js"],
    "/admin/login/page": ["static/chunks/login.js"],
    "/(studio)/home/page": ["static/chunks/home.js"],
    "/admin/(panel)/users/route": ["static/chunks/never.js"],
  };
  test("only admin panel pages, nothing already loaded, no repeats, tab bar pages first, Next's own encoding", () => {
    expect(warmList(pages)).toEqual([
      "/_next/static/chunks/charts.js",
      "/_next/static/chunks/app/admin/(panel)/page-1.js",
      "/_next/static/chunks/table.js",
      "/_next/static/chunks/app/admin/(panel)/users/page-2.js",
      "/_next/static/chunks/app/admin/(panel)/costs/page-4.js",
      "/_next/static/chunks/app/admin/(panel)/users/%5Bid%5D/page-3.js",
    ]);
  });
  test("capped, and an empty manifest is an empty list", () => {
    expect(warmList(pages, 2)).toHaveLength(2);
    expect(warmList({})).toEqual([]);
  });
  test("the list is for signed-in admins, read once, and asked for only when idle", () => {
    const route = read("app/api/admin/warm/route.ts");
    expect(route).toContain('export const GET = adminRoute("overview"');
    expect(route).toContain("kept ??= readFile(");
    expect(route).toMatch(/\.catch\(\(\): string\[\] => \{\s*kept = null;\s*return \[\];\s*\}\)/); // a failed read is tried again
    const boot = read("components/admin/AdminBoot.tsx");
    expect(boot).toContain("c?.saveData");
    expect(boot).toContain("sessionStorage.getItem(WARM_KEY) === BUILD"); // R1632: per build
    expect(boot).toContain('l.rel = "prefetch";');
    expect(layout).toContain("<WarmChunks />");
  });
});

describe("R1378 middleware asks its own server first", () => {
  const realFetch = globalThis.fetch;
  const saved = { r: process.env.RENDER, p: process.env.PORT, a: process.env.APP_URL };
  const put = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  afterAll(() => {
    globalThis.fetch = realFetch;
    put("RENDER", saved.r);
    put("PORT", saved.p);
    put("APP_URL", saved.a);
    __resetFlags();
  });
  const flags = () => new Response(JSON.stringify({ maintenance: false, waitlist: false, hide: [] }), { headers: { "content-type": "application/json" } });
  const visit = async () => {
    __resetFlags();
    const waits: Promise<unknown>[] = [];
    await middleware(new NextRequest(new URL("/pricing", "http://localhost:3100")), { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as never);
    await Promise.all(waits);
  };

  test("loopbackBase: only on Render, only with a real port", () => {
    expect(loopbackBase({ RENDER: "true", PORT: "10000" })).toBe("http://127.0.0.1:10000");
    expect(loopbackBase({ PORT: "10000" })).toBe("");
    expect(loopbackBase({ RENDER: "true" })).toBe("");
    expect(loopbackBase({ RENDER: "true", PORT: "10000/x" })).toBe("");
    expect(loopbackBase({ RENDER: "true", PORT: "1" })).toBe("");
  });

  test("on Render one loopback read is enough", async () => {
    process.env.RENDER = "true";
    process.env.PORT = "10000";
    process.env.APP_URL = "https://app.example";
    const seen: string[] = [];
    globalThis.fetch = (async (u: URL | string) => (seen.push(String(u)), flags())) as unknown as typeof fetch;
    await visit();
    expect(seen).toEqual(["http://127.0.0.1:10000/api/maintenance"]);
  });

  test("a loopback failure or a bad answer falls through to the public address", async () => {
    process.env.RENDER = "true";
    process.env.PORT = "10000";
    process.env.APP_URL = "https://app.example";
    for (const fail of [() => Promise.reject(new Error("refused")), () => Promise.resolve(new Response("no", { status: 502 }))]) {
      const seen: string[] = [];
      globalThis.fetch = (async (u: URL | string) => (seen.push(String(u)), String(u).startsWith("http://127.0.0.1") ? fail() : flags())) as unknown as typeof fetch;
      await visit();
      expect(seen).toEqual(["http://127.0.0.1:10000/api/maintenance", "https://app.example/api/maintenance"]);
    }
  });

  test("anywhere else nothing changes: the public address only", async () => {
    delete process.env.RENDER;
    process.env.APP_URL = "https://app.example";
    const seen: string[] = [];
    globalThis.fetch = (async (u: URL | string) => (seen.push(String(u)), flags())) as unknown as typeof fetch;
    await visit();
    expect(seen).toEqual(["https://app.example/api/maintenance"]);
  });
});

describe("R1378 Search Console answers from the kept copy", () => {
  const saved = { j: process.env.GSC_SERVICE_ACCOUNT_JSON, s: process.env.GSC_SITE_URL };
  afterAll(async () => {
    process.env.GSC_SERVICE_ACCOUNT_JSON = saved.j ?? "";
    process.env.GSC_SITE_URL = saved.s ?? "";
    await db.setting.deleteMany({ where: { key: "seo:gsc:blog" } });
  });
  const until = async (ok: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await ok()) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };

  test("an expired report shows at once, one refresh runs behind it, a failed refresh keeps the numbers", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    process.env.GSC_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: "seo-reader@example-project.iam.gserviceaccount.com", private_key: pem });
    process.env.GSC_SITE_URL = "sc-domain:example.com";
    await db.setting.deleteMany({ where: { key: "seo:gsc:blog" } });
    const urls = ["https://www.example.com/blog/a"];
    let calls = 0;
    let clicks = 1;
    let gate: Promise<void> = Promise.resolve();
    const google = (async (url: string) => {
      if (url === TOKEN_URL) return Response.json({ access_token: "tok" });
      if (url.includes("urlInspection")) return Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } });
      // R1535: the sitemap list and the account's permission ride along with each refresh; only the query is counted.
      if (url.includes("/sitemaps") || !url.includes("/searchAnalytics/")) return Response.json({});
      calls++;
      await gate;
      return Response.json({ rows: [{ keys: [urls[0]], clicks, impressions: 5, ctr: 0.2, position: 3 }] });
    }) as unknown as typeof fetch;

    const old = new Date(Date.now() - 7 * 3_600_000);
    const first = await gscBlogReport(urls, { fetcher: google, now: old });
    expect(first.connected && first.report?.rows[0].clicks).toBe(1);
    expect(calls).toBe(1);

    // Seven hours on: the kept report answers before Search Console does, and two visits start one refresh.
    clicks = 9;
    let open: () => void = () => {};
    gate = new Promise<void>((r) => (open = r));
    const a = await gscBlogReport(urls, { fetcher: google, background: true });
    const b = await gscBlogReport(urls, { fetcher: google, background: true });
    for (const v of [a, b]) {
      expect(v.connected && v.report?.rows[0].clicks).toBe(1);
      expect(v.connected && v.fetchedAt).toBe(old.toISOString());
    }
    expect(await until(async () => calls === 2)).toBe(true);
    open();
    expect(await until(async () => (await readJson<{ report?: { rows: { clicks: number }[] } }>("seo:gsc:blog"))?.report?.rows[0].clicks === 9)).toBe(true);
    expect(calls).toBe(2);
    const fresh = await gscBlogReport(urls, { fetcher: google, background: true });
    expect(fresh.connected && fresh.report?.rows[0].clicks).toBe(9);
    expect(calls).toBe(2);

    // Without `background` (the Refresh button, the cron) an expired report still waits for the real answer.
    await db.setting.update({ where: { key: "seo:gsc:blog" }, data: { value: JSON.stringify({ fetchedAt: old.toISOString(), urls, report: fresh.connected ? fresh.report : undefined }) } });
    gate = Promise.resolve();
    clicks = 12;
    const waited = await gscBlogReport(urls, { fetcher: google });
    expect(waited.connected && waited.report?.rows[0].clicks).toBe(12);

    // A refresh that fails behind the page is recorded next to the last good numbers.
    await db.setting.update({ where: { key: "seo:gsc:blog" }, data: { value: JSON.stringify({ fetchedAt: old.toISOString(), urls, report: waited.connected ? waited.report : undefined }) } });
    const deny = (async (url: string) => (url === TOKEN_URL ? Response.json({ access_token: "tok" }) : new Response("no", { status: 500 }))) as unknown as typeof fetch;
    const shown = await gscBlogReport(urls, { fetcher: deny, background: true });
    expect(shown.connected && shown.report?.rows[0].clicks).toBe(12);
    expect(shown.connected && shown.error).toBeUndefined();
    expect(await until(async () => !!(await readJson<{ error?: string }>("seo:gsc:blog"))?.error)).toBe(true);
    const after = await readJson<{ error?: string; report?: { rows: { clicks: number }[] } }>("seo:gsc:blog");
    expect(after?.error).toBe("Search Console answered 500. Try again later.");
    expect(after?.report?.rows[0].clicks).toBe(12);
  });

  test("the pages allow the kept copy, the Refresh routes still force", () => {
    expect(read("lib/seo/blog-seo.ts")).toContain("{ force, background: !force }");
    expect(read("app/admin/(panel)/seo/page.tsx")).toContain("gscReport(false, true)");
  });
});

describe("R1378 Users tab: every panel folds, controls line up", () => {
  const fold = read("components/admin/users/Fold.tsx");
  const overview = read("components/admin/users/CustomerOverview.tsx");
  const storage = read("components/admin/users/StoragePanel.tsx");
  const page = read("app/admin/(panel)/users/page.tsx");
  const search = read("components/admin/SearchBox.tsx");

  test("Fold: a named section, a real button that says whether it is open, a 44px target", () => {
    expect(fold).toContain('<section aria-labelledby={id} data-fold={open ? "open" : "closed"} className={className}>');
    expect(fold).toContain("aria-expanded={open}");
    expect(fold).toContain("aria-controls={`${id}-body`}");
    expect(fold).toContain("<div id={`${id}-body`} hidden={!open}");
    expect(fold).toContain('className="flex min-h-11 w-full items-center gap-3 rounded-2xl text-left focus-visible:outline');
    expect(fold).toContain('aria-hidden="true" aria-expanded={open} onClick={toggle} className="cx-round grid h-11 w-11 shrink-0 place-items-center rounded-full focus-visible:outline');
    expect(fold).toContain("motion-reduce:transition-none");
  });
  test("Fold: the choice is kept per browser; long panels start folded under 1024px, before the script runs", () => {
    expect(fold).toContain('const KEY = "outlly:admin:folds";');
    expect(fold).toContain('const PHONE = "(max-width: 1023.98px)";');
    expect(fold).toContain("const open = stored === null ? !(phoneClosed && phone) : stored === 1;");
    expect(fold).toContain('stored === null && phoneClosed && "max-lg:hidden"');
    expect(fold).toContain('{any ? "Collapse all" : "Expand all"}');
  });
  test("every panel on the page is a Fold, with one switch for all of them", () => {
    expect(overview).not.toContain("PanelHead");
    expect(overview).toContain("<Fold id={id} as={as} phoneClosed={phoneClosed} actions={actions}");
    for (const id of ["cx-summary", "cx-milestones", "cx-plans", "cx-profile", "cx-details"]) expect(overview).toContain(`id="${id}"`);
    expect(storage).toContain('id="cx-storage"');
    expect(page).toContain('<Panel id="cx-list"');
    expect(page).toContain("actions={<><FoldAll /><RefreshButton");
  });
  test("Storage asks the server only once it has been opened", () => {
    expect(storage).toContain("onOpenChange={(o) => { if (o) setSeen(true); }}");
    // The render that matches the server's HTML counts every panel as open: it must not reach the caller.
    expect(fold).toContain("const settled = useSyncExternalStore(never, () => true, () => false);");
    expect(fold).toContain("if (settled) onOpenChange?.(open);");
    expect(fold).toContain("}, [id, open, settled]);");
  });
  test("filters: chips share the row evenly on a phone, More filters is the shared outline button", () => {
    expect(search).toContain('className="w-full scrollbar-none sm:w-auto lg:overflow-visible"');
    expect(search).toMatch(/inline-flex h-11 min-w-fit flex-1 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3\.5 text-\[13px\] sm:flex-none/);
    expect(search).toContain('wide && "col-span-2"');
    expect(page).toContain("<MoreFilters wide=");
    expect(page).toContain('className="cx-grid mb-5 grid items-start gap-5');
  });
});

describe("R1378 Live Support on a phone", () => {
  const la = read("components/admin/liveassist/LiveAssistConsole.tsx");
  test("five counts in one block: no card borders or gaps under 640px, number over a small label", () => {
    // R1380: from sm up the strip stays one surface too (five in a row, hairlines from globals.css), no card borders.
    expect(la).toContain('className="la-stats grid grid-cols-2 items-stretch rounded-2xl bg-secondary/60 p-1 max-sm:bg-secondary/70 sm:grid-cols-5"');
    expect(la).toContain("flex min-h-12 flex-col-reverse items-start justify-center gap-1 rounded-xl px-3 py-1.5");
    expect(la).not.toContain("sm:rounded-2xl sm:border");
    // R1380 adds an sm-up .la-stats block earlier in globals.css, so the phone block is the one after .la-scroll:hover.
    const at = css.indexOf(".la-stats > *", css.indexOf(".la-scroll:hover"));
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, at + 1200);
    expect(block).toContain(".la-stats > :last-child:nth-child(odd)");
    expect(block).toContain("grid-column: 1 / -1");
    expect(css.slice(0, at).lastIndexOf("@media (max-width: 639.98px)")).toBeGreaterThan(css.indexOf(".la-scroll:hover"));
  });
  test("who is online sits beside the heading on a phone, the full-width bar is gone there", () => {
    expect(read("app/admin/(panel)/live-assist/page.tsx")).toContain('aside={<OnlineStatus className="sm:hidden" />}');
    expect(la).toMatch(/"hidden min-h-11 min-w-0 items-center[^"]*sm:inline-flex"/);
    expect(la).toContain("publishOnline(total < 0 ? null : { online, total });");
    expect(read("components/admin/ui.tsx")).toContain('{aside ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">{h1}{aside}</div> : h1}');
    const online = read("components/admin/liveassist/online.tsx");
    expect(online).toContain('aria-live="polite"');
    expect(online).toContain('v && v.online > 0 ? "bg-success" : "bg-muted-foreground/50"'); // the words carry it, the dot repeats it
  });
  test("the line reads naturally for one or many, and before the first answer", () => {
    expect(onlineLine({ online: 1, total: 1 })).toBe("1 of 1 specialist online");
    expect(onlineLine({ online: 0, total: 3 })).toBe("0 of 3 specialists online");
    expect(onlineLine(null)).toBe("Checking who is online");
  });
});

describe("R1378 one height per row", () => {
  // The shared field is 48px, a button 44px, a small button 36px (44px on touch). A row that mixed them looked uneven.
  test("the search field takes the height of the row it sits on", () => {
    const input = read("components/admin/SearchInput.tsx");
    expect(input).toContain('fit?: "field" | "chip"');
    expect(input).toContain('fit === "chip" ? "sm:h-9" : fit === "field" ? "" : "sm:h-10"');
    expect(input).toContain("touch:h-11"); // 44px on touch whatever the row
    expect(read("components/admin/SearchBox.tsx")).toContain("busy={pending} fit={fit} />");
    for (const [file, line] of [
      ["components/admin/partners/PartnersPanel.tsx", '<SearchBox placeholder="Name, email, handle or OP- reference" fit="field" />'],
      ["components/admin/notifications/QueueFilters.tsx", '<SearchBox placeholder="Search event, title or creator id" fit="field" />'],
      ["app/admin/(panel)/ai-usage/page.tsx", '<SearchBox placeholder="Search name or email" fit="field" />'],
      ["app/admin/(panel)/app-analytics/page.tsx", '<SearchBox placeholder="Search name, email or id" fit="field" />'],
      ["components/admin/workshops/WorkshopsPanel.tsx", '<SearchBox placeholder="Search by title" fit="chip" />'],
      ["components/admin/FaqEditor.tsx", 'placeholder="Search questions" fit="chip" />'],
    ]) expect(read(file)).toContain(line);
  });
  test("a filter bar that mixes labelled and unlabelled controls lines them up along the bottom", () => {
    const bar = read("components/admin/FilterBar.tsx");
    expect(bar).toContain('align === "end" ? "items-end" : "items-center"');
    expect(read("components/admin/notifications/QueueFilters.tsx")).toContain('className="mt-4 items-end" align="end">');
    expect(read("app/admin/(panel)/app-analytics/page.tsx")).toContain("sm:flex-row sm:flex-wrap sm:items-end sm:justify-between");
  });
  test("a link beside a small button in a page head is the small button's height, 44px on touch", () => {
    const link = 'className="inline-flex h-9 items-center rounded-full border border-border/60 px-3.5 text-[13px] font-medium hover:bg-secondary touch:h-11"';
    expect(read("app/admin/(panel)/intelligence/page.tsx")).toContain(link);
    expect(read("app/admin/(panel)/intelligence/management/page.tsx")).toContain(link);
    const costs = read("app/admin/(panel)/costs/page.tsx");
    expect(costs.split("hover:bg-secondary touch:h-11").length - 1).toBe(4);
    expect(costs).not.toContain('hover:bg-secondary" href=');
  });
  test("a button or select beside a 48px field is 48px", () => {
    expect(read("components/admin/PricingLab.tsx")).toContain('className="h-12 rounded-full touch:h-12" aria-label={`Remove variant ${v.id}`}');
    expect(read("components/admin/PlanGrantsPanel.tsx")).toContain('<Button type="submit" variant="primary" className="h-12"');
    expect(read("components/admin/blog/BlogSettingsForm.tsx")).toContain('<Button type="button" variant="ghost" className="h-12" onClick={onRemove}>');
    expect(read("components/admin/NotificationsPanel.tsx")).toContain('<Button variant="outline" className="h-12" disabled={busy === "digest-on"}');
    const beta = read("components/admin/BetaPanel.tsx");
    expect(beta).toContain('id="beta-plan"');
    expect(beta).not.toContain('className="h-11 w-full rounded-2xl');
    expect(beta).toContain('<Button type="button" variant="subtle" className="h-12" disabled={!!busy || !on}');
    const ref = read("components/admin/ReferralsPanel.tsx");
    expect(ref).not.toMatch(/<select[^>]*className="h-11 /);
    expect(ref).toContain('className={cn("h-12", flagged && "bg-warning/15 font-semibold")}');
    expect(ref).toContain('<Button type="submit" variant="subtle" className="h-12" disabled={busy === "load"}>');
    expect(read("components/admin/blog/GenerateDesk.tsx")).toContain('disabled={busy || running || !state.ready} className="h-12">');
    const storage = read("components/admin/users/StoragePanel.tsx");
    expect(storage).toContain('className="h-12 w-12 shrink-0" aria-label="Look up storage"');
  });
});
