/**
 * R1492: one post, several accounts on one platform. Launch lists every connected account, each picked on its own;
 * the save names them (accountIds), the server checks each is the creator's own, and every account becomes its own
 * destination row: its own job, status, retry and result. Older saves (one entry, no accountIds) keep working.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realRegistry from "../lib/social/registry";
import { PublisherError, type PublishContext, type RemoteState, type SocialPublisher } from "../lib/social/types";
import { PLATFORMS, type Platform } from "../lib/domain";
import { matchRows, missingPublishScope, namedAccounts, planDestinations, sameAccountTwice } from "../lib/posts/destinations-core";
import { copyChanged } from "../lib/collab-core";
import { DEST_STATUS_LABEL, destinationKey, destinationLine, destinationName, destinationPlan, destinations, placeAccounts, platformCounts, publishLabel, targetPayload, toggleAccount, type DestAccount, type Picks } from "../components/create/publish";
import { emptyDraft, type Draft } from "../components/create/types";
import { approvalSummary, postPayload } from "../lib/agent/tools/publishing-core";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const g = globalThis as unknown as { __maUser?: unknown; __maFake?: boolean; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__maUser !== undefined ? g.__maUser : realGetCurrentUser()) }));

/** Every publish names the account it went out on; an account whose platform id has "broken" in it is refused. */
const sent: { platform: string; account: string; targetId: string }[] = [];
const fake = (platform: Platform) =>
  ({
    platform,
    connect: async () => ({ url: "", state: "" }),
    completeConnect: async () => { throw new Error("n/a"); },
    refreshToken: async () => ({ accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) }),
    validateMedia: () => [],
    upload: async (ctx: PublishContext) => `ref-${ctx.targetId}`,
    publish: async (ctx: PublishContext): Promise<RemoteState> => {
      if (ctx.account.platformUserId.includes("broken")) throw new PublisherError("FORBIDDEN", "Not allowed here.");
      sent.push({ platform, account: ctx.account.id, targetId: ctx.targetId });
      return { state: "published", platformPostId: `live-${ctx.targetId}` };
    },
    getStatus: async (): Promise<RemoteState> => ({ state: "published", platformPostId: "live" }),
    delete: async () => {},
  }) as unknown as SocialPublisher;
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({ ...realRegistry, publisherForAccount: (p: Platform, a: { platformUserId: string }) => (g.__maFake ? fake(p) : realFor(p, a)) }));

let jobs: { name: string; data: any }[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let services: typeof import("../lib/services");
let compose: typeof import("../lib/posts/compose");
let handlers: typeof import("../lib/queue/handlers");
let postsRoute: typeof import("../app/api/posts/route");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  services = await import("../lib/services");
  compose = await import("../lib/posts/compose");
  handlers = await import("../lib/queue/handlers");
  postsRoute = await import("../app/api/posts/route");
}, 60_000);
beforeEach(() => {
  jobs = [];
  sent.length = 0;
  g.__maFake = true;
});
afterAll(() => {
  delete g.__maUser;
  g.__maFake = false;
  g.__queueBackend = previousBackend;
});

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/* ------------------------------------------------------------------ pure rules ------------------------------------------------------------------ */

