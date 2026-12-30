/**
 * Day-one account history on Analytics: recent posts on connected Instagram and YouTube accounts, read from the
 * live dashboard (faked here, nothing reaches a platform), matched to Outlly only by account + platform id.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LivePost, PlatformDashboard } from "../lib/live/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildAccountHistory, DASHBOARD_POST_LIMIT, HISTORY_MAX_ACCOUNTS, HISTORY_TOP, historyDays, historyFailure, historyUrl, rankHistory, safePostUrl, safeThumb, shownAnswer, type HistoryAccount, type HistoryAnswer } from "../lib/analytics/history-core";

/** The Home profile pick (ol_acct), set per test. */
const jar: Record<string, string> = {};
mock.module("next/headers", () => ({ cookies: () => ({ get: (k: string) => (jar[k] ? { name: k, value: jar[k] } : undefined), getAll: () => [], has: (k: string) => !!jar[k], set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const ROOT = join(import.meta.dir, "..");
const NOW = Date.parse("2026-12-12T12:00:00Z");
const DAY = 86_400_000;
const post = (id: string, daysAgo: number, over: Partial<LivePost> = {}): LivePost => ({
  id,
  title: `Post ${id}`,
  thumb: `https://cdn.example.test/${id}.jpg`,
  url: `https://www.instagram.com/p/${id}/`,
  publishedAt: new Date(NOW - daysAgo * DAY).toISOString(),
  format: "reel",
  views: 100,
  likes: 10,
  comments: 1,
  captionLength: 0,
  hashtags: 0,
  ...over,
});
const dash = (platform: "instagram" | "youtube", posts: LivePost[], over: Partial<PlatformDashboard> = {}): PlatformDashboard => ({
  platform, status: "ok", fetchedAt: new Date(NOW).toISOString(), rangeDays: 28, headline: [], series: [], posts, notes: [], suggestions: [], ...over,
});
const IG = { id: "a1", platform: "instagram" as const, username: "maker" };

describe("history core", () => {
  test("the window is the dashboards' own: 28 days when the plan keeps it, else 7; never past the plan or over 30", () => {
    expect(historyDays(730)).toBe(28);
    expect(historyDays(90)).toBe(28);
    expect(historyDays(30)).toBe(28);
    expect(historyDays(28)).toBe(28);
    expect(historyDays(27)).toBe(7);
    expect(historyDays(7)).toBe(7);
    for (const m of [7, 14, 28, 30, 90, 365]) expect(historyDays(m)).toBeLessThanOrEqual(Math.min(30, m));
  });

  test("only the answer for the URL and scope on screen is drawn (drill A landing after B, another scope)", () => {
    const ans = (scope: string): HistoryAnswer => ({ scope, days: 28, maxDays: 90, accounts: [], skipped: 0, fetchedAt: "" });
    const a = historyUrl("S1", "acctA"), b = historyUrl("S1", "acctB"), all = historyUrl("S1", null);
    expect(new Set([a, b, all, historyUrl("S2", null)]).size).toBe(4);
    expect(all).toBe("/api/analytics/history?scope=S1");
    expect(historyUrl("S 1", "a&b=c")).toBe("/api/analytics/history?scope=S%201&account=a%26b%3Dc");
    expect(shownAnswer(b, "S1", { url: a, data: ans("S1") })).toBeNull();
    expect(shownAnswer(all, "S1", { url: all, data: ans("S2") })).toBeNull();
    expect(shownAnswer(all, "S1", null)).toBeNull();
    expect(shownAnswer(b, "S1", { url: b, data: ans("S1") })?.scope).toBe("S1");
  });

  test("a failure is named by what happened", () => {
    expect([409, 404, 401, 500, 429, undefined].map(historyFailure)).toEqual(["changed", "gone", "signed_out", "error", "error", "error"]);
  });

  test("only posts inside the window count; Outlly's own posts are counted once, by the direct numbers, never here", () => {
    const h = buildAccountHistory({ account: IG, dash: dash("instagram", [post("new", 1, { views: 70 }), post("mid", 20, { views: 900 }), post("old", 45)]), published: new Set(["mid", "old"]), days: 30, now: NOW });
    expect(h.status).toBe("ok");
    expect([h.sampled, h.posts, h.fromOutlly]).toEqual([3, 2, 1]);
    expect(h.top.map((p) => [p.id, p.provenance])).toEqual([["new", "unmatched"]]);
    expect(h.totals.views).toEqual({ value: 70, reported: 1 });
    expect(h.partial).toBe(false);
  });

  test("a provider id repeated in the list is one post before totals, ranking and the Outlly match", () => {
    const h = buildAccountHistory({
      account: IG,
      dash: dash("instagram", [post("a", 1, { views: 10 }), post("a", 1, { views: 999 }), post("b", 2, { views: 5 }), post("m", 3), post("m", 3), post("", 1, { views: 1 })]),
      published: new Set(["m"]),
      days: 30,
      now: NOW,
    });
    expect([h.sampled, h.posts, h.fromOutlly]).toEqual([3, 3, 1]);
    expect(h.top.map((p) => [p.id, p.views])).toEqual([["a", 10], ["b", 5]]);
    expect(h.totals.views).toEqual({ value: 15, reported: 2 });
  });

  test("the live readers keep a missing count as null (YouTube statistics, Instagram insights and media counts)", () => {
    const yt = readFileSync(join(ROOT, "lib/live/youtube.ts"), "utf8");
    for (const k of ["viewCount", "likeCount", "commentCount"]) expect(yt).toContain(`v.statistics.${k} !== undefined ? Number(v.statistics.${k}) : null`);
    const ig = readFileSync(join(ROOT, "lib/live/instagram.ts"), "utf8");
    expect(ig).toContain('views: v("views"),');
    expect(ig).toContain('likes: v("likes") ?? m.like_count ?? null,');
    expect(ig).toContain('comments: v("comments") ?? m.comments_count ?? null,');
    expect(ig).toContain("?.values[0]?.value ?? null");
  });

  test("missing numbers stay missing: no zeroes, sums say how many posts reported", () => {
    const h = buildAccountHistory({ account: IG, dash: dash("instagram", [post("a", 1, { views: null }), post("b", 2, { views: 50, likes: null }), post("c", 3, { views: Number.NaN })]), published: new Set(), days: 30, now: NOW });
    expect(h.totals.views).toEqual({ value: 50, reported: 1 });
    expect(h.totals.likes).toEqual({ value: 20, reported: 2 });
    expect(h.top.find((p) => p.id === "a")!.views).toBeNull();
    expect(h.top.find((p) => p.id === "c")!.views).toBeNull();
    const none = buildAccountHistory({ account: IG, dash: dash("instagram", [post("a", 1, { views: null })]), published: new Set(), days: 30, now: NOW });
    expect(none.totals.views).toEqual({ value: null, reported: 0 });
  });

  test("top posts rank by views, uncounted last, and stop at the cap", () => {
    const posts = Array.from({ length: 9 }, (_, i) => post(`p${i}`, i + 1, { views: i === 0 ? null : i * 10 }));
    const h = buildAccountHistory({ account: IG, dash: dash("instagram", posts), published: new Set(), days: 30, now: NOW });
    expect(h.top).toHaveLength(HISTORY_TOP);
    expect(h.top[0].id).toBe("p8");
    expect(rankHistory(h.top.concat([{ ...h.top[0], id: "x", views: null }])).at(-1)!.id).toBe("x");
  });

  test("partial when the platform's newest posts all fall in the window and the account has more", () => {
    const recent = Array.from({ length: 5 }, (_, i) => post(`r${i}`, i));
    expect(buildAccountHistory({ account: IG, dash: dash("instagram", recent, { totals: { followers: null, posts: 40, views: null } }), published: new Set(), days: 30, now: NOW }).partial).toBe(true);
    expect(buildAccountHistory({ account: IG, dash: dash("instagram", recent, { totals: { followers: null, posts: 5, views: null } }), published: new Set(), days: 30, now: NOW }).partial).toBe(false);
    const full = Array.from({ length: DASHBOARD_POST_LIMIT }, (_, i) => post(`f${i}`, 1));
    expect(buildAccountHistory({ account: IG, dash: dash("instagram", full), published: new Set(), days: 30, now: NOW }).partial).toBe(true);
  });

  test("a dashboard without numbers keeps its own words and shows no posts", () => {
    const r = buildAccountHistory({ account: IG, dash: dash("instagram", [post("a", 1)], { status: "needs_reconnect", message: "Reconnect please." }), published: new Set(), days: 30, now: NOW });
    expect([r.status, r.message, r.posts, r.top.length]).toEqual(["needs_reconnect", "Reconnect please.", 0, 0]);
    expect(buildAccountHistory({ account: IG, dash: null, published: new Set(), days: 30, now: NOW }).status).toBe("error");
  });

  test("links out only to the platform's own https site; thumbs only over https", () => {
    expect(safePostUrl("instagram", "https://www.instagram.com/p/abc/")).toBe("https://www.instagram.com/p/abc/");
    expect(safePostUrl("youtube", "https://www.youtube.com/shorts/abc")).toBe("https://www.youtube.com/shorts/abc");
    expect(safePostUrl("youtube", "https://youtu.be/abc")).toBe("https://youtu.be/abc");
    for (const bad of ["javascript:alert(1)", "http://www.instagram.com/p/a", "https://instagram.com.evil.test/p", "https://user:pw@www.instagram.com/p", "https://www.youtube.com/x", "not a url", null])
      expect(safePostUrl("instagram", bad)).toBeNull();
    expect(safePostUrl("youtube", "https://www.instagram.com/p/a/")).toBeNull();
    expect(safeThumb("http://cdn.test/a.jpg")).toBeNull();
    expect(safeThumb("data:image/png;base64,AA")).toBeNull();
  });
});

describe("history service: scope, provenance, no eager fan-out", () => {
  let db: typeof import("../lib/db").db;
  let accountHistory: typeof import("../lib/analytics/history").accountHistory;
  let encrypt: (s: string) => string;
  const stamp = Date.now().toString(36);
  let owner: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    ({ accountHistory } = await import("../lib/analytics/history"));
    ({ encrypt } = await import("../lib/crypto"));
    owner = (await db.user.create({ data: { name: "Hist", email: `hist-${stamp}@test.dev`, passwordHash: "x", timezone: "UTC" } })).id;
    const mk = async (k: string, platform: string, platformUserId: string, status = "connected") =>
      (ids[k] = (await db.socialAccount.create({ data: { userId: owner, platform, platformUserId, username: k, accessToken: encrypt("tok"), status } })).id);
    await mk("ig", "instagram", `ig-${stamp}`);
    await mk("yt", "youtube", `yt-${stamp}`);
    await mk("x", "x", `x-${stamp}`);
    await mk("practice", "instagram", `mock-instagram-${stamp}`);
    await mk("gone", "youtube", `yt2-${stamp}`, "disconnected");
    // One target per platform per post, so each target gets its own post.
    const target = async (socialAccountId: string, platform: string, platformPostId: string, over: { platformStatus?: string; practice?: boolean } = {}) => {
      const p = await db.post.create({ data: { userId: owner, status: "published" } });
      await db.postTarget.create({ data: { postId: p.id, socialAccountId, platform, platformStatus: "published", platformPostId, ...over } });
    };
    await target(ids.ig, "instagram", "ig-mine");
    // The same id on another account, a failed target and a practice one never count as Outlly's.
    await target(ids.yt, "youtube", "ig-other");
    await target(ids.ig, "instagram", "ig-failed", { platformStatus: "failed" });
    await target(ids.ig, "instagram", "ig-practice", { practice: true });
  });

  const fake = () => {
    const calls: { platform: string; accountId: string; owner: string }[] = [];
    const read = async (o: string, platform: "instagram" | "youtube", opts: { accountId: string; days: number }) => {
      calls.push({ platform, accountId: opts.accountId, owner: o });
      return platform === "instagram"
        ? dash("instagram", [post("ig-mine", 2), post("ig-other", 3), post("ig-failed", 4), post("ig-practice", 5)])
        : dash("youtube", [post("yt-1", 1, { url: "https://www.youtube.com/watch?v=yt-1" })]);
    };
    return { calls, read };
  };

  test("the owner sees real IG and YT accounts only; practice, X and disconnected are not read", async () => {
    const f = fake();
    const r = await accountHistory({ id: owner, scope: null }, null, { read: f.read, now: NOW });
    expect(r.accounts.map((a) => a.accountId).sort()).toEqual([ids.ig, ids.yt].sort());
    expect(f.calls.map((c) => c.accountId).sort()).toEqual([ids.ig, ids.yt].sort());
    expect(r.days).toBeLessThanOrEqual(30);
    const ig = r.accounts.find((a) => a.accountId === ids.ig)!;
    expect(ig.fromOutlly).toBe(1);
    expect(ig.top.map((p) => p.id).sort()).toEqual(["ig-failed", "ig-other", "ig-practice"]);
    expect(r.accounts.find((a) => a.accountId === ids.yt)!.top[0].provenance).toBe("unmatched");
  });

  test("a member's scope limits what is read; another account id is a 404 and nothing is read", async () => {
    const f = fake();
    const r = await accountHistory({ id: owner, scope: [ids.yt] }, null, { read: f.read, now: NOW });
    expect(r.accounts.map((a) => a.accountId)).toEqual([ids.yt]);
    expect(f.calls.map((c) => c.accountId)).toEqual([ids.yt]);
    for (const bad of [ids.ig, ids.gone, "nope"]) {
      const g = fake();
      const e = await accountHistory({ id: owner, scope: [ids.yt] }, bad, { read: g.read, now: NOW }).catch((x) => x);
      expect(e.status).toBe(404);
      expect(g.calls).toHaveLength(0);
    }
  });

  test("the account picked on Home narrows the section to it; a ?account= in scope still wins", async () => {
    jar.ol_acct = ids.yt;
    try {
      const f = fake();
      expect((await accountHistory({ id: owner, scope: null }, null, { read: f.read, now: NOW })).accounts.map((a) => a.accountId)).toEqual([ids.yt]);
      expect(f.calls.map((c) => c.accountId)).toEqual([ids.yt]);
      const g = fake();
      expect((await accountHistory({ id: owner, scope: null }, ids.ig, { read: g.read, now: NOW })).accounts.map((a) => a.accountId)).toEqual([ids.ig]);
      // A pick outside a member's scope is ignored, never widened to it.
      const h = fake();
      jar.ol_acct = ids.ig;
      expect((await accountHistory({ id: owner, scope: [ids.yt] }, null, { read: h.read, now: NOW })).accounts.map((a) => a.accountId)).toEqual([ids.yt]);
      expect(h.calls.map((c) => c.accountId)).toEqual([ids.yt]);
    } finally {
      delete jar.ol_acct;
    }
  });

  test("across brands of one owner: each brand reads only its own accounts and cannot ask for the other's", async () => {
    const brandA = [ids.ig], brandB = [ids.yt];
    const a = fake();
    expect((await accountHistory({ id: owner, scope: brandA }, null, { read: a.read, now: NOW })).accounts.map((x) => x.accountId)).toEqual([ids.ig]);
    expect(a.calls.map((c) => c.accountId)).toEqual([ids.ig]);
    const b = fake();
    const e = await accountHistory({ id: owner, scope: brandB }, ids.ig, { read: b.read, now: NOW }).catch((x) => x);
    expect(e.status).toBe(404);
    expect(b.calls).toHaveLength(0);
    // The Outlly match is per account: brand B's published id never marks brand A's post.
    const ig = (await accountHistory({ id: owner, scope: brandA }, null, { read: fake().read, now: NOW })).accounts[0];
    expect(ig.top.map((p) => p.id)).toContain("ig-other");
  });

  test("the scope key: same for the same view, different for another pick, member scope or owner; a stale key is a 409 with no reads", async () => {
    const { historyScopeKey } = await import("../lib/analytics/history");
    expect(historyScopeKey("o", ["b", "a"])).toBe(historyScopeKey("o", ["a", "b"]));
    const keys = [historyScopeKey("o", null), historyScopeKey("o", ["a"]), historyScopeKey("o", ["b"]), historyScopeKey("p", null), historyScopeKey("p", ["a"])];
    expect(new Set(keys).size).toBe(keys.length);
    expect(historyScopeKey("o", ["a"])).not.toContain("a,");

    const f = fake();
    const first = await accountHistory({ id: owner, scope: null }, null, { read: f.read, now: NOW });
    expect(first.scope).toBe(historyScopeKey(owner, null));
    const again = await accountHistory({ id: owner, scope: null }, null, { read: f.read, now: NOW, scope: first.scope });
    expect(again.accounts.length).toBe(first.accounts.length);
    // Another tab picks a profile on Home (the cookie is shared): this page's key no longer holds.
    jar.ol_acct = ids.ig;
    try {
      const g = fake();
      const e = await accountHistory({ id: owner, scope: null }, null, { read: g.read, now: NOW, scope: first.scope }).catch((x) => x);
      expect([e.status, e.code]).toEqual([409, "SCOPE_CHANGED"]);
      const d = await accountHistory({ id: owner, scope: null }, ids.yt, { read: g.read, now: NOW, scope: first.scope }).catch((x) => x);
      expect(d.status).toBe(409);
      expect(g.calls).toHaveLength(0);
    } finally {
      delete jar.ol_acct;
    }
    // A member (or another person) holding the owner's key is refused too.
    const m = fake();
    expect((await accountHistory({ id: owner, scope: [ids.yt] }, null, { read: m.read, now: NOW, scope: first.scope }).catch((x) => x)).status).toBe(409);
    const other = (await db.user.create({ data: { name: "Other2", email: `hist-o2-${stamp}@test.dev`, passwordHash: "x" } })).id;
    expect((await accountHistory({ id: other, scope: null }, null, { read: m.read, now: NOW, scope: first.scope }).catch((x) => x)).status).toBe(409);
    expect(m.calls).toHaveLength(0);
  });

  test("dashboards are read with the same window the posts are cut to", async () => {
    const seen: number[] = [];
    const r = await accountHistory({ id: owner, scope: null }, null, { read: async (_o, platform, o) => (seen.push(o.days), dash(platform, [])), now: NOW });
    expect(new Set(seen)).toEqual(new Set([r.days]));
  });

  test("an account in another workspace is a 404, not a read with the wrong owner", async () => {
    const other = (await db.user.create({ data: { name: "Other", email: `hist-o-${stamp}@test.dev`, passwordHash: "x" } })).id;
    const f = fake();
    const e = await accountHistory({ id: other, scope: null }, ids.ig, { read: f.read, now: NOW }).catch((x) => x);
    expect(e.status).toBe(404);
    expect(f.calls).toHaveLength(0);
  });

  test("one account picked: only it is read; a non IG/YT pick reads nothing", async () => {
    const f = fake();
    expect((await accountHistory({ id: owner, scope: null }, ids.ig, { read: f.read, now: NOW })).accounts).toHaveLength(1);
    expect(f.calls).toEqual([{ platform: "instagram", accountId: ids.ig, owner }]);
    const g = fake();
    expect((await accountHistory({ id: owner, scope: null }, ids.x, { read: g.read, now: NOW })).accounts).toEqual([]);
    expect(g.calls).toHaveLength(0);
  });

  test("a reader that throws is an error row for that account; the others still answer", async () => {
    const r = await accountHistory({ id: owner, scope: null }, null, {
      read: async (_o, platform) => {
        if (platform === "youtube") throw new Error("boom");
        return dash("instagram", [post("ig-mine", 1)]);
      },
      now: NOW,
    });
    expect(r.accounts.find((a) => a.accountId === ids.yt)!.status).toBe("error");
    expect(r.accounts.find((a) => a.accountId === ids.ig)!.posts).toBe(1);
    expect(JSON.stringify(r)).not.toContain("boom");
  });

  test("never more than the account cap per request", () => {
    expect(HISTORY_MAX_ACCOUNTS).toBeLessThanOrEqual(6);
    const src = readFileSync(join(ROOT, "lib/analytics/history.ts"), "utf8");
    expect(src).toContain("slice(0, HISTORY_MAX_ACCOUNTS)");
    expect(src).not.toMatch(/fresh:\s*true/);
    expect(src).not.toMatch(/db\.\w+\.(create|update|upsert|delete)(Many)?\(/);
    expect(src).not.toMatch(/\$(executeRaw|queryRaw)/);
  });
});

describe("labels say what is true", () => {
  let AccountBlock: typeof import("../components/analytics/AccountHistory").AccountBlock;
  beforeAll(async () => {
    ({ AccountBlock } = await import("../components/analytics/AccountHistory"));
  });
  const html = (a: HistoryAccount) => renderToStaticMarkup(createElement("ul", null, createElement(AccountBlock, { a, days: 28 })));
  const acct = (posts: LivePost[], published: string[] = [], over: Partial<PlatformDashboard> = {}) =>
    buildAccountHistory({ account: IG, dash: dash("instagram", posts, over), published: new Set(published), days: 28, now: NOW });

  test("nothing returned, nothing in the window, all from Outlly, and unavailable each read differently", () => {
    expect(html(acct([]))).toContain("Instagram returned no posts for this account.");
    expect(html(acct([]))).not.toContain("Sampled");
    expect(html(acct([post("o", 40)]))).toContain("No posts in the last 28 days among the newest 1 post Instagram returned.");
    const mine = html(acct([post("m", 2)], ["m"]));
    expect(mine).toContain("went out through Outlly");
    expect(mine).toContain("1 post published through Outlly is left out here");
    expect(html(acct([post("a", 1)], [], { status: "needs_reconnect", message: "x" }))).toContain("Reconnect");
    expect(html(acct([], [], { status: "error", message: "x" }))).toContain("didn&#x27;t answer just now");
    expect(html(buildAccountHistory({ account: IG, dash: null, published: new Set(), days: 28, now: NOW }))).toContain("didn&#x27;t answer just now");
  });

  test("a sample says it is one, missing views say so, and nothing claims full history", () => {
    const out = html(acct([post("a", 1, { views: null }), post("b", 2, { views: 40 })], [], { totals: { followers: null, posts: 900, views: null } }));
    expect(out).toContain("Live from Instagram, sampled from the newest 2 posts it returned.");
    expect(out).toContain("(from 1 of 2 posts)");
    expect(out).toContain("Earlier posts from these 28 days may be missing.");
    expect(out).toContain("–");
    expect(html(acct([post("a", 1, { views: null })]))).toContain("views not reported");
    for (const s of [out, readFileSync(join(ROOT, "components/analytics/AccountHistory.tsx"), "utf8")]) expect(s).not.toMatch(/full history|all your posts|every post you|complete history/i);
  });
});

describe("wiring", () => {
  test("the route is a rate-limited GET only and the page asks for it lazily with the drilled account", () => {
    const routeSrc = readFileSync(join(ROOT, "app/api/analytics/history/route.ts"), "utf8");
    expect(routeSrc).toContain("export const GET = route(");
    expect(routeSrc).not.toMatch(/export const (POST|PUT|PATCH|DELETE)/);
    expect(routeSrc).toContain('scope: q.get("scope")');
    const view = readFileSync(join(ROOT, "components/analytics/AnalyticsView.tsx"), "utf8");
    // Remounted on a new scope key, so nothing from the last pick, workspace or person survives a server refresh.
    // R1514: the published view's copy sits in the Content group (with a className), same key, scope and account.
    const scopedHistory = "<AccountHistory key={historyScope} scope={historyScope} account={ask.acct}";
    expect(view.split(scopedHistory)).toHaveLength(3); // Both the day-one and published views.
    // R1624: the same ask as the numbers, so the two can never be about different profiles.
    expect(view).toContain("const linked = focusAccount ? cleanPick(readPick(focusAccount), bar) : [];");
    expect(view).toContain("setAsk(want);");
    const page = readFileSync(join(ROOT, "app/(studio)/analytics/page.tsx"), "utf8");
    expect(page).toContain("historyScopeKey(user.id, ids)");
    expect(page).toContain("historyScope={historyScope}");
    expect(page).toContain("key={JSON.stringify([historyScope, focusAccount])}");
    const comp = readFileSync(join(ROOT, "components/analytics/AccountHistory.tsx"), "utf8");
    expect(comp).toContain("IntersectionObserver");
    expect(comp).toContain('rel="noopener noreferrer"');
    // Never a path-only cache key, and a late answer is dropped twice (effect guard + render check).
    expect(comp).toContain("historyUrl(scope, account)");
    expect(comp).not.toContain('cachedApi<HistoryAnswer>("/api/analytics/history');
    expect(comp).toContain("live && setGot({ url: want, data })");
    expect(comp).toContain("shownAnswer(want, scope, got)");
  });
});
