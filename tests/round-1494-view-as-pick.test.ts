/**
 * R1494: an admin viewing as their own creator account saw one Instagram account's numbers on Home under
 * "All platforms". The account pick (ol_acct) is a cookie in the admin's browser; the switcher already ignored it
 * while viewing, the numbers did not. And Analytics Home never said a pick was on at all.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const jar: Record<string, string> = {};
let viewingHeader = false;
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar[k] ? { name: k, value: jar[k] } : undefined), getAll: () => [], has: (k: string) => !!jar[k], set: () => {}, delete: () => {} }),
  headers: () => new Headers(viewingHeader ? { "x-view-as": "1" } : {}),
}));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

describe("R1494 the pick while an admin views as the creator", () => {
  let db: typeof import("../lib/db").db;
  let profiles: typeof import("../lib/profiles");
  let guard: typeof import("../lib/view-as-guard");
  let encrypt: (s: string) => string;
  const stamp = Date.now().toString(36);
  let owner: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    profiles = await import("../lib/profiles");
    guard = await import("../lib/view-as-guard");
    ({ encrypt } = await import("../lib/crypto"));
    owner = (await db.user.create({ data: { name: "Pick", email: `pick-${stamp}@test.dev`, passwordHash: "x", timezone: "UTC" } })).id;
    for (const [k, platform] of [["ig", "instagram"], ["yt", "youtube"], ["fb", "facebook"]] as const)
      ids[k] = (await db.socialAccount.create({ data: { userId: owner, platform, platformUserId: `${k}-${stamp}`, username: `${k}user`, accessToken: encrypt("tok"), status: "connected" } })).id;
  });
  afterAll(() => {
    viewingHeader = false;
    delete jar.ol_acct;
  });
  const me = () => ({ id: owner, scope: null });

  test("as the creator, the pick narrows Home and Analytics to that one account", async () => {
    viewingHeader = false;
    jar.ol_acct = ids.ig;
    expect((await profiles.activeProfile(me()))?.id).toBe(ids.ig);
    expect(await profiles.analyticsScope(me())).toEqual([ids.ig]);
    expect((await profiles.postFilter(me())).accountIds).toEqual([ids.ig]);
  });

  test("viewing as the creator, the same cookie is ignored: every account, every platform", async () => {
    jar.ol_acct = ids.ig;
    guard.markViewing(Math.floor(Date.now() / 1000) + 600);
    viewingHeader = true;
    expect(await guard.viewingNow()).toBe(true);
    expect(await profiles.activeProfile(me())).toBeNull();
    expect(await profiles.analyticsScope(me())).toBeNull();
    expect((await profiles.postFilter(me())).active).toBeNull();
    // A drill the admin clicks on Analytics still narrows: it is asked for on this page, not left over in the browser.
    expect(await profiles.analyticsScope(me(), ids.yt)).toEqual([ids.yt]);
    viewingHeader = false;
  });

  test("the check comes before the cookie is read, and uses the View as write guard's own signal", () => {
    const s = read("lib/profiles.ts");
    const fn = s.slice(s.indexOf("export async function activeProfile"), s.indexOf("export async function postFilter"));
    expect(fn).toContain("if (await viewingNow()) return null;");
    expect(fn.indexOf("viewingNow()")).toBeLessThan(fn.indexOf("ACCT_COOKIE"));
    expect(s).toContain('import { viewingNow } from "./view-as-guard";');
    // The layout made the same choice for the switcher first (R1459).
    expect(read("app/(studio)/layout.tsx")).toContain("view: viewing ? null : (jar.get(ACCT_COOKIE)?.value ?? null)");
  });
});

describe("R1494 Analytics Home says when one account is picked", () => {
  const home = read("components/dashboard/PulseHome.tsx");
  const page = read("app/(studio)/home/page.tsx");
  test("the page passes the pick and starts the dashboard over when it changes", () => {
    expect(page).toContain("focus={scope.active ? { platform: scope.active.platform, username: scope.active.username } : null}");
    expect(page).toContain('key={p.focus ? `${p.focus.platform}:${p.focus.username}` : "all"}'); // R1606: props one per line
  });
  test("it names the account instead of claiming all platforms, and drops the repeat tab and the one-card split", () => {
    // R1606: the tabs and split cards gave way to the shared QuickBar, which a picked account hides.
    expect(home).toContain('const allLabel = focus ? fmtHandle(focus.username) : "All platforms";');
    expect(home).toContain('const scopeLabel = key === "all" ? allLabel : pname(key);');
    // R1621: the same rule under one name (hasBar), which also hides the bar for a single account.
    expect(home).toContain("const hasBar = !focus && selectable(accounts).length >= 2;");
    expect(home).toMatch(/\{hasBar && \(\s*<div className="min-w-0 flex-1">\s*<QuickBar accounts=\{accounts\}/);
    expect(home).toContain('Showing only <span className="font-medium text-foreground">{fmtHandle(focus.username)}</span>');
  });
  test("Show all accounts clears the pick the way the switcher does, then refreshes in place", () => {
    expect(home).toContain('await api("/api/profiles/active", { method: "POST", json: { id: null } });');
    expect(home).toContain("startSwitch(() => router.refresh());");
    expect(home).toMatch(/<button type="button" onClick=\{\(\) => void showAll\(\)\} disabled=\{switching\} className="[^"]*touch:min-h-11[^"]*focus-visible:outline/);
    expect(read("app/api/profiles/active/route.ts")).toContain('res.cookies.set(ACCT_COOKIE, "", { path: "/", maxAge: 0 });');
  });
});