describe("R1492 which destinations a save wants", () => {
  test("one entry without accountIds is the older save; accountIds or several entries name accounts", () => {
    expect(namedAccounts([{ platform: "instagram" }])).toBeNull();
    expect(namedAccounts([{ platform: "instagram", accountId: "a" }])).toBeNull();
    expect(namedAccounts([{ platform: "instagram", accountIds: ["a", "b"] }])).toEqual(["a", "b"]);
    expect(namedAccounts([{ platform: "instagram", accountId: "a" }, { platform: "instagram", accountId: "b" }])).toEqual(["a", "b"]);
  });
  test("three Instagram accounts are three destinations, a Facebook Page one", () => {
    const plan = planDestinations([{ platform: "instagram", accountIds: ["a", "b", "c"] }, { platform: "facebook" }], [], { facebook: "f" });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.wants.map((w) => [w.platform, w.accountId, w.legacy])).toEqual([["instagram", "a", false], ["instagram", "b", false], ["instagram", "c", false], ["facebook", "f", true]]);
  });
  test("the same account twice, or an entry with no account among several, is refused", () => {
    expect(planDestinations([{ platform: "instagram", accountIds: ["a", "a"] }], [], {})).toEqual({ error: "The same instagram account is in there twice." });
    expect(planDestinations([{ platform: "instagram", accountId: "a" }, { platform: "instagram" }], [], {}, () => "Instagram")).toEqual({ error: "Name the Instagram account for each of its entries." });
  });
  test("an older save of a platform already going to several accounts keeps every one of them", () => {
    const stored = [{ id: "r1", platform: "instagram", socialAccountId: "a" }, { id: "r2", platform: "instagram", socialAccountId: "b" }];
    const plan = planDestinations([{ platform: "instagram", accountId: "a" }], stored, { instagram: "a" });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.wants.map((w) => [w.rowId, w.accountId])).toEqual([["r1", "a"], ["r2", "b"]]);
    const rows = matchRows(plan.wants, stored, {});
    expect(rows).toMatchObject({ creates: [], deletes: [] });
    expect(rows.updates.map((u) => u.rowId)).toEqual(["r1", "r2"]);
  });
  test("an account keeps its own row, an untied row takes the first new one, the rest are new, unwanted rows go", () => {
    const stored = [{ id: "r1", platform: "instagram", socialAccountId: "b" }, { id: "r2", platform: "instagram", socialAccountId: null }, { id: "r3", platform: "instagram", socialAccountId: "z" }];
    const plan = planDestinations([{ platform: "instagram", accountIds: ["a", "b", "c"] }], stored, {});
    if ("error" in plan) throw new Error(plan.error);
    const rows = matchRows(plan.wants, stored, {});
    expect(rows.updates.map((u) => [u.rowId, u.socialAccountId ?? null])).toEqual([["r2", "a"], ["r1", null]]);
    expect(rows.creates.map((c) => c.socialAccountId)).toEqual(["c"]);
    expect(rows.deletes).toEqual(["r3"]);
  });
  test("two destinations reaching one account are caught, the first clash named", () => {
    const t = (id: string) => ({ id });
    expect(sameAccountTwice([{ target: t("1"), accountId: "a" }, { target: t("2"), accountId: "b" }])).toBeNull();
    expect(sameAccountTwice([{ target: t("1"), accountId: "a" }, { target: t("2"), accountId: null }, { target: t("3"), accountId: "a" }])).toEqual({ first: t("1"), second: t("3"), accountId: "a" });
  });
  test("posting permission is judged only where the connection recorded its grants", () => {
    expect(missingPublishScope("instagram", [])).toBe(false);
    expect(missingPublishScope("instagram", ["instagram_business_basic", "instagram_business_content_publish"])).toBe(false);
    expect(missingPublishScope("instagram", ["instagram_business_basic"])).toBe(true);
    expect(missingPublishScope("facebook", ["pages_show_list", "pages_manage_posts"])).toBe(false);
    expect(missingPublishScope("facebook", ["pages_show_list"])).toBe(true);
    expect(missingPublishScope("youtube", ["https://www.googleapis.com/auth/youtube.upload"])).toBe(false);
    expect(missingPublishScope("youtube", ["https://www.googleapis.com/auth/youtube.readonly"])).toBe(true);
    expect(missingPublishScope("linkedin", ["openid", "w_member_social"])).toBe(false);
    expect(missingPublishScope("bluesky", ["anything"])).toBe(false);
  });
  test("an account added or taken off a platform is a change; a row taking its first account is not", () => {
    const before = { targets: [{ platform: "instagram", socialAccountId: "a", caption: "hi" }, { platform: "instagram", socialAccountId: "b", caption: "hi" }] };
    expect(copyChanged(before, { targets: [{ platform: "instagram", accountIds: ["a", "b"], caption: "hi" }] }, { replaceTargets: true })).toBe(false);
    expect(copyChanged(before, { targets: [{ platform: "instagram", accountIds: ["a"], caption: "hi" }] }, { replaceTargets: true })).toBe(true);
    expect(copyChanged(before, { targets: [{ platform: "instagram", accountIds: ["a", "b", "c"], caption: "hi" }] }, { replaceTargets: true })).toBe(true);
    expect(copyChanged({ targets: [{ platform: "instagram", socialAccountId: null, caption: "hi" }] }, { targets: [{ platform: "instagram", accountIds: ["a"], caption: "hi" }] }, { replaceTargets: true })).toBe(false);
  });
});

const good = (x: Partial<Draft> = {}): Draft => ({ ...emptyDraft(true), title: "Stop forcing early mornings", caption: "Here is why", description: "How to build a routine", hashtags: "#routine", reviewed: true, ...x });
const drafts = (on: Partial<Record<Platform, Partial<Draft>>>) => {
  const out = {} as Record<Platform, Draft>;
  for (const p of PLATFORMS) out[p] = on[p] ? good(on[p]) : emptyDraft(false);
  return out;
};
const vertical = { duration: 30, width: 1080, height: 1920 };
const acct = (platform: Platform, id: string, x: Partial<DestAccount> = {}): DestAccount => ({ id, platform, status: "connected", username: `@${id}`, ...x });
const IG = [acct("instagram", "outlly"), acct("instagram", "outlly.creators"), acct("instagram", "outlly.clips")];

describe("R1492 picking accounts on Launch", () => {
  test("a place never picked goes to its one account; a pick stays as left, less accounts that are gone", () => {
    expect(placeAccounts("instagram", { enabled: false, accountIds: ["outlly"] }, "outlly", IG)).toEqual({ ids: [], gone: 0 });
    expect(placeAccounts("instagram", { enabled: true }, "outlly", IG)).toEqual({ ids: ["outlly"], gone: 0 });
    expect(placeAccounts("instagram", { enabled: true, accountIds: ["outlly.clips", "removed", "outlly"] }, "outlly", IG)).toEqual({ ids: ["outlly.clips", "outlly"], gone: 1 });
  });
  test("each account is picked on its own: one toggle never moves another", () => {
    let on = ["outlly"];
    on = toggleAccount(on, "outlly.creators");
    expect(on).toEqual(["outlly", "outlly.creators"]);
    on = toggleAccount(on, "outlly");
    expect(on).toEqual(["outlly.creators"]);
    on = toggleAccount(on, "outlly.clips");
    expect(on).toEqual(["outlly.creators", "outlly.clips"]);
  });
  test("the save names every account once there is a choice, and nothing extra for a single account", () => {
    const d = drafts({ instagram: { accountIds: ["outlly", "outlly.clips"] }, youtube: {} });
    const yt = [acct("youtube", "chan")];
    const body = targetPayload(d, [...IG, ...yt], { instagram: { id: "outlly" }, youtube: { id: "chan" } });
    expect(body.find((t) => t.platform === "instagram")).toMatchObject({ accountIds: ["outlly", "outlly.clips"] });
    expect("accountIds" in body.find((t) => t.platform === "youtube")!).toBe(false);
    // Several accounts and no pick yet: the one it always went to, named, so taking it off later really takes it off.
    const fresh = targetPayload(drafts({ instagram: {} }), IG, { instagram: { id: "outlly" } });
    expect(fresh[0]).toMatchObject({ accountIds: ["outlly"] });
    // Platforms are never the destination ids.
    expect(JSON.stringify(body)).not.toContain('"accountIds":["instagram"');
  });
  test("a change of accounts or places is saved on its own, so a reload shows the same picks", () => {
    const pool = [...IG, acct("youtube", "chan")];
    const fb = { instagram: { id: "outlly" }, youtube: { id: "chan" } };
    const key = (d: Partial<Record<Platform, Partial<Draft>>>) => destinationKey(targetPayload(drafts(d), pool, fb));
    const two = key({ instagram: { accountIds: ["outlly", "outlly.clips"] }, youtube: {} });
    // The order picked in is not a change; an account added or taken off, or a place switched off, is.
    expect(key({ youtube: {}, instagram: { accountIds: ["outlly.clips", "outlly"] } })).toBe(two);
    expect(key({ instagram: { accountIds: ["outlly"] }, youtube: {} })).not.toBe(two);
    expect(key({ instagram: { accountIds: ["outlly", "outlly.clips", "outlly.creators"] }, youtube: {} })).not.toBe(two);
    expect(key({ instagram: { accountIds: ["outlly", "outlly.clips"] } })).not.toBe(two);
    // The words are not part of it: typing goes up with the autosave, which never changes the accounts.
    expect(key({ instagram: { accountIds: ["outlly", "outlly.clips"], caption: "new words" }, youtube: {} })).toBe(two);
    const ws = src("components/create/CreateWorkspace.tsx");
    expect(ws).toContain("const destKey = destinationKey(targetPayload(drafts, pool, defaults));");
    expect(ws).toContain("if (savedDests.current === destKey || !hook) return;");
    expect(ws).toContain("savedDests.current = destinationKey(sent);");
    expect(src("app/api/posts/[id]/route.ts")).toContain("which accounts get it is the save's job (POST)");
  });
});

describe("R1492 every picked account is checked on its own", () => {
  const picks = (accounts: DestAccount[], gone = 0): Picks => ({ instagram: { accounts, gone } });
  test("three Instagram accounts are three rows, each ready", () => {
    const dests = destinations(drafts({ instagram: {} }), picks(IG), vertical);
    expect(dests.map((d) => d.key)).toEqual(["instagram:outlly", "instagram:outlly.creators", "instagram:outlly.clips"]);
    expect(dests.every((d) => d.status === "ready" && d.sending)).toBe(true);
    expect(destinationPlan(dests).ready).toBe(true);
  });
  test("an expired token, a refused permission and a lost connection hold only that account", () => {
    const mixed = [IG[0], acct("instagram", "old", { needsReauth: true }), acct("instagram", "noperm", { noPublish: true }), acct("instagram", "lapsed", { status: "expired" })];
    const dests = destinations(drafts({ instagram: {} }), picks(mixed), vertical);
    expect(dests.map((d) => d.status)).toEqual(["ready", "expired", "attention", "expired"]);
    expect(dests.slice(1).every((d) => d.fix === "reconnect" && !d.sending && !!d.reason)).toBe(true);
    const plan = destinationPlan(dests);
    expect(plan.ready).toBe(false);
    expect(plan.send.map((d) => d.key)).toEqual(["instagram:outlly"]);
    expect(DEST_STATUS_LABEL.expired).toBe("Permission expired");
    // The button counts every account picked, held ones too (it waits until they are fixed or taken off), so it
    // never says fewer than the summary above it.
    expect(publishLabel(dests.filter((d) => d.account).map((d) => d.platform), "now")).toBe("Publish to 4 accounts");
    expect(destinationLine(dests)).toBe("Publishing to 4 accounts on Instagram.");
  });
  test("a video a platform can't take is Unsupported format; a platform switched off is Publishing unavailable", () => {
    const long = { duration: 60 * 60 * 3, width: 1080, height: 1920 };
    expect(destinations(drafts({ instagram: {} }), picks(IG.slice(0, 1)), long)[0]).toMatchObject({ status: "format", fix: "video", sending: false });
    expect(destinations(drafts({ instagram: {} }), picks(IG.slice(0, 1)), vertical, [], ["youtube"])[0]).toMatchObject({ status: "unavailable", sending: false });
  });
  test("a place whose picked accounts were all removed still shows, saying so, never skipped", () => {
    const [d] = destinations(drafts({ instagram: {} }), picks([], 2), vertical);
    expect(d).toMatchObject({ key: "instagram", account: null, status: "attention", sending: false });
    expect(d.reason).toContain("isn't connected any more");
  });
  test("the summary and the button count accounts, never platforms", () => {
    const all: Picks = { instagram: { accounts: IG.slice(0, 2), gone: 0 }, facebook: { accounts: [acct("facebook", "TheFinds")], gone: 0 }, linkedin: { accounts: [acct("linkedin", "tej"), acct("linkedin", "outlly-page", { companyPage: true })], gone: 0 } };
    const dests = destinations(drafts({ instagram: {}, facebook: {}, linkedin: {} }), all, vertical);
    expect(destinationLine(dests)).toBe("Publishing to 5 accounts across 3 platforms.");
    expect(destinationLine(dests, "schedule")).toBe("Scheduling for 5 accounts across 3 platforms.");
    expect(destinationLine(dests.slice(0, 2))).toBe("Publishing to 2 accounts on Instagram.");
    expect(destinationLine([])).toBe("No accounts selected yet.");
    expect(platformCounts(dests)).toEqual([{ platform: "instagram", selected: 2, ready: 2 }, { platform: "facebook", selected: 1, ready: 1 }, { platform: "linkedin", selected: 2, ready: 2 }].sort((a, b) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform)));
    const send = destinationPlan(dests).send.map((d) => d.platform);
    expect(publishLabel(send, "now")).toBe("Publish to 5 accounts");
    expect(publishLabel(send.slice(0, 1), "now")).toBe("Publish to 1 account");
    expect(publishLabel(send.slice(0, 3), "schedule")).toBe("Schedule for 3 accounts");
    expect(publishLabel([], "now")).toBe("Publish");
    expect(destinationName(dests[0], dests)).toBe("Instagram (@outlly)");
    expect(destinationName(dests.find((d) => d.platform === "facebook")!, dests)).toBe("Facebook");
  });
  test("an agent approval names each platform once with its account count, in a fixed order", () => {
    const snap = { id: "p", mediaId: "m", format: "video", itemIds: [], status: "draft", scheduledAt: null, targets: ["b", "a", "c"].map((id) => ({ platform: "instagram", accountId: id, platformStatus: "draft", title: null, caption: "x", description: null, hashtags: null, firstComment: null, practice: false })) } as never;
    const p = postPayload(snap, "now", null);
    expect(p.targets.map((t) => t.accountId)).toEqual(["a", "b", "c"]);
    expect(approvalSummary(p, "UTC")).toBe("Publish this post to Instagram (3 accounts) now");
  });
});

describe("R1492 the Launch screen", () => {
  const lp = src("components/create/LaunchPanel.tsx");
  test("says what it is for and lets every account be picked on its own", () => {
    expect(lp).toContain("Choose where to publish");
    expect(lp).toContain("Select the accounts that should receive this post.");
    for (const id of ["launch-account-group", "launch-account", "launch-account-count", "bento-launch-destinations"]) expect(lp).toContain(id);
    expect(lp).toContain('type="checkbox"');
    expect(lp).toContain("aria-expanded");
  });
  test("the one primary button and the server both work per account", () => {
    const ws = src("components/create/CreateWorkspace.tsx");
    expect(ws).toContain("targets: dests.filter((d) => d.account).map((d) => d.platform)");
    expect(ws).toContain("ready: step === \"launch\" ? plan.ready : allReviewed");
    expect(src("prisma/schema.prisma")).toContain("@@unique([postId, socialAccountId])");
    expect(src("prisma/schema.template.prisma")).toContain("@@unique([postId, socialAccountId])");
    expect(src("prisma/schema.prisma")).not.toContain("@@unique([postId, platform])");
  });
});

/* ------------------------------------------------------------------ the real save, launch and worker ------------------------------------------------------------------ */

let n = 0;
const tag = () => `${Date.now()}-${++n}`;

/** A creator with three Instagram accounts (one of them refused by the platform when asked), a Facebook Page and a video. */
async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `M${t}`, email: `r1492-${t}@example.test`, passwordHash: "x" } });
  g.__maUser = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null };
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `k/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 30, width: 1080, height: 1920, status: "ready" } });
  const make = (platform: string, handle: string, extra: object = {}) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `${platform}-${handle}-${t}`, username: handle, accessToken: encrypt("tok"), status: "connected", ...extra } });
  const ig = [await make("instagram", "outlly"), await make("instagram", "outlly.creators"), await make("instagram", "broken")];
  const fb = await make("facebook", "TheFinds");
  return { user, media, ig, fb };
}
type Creator = Awaited<ReturnType<typeof creator>>;

const save = (body: object) =>
  postsRoute.POST(new NextRequest("http://localhost/api/posts", { method: "POST", body: JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } }), { params: {} } as never);
const words = { title: "Launch day", caption: "Big news", description: "All of it", hashtags: "#launch" };
const rows = (postId: string) => db.postTarget.findMany({ where: { postId }, orderBy: [{ platform: "asc" }, { createdAt: "asc" }] });
async function saved(c: Creator, igIds: string[], extra: object = {}) {
  const res = await save({ mediaId: c.media.id, title: "Launch day", targets: [{ platform: "instagram", accountIds: igIds, ...words }, { platform: "facebook", ...words }], ...extra });
  expect(res.status).toBe(200);
  return ((await res.json()) as { post: { id: string; targets: { platform: string; accountId: string | null }[] } }).post;
}
async function drain() {
  for (let i = 0; i < 400 && jobs.length; i++) {
    const j = jobs.shift()!;
    await handlers.runJob(j.name as never, j.data);
  }
}

describe("R1492 the save keeps one destination per picked account", () => {
  test("three Instagram accounts and a Page are four rows, each tied to its own account", async () => {
    const c = await creator();
    const post = await saved(c, c.ig.map((a) => a.id));
    const r = await rows(post.id);
    expect(r.map((x) => x.platform)).toEqual(["facebook", "instagram", "instagram", "instagram"]);
    expect(r.filter((x) => x.platform === "instagram").map((x) => x.socialAccountId).sort()).toEqual(c.ig.map((a) => a.id).sort());
    // A platform with one account and no pick stays as it always was: the default account, tied at launch.
    expect([null, c.fb.id]).toContain(r.find((x) => x.platform === "facebook")!.socialAccountId);
    // A reload gets every account back, which is what Launch picks from.
    const view = await services.postView(await services.ownedPost(c.user.id, post.id));
    expect(view.targets.filter((x) => x.platform === "instagram").map((x) => x.accountId).sort()).toEqual(c.ig.map((a) => a.id).sort());
  });

  test("taking accounts off keeps the others' rows; adding one back is a new row", async () => {
    const c = await creator();
    const post = await saved(c, c.ig.map((a) => a.id));
    const before = await rows(post.id);
    const keep = before.find((x) => x.socialAccountId === c.ig[1].id)!;
    await saved(c, [c.ig[1].id], { postId: post.id });
    const after = await rows(post.id);
    expect(after.filter((x) => x.platform === "instagram").map((x) => x.id)).toEqual([keep.id]);
    await saved(c, [c.ig[1].id, c.ig[0].id], { postId: post.id });
    expect((await rows(post.id)).filter((x) => x.platform === "instagram").map((x) => x.socialAccountId).sort()).toEqual([c.ig[0].id, c.ig[1].id].sort());
  });

  test("another creator's account, an account on the wrong platform or a made-up id is refused, and nothing is written", async () => {
    const c = await creator();
    const other = await creator();
    g.__maUser = { ...c.user, role: "owner", joinedAt: c.user.createdAt, actor: null, scope: null };
    const post = await saved(c, [c.ig[0].id]);
    for (const bad of [other.ig[0].id, c.fb.id, "ckzzzzzzzzzzzzzzzzzzzzzzz"]) {
      const res = await save({ postId: post.id, mediaId: c.media.id, title: "Launch day", targets: [{ platform: "instagram", accountIds: [c.ig[0].id, bad], ...words }] });
      expect(res.status).toBe(403);
    }
    expect((await rows(post.id)).filter((x) => x.platform === "instagram").map((x) => x.socialAccountId)).toEqual([c.ig[0].id]);
  });

  test("taking an account off never removes a destination that already went live there", async () => {
    const c = await creator();
    const post = await saved(c, c.ig.map((a) => a.id));
    const live = (await rows(post.id)).find((x) => x.socialAccountId === c.ig[0].id)!;
    await db.postTarget.update({ where: { id: live.id }, data: { platformStatus: "published", platformPostId: "ig-live-1" } });
    await db.post.update({ where: { id: post.id }, data: { status: "partial" } });
    await saved(c, [c.ig[1].id], { postId: post.id });
    const ig = (await rows(post.id)).filter((x) => x.platform === "instagram");
    expect(ig.map((x) => x.socialAccountId).sort()).toEqual([c.ig[0].id, c.ig[1].id].sort());
    expect(ig.find((x) => x.id === live.id)!.platformPostId).toBe("ig-live-1");
  });

  test("an older app's one-entry save changes the words on every account and keeps them all", async () => {
    const c = await creator();
    const post = await saved(c, c.ig.map((a) => a.id));
    const res = await save({ postId: post.id, mediaId: c.media.id, title: "Launch day", targets: [{ platform: "instagram", caption: "From the app" }, { platform: "facebook", caption: "From the app" }] });
    expect(res.status).toBe(200);
    const ig = (await rows(post.id)).filter((x) => x.platform === "instagram");
    expect(ig.length).toBe(3);
    expect(ig.every((x) => x.caption === "From the app")).toBe(true);
  });
});

describe("R1492 launching sends each account its own post", () => {
  test("every picked account gets its own publish; one refused, the others still go out, and only it is retried", async () => {
    const c = await creator();
    const post = await saved(c, c.ig.map((a) => a.id));
    await services.launchPost(c.user.id, post.id, "now", null, "smooth");
    await drain();
    const r = await rows(post.id);
    const broken = r.find((x) => x.socialAccountId === c.ig[2].id)!;
    expect(broken.platformStatus).toBe("failed");
    expect(r.filter((x) => x.id !== broken.id).every((x) => x.platformStatus === "published")).toBe(true);
    // One publish per account, each on its own account, none twice.
    expect(sent.map((s) => s.account).sort()).toEqual([c.ig[0].id, c.ig[1].id, c.fb.id].sort());
    expect(new Set(sent.map((s) => s.targetId)).size).toBe(sent.length);
    // The retry goes only to the failed account (fixed on the platform's side now).
    await db.socialAccount.update({ where: { id: c.ig[2].id }, data: { platformUserId: `instagram-fixed-${tag()}` } });
    sent.length = 0;
    await services.retryTarget(c.user.id, broken.id);
    await drain();
    expect(sent.map((s) => s.account)).toEqual([c.ig[2].id]);
    expect((await rows(post.id)).every((x) => x.platformStatus === "published")).toBe(true);
    // Sending again posts nowhere twice.
    await expect(services.launchPost(c.user.id, post.id, "now", null, "smooth")).rejects.toThrow();
  });

  test("an account disconnected after it was picked stops the launch, named, before anything is sent", async () => {
    const c = await creator();
    const post = await saved(c, [c.ig[0].id, c.ig[1].id]);
    await db.socialAccount.update({ where: { id: c.ig[1].id }, data: { status: "expired" } });
    await expect(services.launchPost(c.user.id, post.id, "now", null, "smooth")).rejects.toMatchObject({ status: 409, code: "NOT_CONNECTED" });
    expect(jobs.length).toBe(0);
    expect((await rows(post.id)).every((x) => x.platformStatus !== "published")).toBe(true);
  });

  test("a schedule books each picked account, and at its time each one goes out on its own account", async () => {
    const c = await creator();
    const post = await saved(c, [c.ig[0].id, c.ig[1].id]);
    const at = new Date(Date.now() + 3600_000);
    await services.launchPost(c.user.id, post.id, "schedule", at, "smooth");
    const booked = await rows(post.id);
    expect(booked.every((x) => x.platformStatus === "pending")).toBe(true);
    expect(booked.filter((x) => x.platform === "instagram").map((x) => x.socialAccountId).sort()).toEqual([c.ig[0].id, c.ig[1].id].sort());
    expect(jobs.map((j) => j.name)).toEqual(["SCHEDULED_POST"]);
    await db.post.update({ where: { id: post.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
    await drain();
    expect(sent.map((s) => s.account).sort()).toEqual([c.ig[0].id, c.ig[1].id, c.fb.id].sort());
  });
});
