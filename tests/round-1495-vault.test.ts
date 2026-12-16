/**
 * R1495: the Content Vault against the test database. Import (dedupe against Outlly's own posts, paging, a partial
 * failure, an expired token, a rate limit), the list (drafts, scheduled, one or several accounts, a platform), an
 * account disconnected or deleted, originals (rights first, read fresh, too big, unavailable, unsupported), republish
 * (duplicate warnings, one draft for two Instagram accounts) and the owner and scope locks on every action.
 * Every platform call is a scripted fetch; the queue is captured.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ImportedItem, VaultQuery } from "../lib/vault/core";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

type Job = { name: string; data: { accountId?: string }; opts?: { delayMs?: number } };
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: Job[] = [];
let previousBackend: unknown;

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let HttpError: typeof import("../lib/http").HttpError;
let sync: typeof import("../lib/vault/sync");
let list: typeof import("../lib/vault/list");
let actions: typeof import("../lib/vault/actions");
let accounts: typeof import("../lib/accounts");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Job["data"], opts?: Job["opts"]) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  ({ HttpError } = await import("../lib/http"));
  sync = await import("../lib/vault/sync");
  list = await import("../lib/vault/list");
  actions = await import("../lib/vault/actions");
  accounts = await import("../lib/accounts");
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
});

/* ---------------- the scripted platforms ---------------- */

type Route = (url: string) => Response | null;
let routes: Route[] = [];
const fetched: string[] = [];
const realFetch = globalThis.fetch;
const on = (re: RegExp, answer: (url: string) => Response | null) => void routes.push((url) => (re.test(url) ? answer(url) : null));
const ok = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
beforeEach(() => {
  jobs = [];
  routes = [];
  fetched.length = 0;
  globalThis.fetch = (async (input: unknown) => {
    const url = input instanceof Request ? input.url : String(input);
    fetched.push(url);
    for (const r of routes) {
      const res = r(url);
      if (res) return res;
    }
    return ok({});
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A real JPEG header with a readable size (the same bytes lib/media/jpeg.ts reads). */
function jpeg(width: number, height: number, pad = 0) {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Buffer.concat([Buffer.from([0xff, 0xd8, ...app0, ...sof]), Buffer.alloc(pad, 0), Buffer.from([0xff, 0xd9])]);
}
const igNode = (id: string) => new RegExp(`graph\\.instagram\\.com/v21\\.0/${id}\\?`);
const igPost = (id: string, over: Record<string, unknown> = {}) => ({ id, media_type: "IMAGE", caption: `Caption ${id}`, permalink: `https://www.instagram.com/p/${id}/`, media_url: `https://scontent.cdninstagram.com/${id}.jpg`, timestamp: "2026-11-01T10:00:00Z", like_count: 4, ...over });

/* ---------------- studios, accounts, posts ---------------- */

let n = 0;
const tag = () => `${Date.now().toString(36)}${++n}`;
type U = { id: string; name: string; email: string; createdAt: Date };
type Me = Parameters<typeof import("../lib/vault/actions").itemDetail>[0];
const session = (u: U): Me => ({ ...u, role: "owner", joinedAt: u.createdAt, actor: null, scope: null, baseScope: null, ws: null }) as unknown as Me;
async function studio() {
  const t = tag();
  const user = await db.user.create({ data: { name: `V${t}`, email: `r1495v-${t}@example.test`, passwordHash: "x" } });
  return { user, me: session(user) };
}
/** A team member of `owner` limited to these accounts, as lib/auth.ts builds one. */
async function memberOf(owner: U, scope: string[]): Promise<Me> {
  const t = tag();
  const m = await db.user.create({ data: { name: `M${t}`, email: `r1495m-${t}@example.test`, passwordHash: "x" } });
  return { ...owner, role: "editor", joinedAt: m.createdAt, actor: { id: m.id, name: m.name, email: m.email }, scope, baseScope: scope, ws: null } as unknown as Me;
}
async function account(userId: string, platform: string, extra: Record<string, unknown> = {}) {
  const t = tag();
  return db.socialAccount.create({ data: { userId, platform, platformUserId: `real-${platform}-${t}`, username: `${platform}_${t}`, accessToken: encrypt("tok"), status: "connected", ...extra } });
}
async function videoFile(userId: string) {
  return db.media.create({ data: { userId, originalFilename: "clip.mp4", storageKey: `k/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, width: 1080, height: 1920, status: "ready" } });
}
/** An Outlly post with one destination on `acct`. */
async function postOn(userId: string, acct: { id: string; platform: string } | null, post: Record<string, unknown> = {}, target: Record<string, unknown> = {}) {
  const media = await videoFile(userId);
  const p = await db.post.create({ data: { userId, mediaId: media.id, status: "draft", ...post } });
  const t = await db.postTarget.create({ data: { postId: p.id, platform: acct?.platform ?? "instagram", socialAccountId: acct?.id ?? null, caption: "ours", ...target } });
  return { ...p, target: t, media };
}
const item = (id: string, over: Partial<ImportedItem> = {}): ImportedItem => ({
  platformPostId: id,
  mediaType: "image",
  caption: `Caption ${id}`,
  title: null,
  permalink: null,
  thumbUrl: null,
  publishedAt: new Date("2026-11-01T10:00:00Z"),
  durationSec: null,
  width: null,
  height: null,
  metrics: {},
  availability: "available",
  availabilityReason: null,
  ...over,
});
const xKey = async (accountId: string, platformPostId: string) => `x_${(await db.externalPost.findFirstOrThrow({ where: { socialAccountId: accountId, platformPostId } })).id}`;
const Q = (over: Partial<VaultQuery> = {}): VaultQuery => ({ filter: "all", sort: "newest", q: null, accounts: null, platform: null, from: null, to: null, offset: 0, ...over });
const keys = (l: { items: { key: string }[] }) => l.items.map((i) => i.key).sort();
const syncRow = (accountId: string) => db.librarySync.findUniqueOrThrow({ where: { accountId } });
type Files = { id: string; kind: string; bytes: number; ready: boolean }[];
const filesOf = (r: unknown) => (r as { files: Files }).files;
type Refused = InstanceType<typeof import("../lib/http").HttpError>;
async function refusal(p: Promise<unknown>): Promise<Refused> {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(HttpError);
  return e as Refused;
}
const warningsOf = (e: Refused) => ((e.extra?.warnings ?? []) as { accountId: string; reason: string }[]).map((w) => `${w.accountId}:${w.reason}`);

/* ---------------- import ---------------- */

describe("R1495 vault: import", () => {
  test("Outlly vs external: a post Outlly published shows once, as the Outlly post; reading the page again adds nothing", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    const at = new Date("2026-11-02T10:00:00Z");
    const ours = await postOn(user.id, a, { status: "published", publishedAt: at }, { platformPostId: "ig-777", platformStatus: "published", platformUrl: "https://www.instagram.com/reel/abc/", publishedAt: at });
    // An older post went out on the platform's default account without naming it (socialAccountId null).
    const older = await postOn(user.id, null, { status: "published", publishedAt: at }, { platformPostId: "ig-779", platformStatus: "published", publishedAt: at });
    // A practice run with the same id is never "ours".
    await postOn(user.id, a, { status: "published", publishedAt: at }, { platformPostId: "ig-778", platformStatus: "published", practice: true, publishedAt: at });

    expect(await sync.storePage(a, [item("ig-777", { mediaType: "video" }), item("ig-778"), item("ig-779")])).toEqual({ added: 3, known: 0 });
    const rows = await db.externalPost.findMany({ where: { socialAccountId: a.id } });
    const row = (id: string) => rows.find((r) => r.platformPostId === id)!;
    expect(row("ig-777").outllyTargetId).toBe(ours.target.id);
    expect(row("ig-779").outllyTargetId).toBe(older.target.id);
    expect(row("ig-778").outllyTargetId).toBeNull();
    expect(row("ig-778")).toMatchObject({ ownerId: user.id, platform: "instagram", accountLabel: a.username, caption: "Caption ig-778" });

    const all = keys(await list.vaultList(me, Q()));
    expect(all).toContain(`p_${ours.id}`);
    expect(all).toContain(`p_${older.id}`);
    expect(all).toContain(`x_${row("ig-778").id}`);
    expect(all).not.toContain(`x_${row("ig-777").id}`);
    expect(all).not.toContain(`x_${row("ig-779").id}`);

    expect(await sync.storePage(a, [item("ig-777"), item("ig-778", { caption: "Edited on Instagram" })])).toEqual({ added: 0, known: 2 });
    expect(await db.externalPost.count({ where: { socialAccountId: a.id } })).toBe(3);
    expect((await db.externalPost.findUniqueOrThrow({ where: { id: row("ig-778").id } })).caption).toBe("Edited on Instagram");
  });

  test("partial sync failure: page 1 is kept with its place; the retry reads page 2 only and finishes", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    on(/\/me\?fields=media_count/, () => ok({ media_count: 3 }));
    on(/\/me\/media\?/, (url) => (url.includes("after=c2") ? new Response('{"error":{"message":"down"}}', { status: 503 }) : ok({ data: [igPost("m-1"), igPost("m-2")], paging: { cursors: { after: "c2" }, next: "https://graph.instagram.com/next" } })));

    const [s] = await sync.startSync(me, [a.id]);
    expect(s).toMatchObject({ accountId: a.id, started: true, reason: null });
    expect(s.sync).toMatchObject({ status: "queued", phase: "backfill" });
    expect(jobs.map((j) => [j.name, j.data.accountId])).toEqual([["LIBRARY_SYNC", a.id]]);

    await sync.runSyncSlice(a.id);
    let row = await syncRow(a.id);
    expect(row).toMatchObject({ status: "cooldown", phase: "backfill", cursor: "c2", pages: 1, imported: 2, total: 3, attempts: 1, lastError: "PLATFORM_DOWN", backfillDone: false });
    expect(await db.externalPost.count({ where: { socialAccountId: a.id } })).toBe(2);
    expect(jobs.at(-1)).toMatchObject({ name: "LIBRARY_SYNC", data: { accountId: a.id } });
    expect(jobs.at(-1)!.opts?.delayMs).toBeGreaterThan(0);

    // A job that fires before the wait is over takes nothing.
    fetched.length = 0;
    await sync.runSyncSlice(a.id);
    expect(fetched).toEqual([]);

    routes = [];
    on(/\/me\/media\?/, (url) => (url.includes("after=c2") ? ok({ data: [igPost("m-3")] }) : null));
    fetched.length = 0;
    const later = new Date(row.cooldownUntil!.getTime() + 1000);
    await sync.runSyncSlice(a.id, () => later);
    row = await syncRow(a.id);
    expect(row).toMatchObject({ status: "done", phase: "head", cursor: null, backfillDone: true, pages: 2, imported: 3, total: 3, attempts: 0, lastError: null });
    expect(fetched.filter((u) => u.includes("/me/media?"))).toHaveLength(1);
    expect(fetched[0]).toContain("after=c2");
    expect(await db.externalPost.count({ where: { socialAccountId: a.id } })).toBe(3);

    // Sync now again right away is answered, not queued.
    jobs = [];
    const [again] = await sync.startSync(me, [a.id], new Date(later.getTime() + 1000));
    expect(again).toMatchObject({ started: false, reason: "RECENT" });
    expect(jobs).toEqual([]);
    expect(await sync.syncJob(me, row.id)).toMatchObject({ status: "done", imported: 3, message: null });
  });

  test("expired token: the run stops with a reason and the account is marked to reconnect", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    on(/graph\.instagram\.com/, () => new Response('{"error":{"message":"Error validating access token","type":"OAuthException","code":190}}', { status: 401 }));
    await sync.startSync(me, [a.id]);
    await sync.runSyncSlice(a.id);
    const row = await syncRow(a.id);
    expect(row).toMatchObject({ status: "failed", lastError: "AUTH_EXPIRED" });
    expect(sync.syncView(row, "instagram").message).toBeTruthy();
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("needs_reconnect");
    jobs = [];
    expect((await sync.startSync(me, [a.id]))[0]).toMatchObject({ started: false, reason: "NEEDS_RECONNECT" });
    expect(jobs).toEqual([]);
    expect((await list.vaultAccounts(me)).find((x) => x.id === a.id)).toMatchObject({ state: "needs_reconnect" });
  });

  test("rate limit: a cooldown of at least 15 minutes, the next try booked, Sync now answered with the wait", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    on(/\/me\/media\?/, () => new Response("slow down", { status: 429, headers: { "retry-after": "60" } }));
    await sync.startSync(me, [a.id]);
    const t0 = new Date();
    await sync.runSyncSlice(a.id, () => t0);
    const row = await syncRow(a.id);
    expect(row).toMatchObject({ status: "cooldown", lastError: "RATE_LIMITED", attempts: 0 });
    expect(row.cooldownUntil!.getTime() - t0.getTime()).toBeGreaterThanOrEqual(15 * 60_000);
    expect(jobs.at(-1)).toMatchObject({ name: "LIBRARY_SYNC", data: { accountId: a.id } });
    expect(jobs.at(-1)!.opts?.delayMs).toBeGreaterThanOrEqual(15 * 60_000);
    expect(sync.syncView(row, "instagram").message).toBeTruthy();
    expect((await sync.startSync(me, [a.id]))[0]).toMatchObject({ started: false, reason: "COOLDOWN" });
    // A rate limit never asks anyone to reconnect.
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("connected");
  });

  test("accounts whose history can't be read are answered, not queued: practice, not importable", async () => {
    const { user, me } = await studio();
    const practice = await account(user.id, "instagram", { platformUserId: `mock-instagram-${tag()}` });
    const li = await account(user.id, "linkedin");
    const out = await sync.startSync(me, [practice.id, li.id]);
    expect(out.map((o) => o.reason)).toEqual(["PRACTICE", "NOT_SUPPORTED"]);
    expect(jobs).toEqual([]);
    expect(fetched).toEqual([]);
  });
});

/* ---------------- the list ---------------- */

describe("R1495 vault: list and the account pick", () => {
  test("drafts, scheduled, one account, several accounts, a platform; nothing ticked shows nothing", async () => {
    const { user, me } = await studio();
    const igA = await account(user.id, "instagram");
    const igB = await account(user.id, "instagram");
    const fb = await account(user.id, "facebook");
    const draft = await postOn(user.id, igA, { status: "draft" });
    const sched = await postOn(user.id, igB, { status: "scheduled", scheduledAt: new Date(Date.now() + 86_400_000) });
    await sync.storePage(igA, [item("a-1")]);
    await sync.storePage(igB, [item("b-1")]);
    await sync.storePage(fb, [item("f-1", { mediaType: "video" })]);
    const xa = await xKey(igA.id, "a-1");
    const xb = await xKey(igB.id, "b-1");
    const xf = await xKey(fb.id, "f-1");

    expect(keys(await list.vaultList(me, Q({ filter: "draft" })))).toEqual([`p_${draft.id}`]);
    expect(keys(await list.vaultList(me, Q({ filter: "scheduled" })))).toEqual([`p_${sched.id}`]);
    expect(keys(await list.vaultList(me, Q({ filter: "external" })))).toEqual([xa, xb, xf].sort());
    expect(keys(await list.vaultList(me, Q({ accounts: [igA.id] })))).toEqual([`p_${draft.id}`, xa].sort());
    expect(keys(await list.vaultList(me, Q({ accounts: [igA.id, fb.id] })))).toEqual([`p_${draft.id}`, xa, xf].sort());
    expect(keys(await list.vaultList(me, Q({ platform: "instagram" })))).toEqual([`p_${draft.id}`, `p_${sched.id}`, xa, xb].sort());
    expect(keys(await list.vaultList(me, Q({ filter: "video", accounts: [fb.id] })))).toEqual([xf]);
    expect((await list.vaultList(me, Q({ accounts: [] }))).items).toEqual([]);
    expect((await list.vaultList(me, Q({ accounts: ["not-an-account"] }))).items).toEqual([]);

    const all = await list.vaultList(me, Q());
    expect(all.total).toBe(5);
    const card = all.items.find((i) => i.key === xf)!;
    expect(card).toMatchObject({ source: "external", status: "imported", platforms: ["facebook"], accounts: [{ id: fb.id, platform: "facebook", label: fb.username, state: "connected" }] });
    expect((await list.vaultAccounts(me)).map((x) => x.id)).toEqual([igA.id, igB.id, fb.id]);
  });

  test("an unused upload shows only with no account picked; numbers the platform didn't share stay empty", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    const v = await videoFile(user.id);
    await sync.storePage(a, [item("n-1", { metrics: { likes: 3 } })]);
    const xn = await xKey(a.id, "n-1");
    const all = await list.vaultList(me, Q());
    expect(keys(all)).toEqual([`m_${v.id}`, xn].sort());
    expect(all.items.find((i) => i.key === xn)).toMatchObject({ likes: 3, views: null, comments: null });
    expect(keys(await list.vaultList(me, Q({ accounts: [a.id] })))).toEqual([xn]);

    // An Outlly post Outlly published, whose numbers haven't been collected yet: empty, not a row of zeroes.
    const own = await postOn(user.id, a, { status: "published", publishedAt: new Date("2026-11-02T10:00:00Z") }, { platformStatus: "published", platformPostId: "own-n" });
    const withOwn = await list.vaultList(me, Q({ accounts: [a.id] }));
    expect(withOwn.items.find((i) => i.key === `p_${own.id}`)).toMatchObject({ views: null, likes: null, comments: null });
    await db.targetMetric.create({ data: { targetId: own.target.id, views: 12, likes: 0, comments: 0, capturedAt: new Date() } });
    const after = await list.vaultList(me, Q({ accounts: [a.id] }));
    expect(after.items.find((i) => i.key === `p_${own.id}`)).toMatchObject({ views: 12, likes: null, comments: null });
  });
});

/* ---------------- an account removed ---------------- */

describe("R1495 vault: an account removed", () => {
  test("disconnected: its imports stay listed under it; Sync now and Save original ask to reconnect", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    await sync.storePage(a, [item("d-1")]);
    const key = await xKey(a.id, "d-1");
    await accounts.disconnectAccounts(user.id, "instagram", a.id);
    expect((await list.vaultAccounts(me)).find((x) => x.id === a.id)).toMatchObject({ state: "disconnected" });
    expect(keys(await list.vaultList(me, Q({ accounts: [a.id] })))).toEqual([key]);
    expect((await sync.startSync(me, [a.id]))[0]).toMatchObject({ started: false, reason: "NEEDS_RECONNECT" });
    expect((await refusal(actions.downloadItem(me, key, { kind: "original", rights: true }))).code).toBe("RECONNECT");
    expect((await actions.itemDetail(me, key)).source).toMatchObject({ accountState: "disconnected", canSave: false });
  });

  test("deleted: the posts stay under a stable key for the owner; a limited member doesn't see them", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    await sync.storePage(a, [item("g-1")]);
    await sync.startSync(me, [a.id]);
    const x = await db.externalPost.findFirstOrThrow({ where: { socialAccountId: a.id } });
    await db.socialAccount.delete({ where: { id: a.id } });

    const kept = await db.externalPost.findUniqueOrThrow({ where: { id: x.id } });
    expect(kept).toMatchObject({ socialAccountId: null, accountLabel: a.username, platformPostId: "g-1" });
    expect(await db.librarySync.count({ where: { accountId: a.id } })).toBe(0);

    const rk = list.removedKey("instagram", a.username);
    expect(rk).toBe(list.removedKey("instagram", a.username));
    expect((await list.vaultAccounts(me)).find((v) => v.id === rk)).toMatchObject({ state: "removed", importable: false, username: a.username });
    const l = await list.vaultList(me, Q({ accounts: [rk] }));
    expect(keys(l)).toEqual([`x_${x.id}`]);
    expect(l.items[0].accounts).toEqual([{ id: rk, platform: "instagram", label: a.username, state: "removed" }]);
    expect((await actions.itemDetail(me, `x_${x.id}`)).source).toMatchObject({ accountState: "removed", canSave: false });
    expect((await refusal(actions.downloadItem(me, `x_${x.id}`, { kind: "original", rights: true }))).code).toBe("RECONNECT");
    expect(await actions.downloadItem(me, `x_${x.id}`, { kind: "caption" })).toMatchObject({ status: "ok", text: "Caption g-1" });

    const b = await account(user.id, "instagram");
    const member = await memberOf(user, [b.id]);
    expect((await list.vaultAccounts(member)).map((v) => v.id)).toEqual([b.id]);
    expect(keys(await list.vaultList(member, Q()))).not.toContain(`x_${x.id}`);
    expect((await list.vaultList(member, Q({ accounts: [rk] }))).items).toEqual([]);
    expect((await refusal(actions.itemDetail(member, `x_${x.id}`))).status).toBe(404);
  });
});

/* ---------------- originals ---------------- */

describe("R1495 vault: originals", () => {
  test("rights first; then the original is read fresh, kept in Outlly and handed over as itself (never the cover)", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    await sync.storePage(a, [item("ph-1", { thumbUrl: "https://scontent.cdninstagram.com/cover-ph-1.jpg" })]);
    const key = await xKey(a.id, "ph-1");
    expect((await refusal(actions.downloadItem(me, key, { kind: "original" }))).code).toBe("RIGHTS");
    expect(fetched).toEqual([]);

    const photo = jpeg(1080, 1350, 2000);
    on(igNode("ph-1"), () => ok({ id: "ph-1", media_type: "IMAGE", media_url: "https://scontent.cdninstagram.com/orig-ph-1.jpg" }));
    on(/orig-ph-1\.jpg/, () => new Response(photo, { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(photo.length) } }));
    const r = await actions.downloadItem(me, key, { kind: "original", rights: true });
    expect(r.status).toBe("ok");
    const files = filesOf(r);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ kind: "image", bytes: photo.length, ready: true });
    expect(fetched.some((u) => u.includes("cover-ph-1"))).toBe(false);

    const x = await db.externalPost.findFirstOrThrow({ where: { socialAccountId: a.id } });
    expect(x.savedMediaId).toBe(files[0].id);
    expect(JSON.parse(x.savedFiles!)).toEqual([files[0].id]);
    const f = await actions.itemFile(me, key, files[0].id);
    expect(Buffer.from(await new Response(f.stream).arrayBuffer()).equals(photo)).toBe(true);
    const logs = await db.contentDownload.findMany({ where: { externalPostId: x.id } });
    expect(logs.map((l) => `${l.kind}:${l.status}:${l.rights}`).sort()).toEqual(["original:ok:true", "save_original:ok:true"]);

    // Asked again: the kept copy, no second read from Instagram.
    fetched.length = 0;
    expect(filesOf(await actions.downloadItem(me, key, { kind: "original", rights: true }))[0].id).toBe(files[0].id);
    expect(fetched).toEqual([]);
    // The kept original shows on its post's card, not again as an unused upload.
    const l = await list.vaultList(me, Q());
    expect(keys(l)).toEqual([key]);
    expect(l.items[0]).toMatchObject({ availability: "stored", exported: true });
    expect((await actions.itemHistory(me, key)).map((e) => e.type)).toEqual(expect.arrayContaining(["imported", "published", "saved", "downloaded"]));
  });

  test("unavailable media: the platform holds the file back; the item says so and every attempt is logged", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    const b = await account(user.id, "instagram");
    await sync.storePage(a, [item("rl-1", { mediaType: "video", availability: "unknown" })]);
    const key = await xKey(a.id, "rl-1");
    on(igNode("rl-1"), () => ok({ id: "rl-1", media_type: "VIDEO" }));
    const r = await actions.downloadItem(me, key, { kind: "original", rights: true });
    expect(r).toMatchObject({ status: "unavailable" });
    expect((r as { reason: string }).reason).toContain("Upload your own copy");
    const x = await db.externalPost.findFirstOrThrow({ where: { socialAccountId: a.id } });
    expect(x).toMatchObject({ availability: "unavailable", savedMediaId: null });
    expect(await db.contentDownload.count({ where: { externalPostId: x.id, status: "unavailable" } })).toBe(1);
    expect((await refusal(actions.republish(me, key, { accountIds: [b.id], rights: true }))).code).toBe("NO_FILE");
    expect(await db.post.count({ where: { userId: user.id } })).toBe(0);
    expect((await actions.itemHistory(me, key)).some((e) => e.type === "unavailable")).toBe(true);
    // A later import of the same post reads a listing, which cannot know the file is held back: it must not reset it.
    await sync.storePage(a, [item("rl-1", { mediaType: "video", availability: "unknown" })]);
    expect(await db.externalPost.findFirstOrThrow({ where: { socialAccountId: a.id } })).toMatchObject({ availability: "unavailable" });

    // An Outlly post whose file was deleted: unavailable, logged, never a stand-in.
    const p = await postOn(user.id, a, { status: "published", publishedAt: new Date() }, { platformStatus: "published", platformPostId: "own-1" });
    await db.media.update({ where: { id: p.media.id }, data: { deletedAt: new Date() } });
    expect(await actions.downloadItem(me, `p_${p.id}`, { kind: "original" })).toMatchObject({ status: "unavailable", reason: "The file of this post is no longer in Outlly." });
    expect(await db.contentDownload.count({ where: { postId: p.id, status: "unavailable" } })).toBe(1);
  });

  test("large file cap: a photo over 4 MB is refused part way, nothing is kept, the attempt is logged", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    await sync.storePage(a, [item("big-1")]);
    const key = await xKey(a.id, "big-1");
    on(igNode("big-1"), () => ok({ id: "big-1", media_type: "IMAGE", media_url: "https://scontent.cdninstagram.com/big-1.jpg" }));
    on(/cdninstagram\.com\/big-1\.jpg/, () => new Response(new Uint8Array(4 * 1024 * 1024 + 10), { status: 200 }));
    const e = await refusal(actions.downloadItem(me, key, { kind: "original", rights: true }));
    expect(e).toMatchObject({ status: 413, code: "FILE_TOO_BIG" });
    expect(await db.media.count({ where: { userId: user.id } })).toBe(0);
    const x = await db.externalPost.findFirstOrThrow({ where: { socialAccountId: a.id } });
    expect(x.savedMediaId).toBeNull();
    expect((await db.contentDownload.findMany({ where: { externalPostId: x.id } })).map((l) => `${l.kind}:${l.status}`)).toEqual(["save_original:failed"]);
  });

  test("a redirect is followed only onto the platform's own file hosts, and is checked before it is asked for", async () => {
    const { user, me } = await studio();
    const a = await account(user.id, "instagram");
    await sync.storePage(a, [item("rd-1"), item("rd-2")]);
    const away = await xKey(a.id, "rd-1");
    const moved = await xKey(a.id, "rd-2");

    // Instagram's CDN answering with a redirect to somewhere else: the file never arrives and the address is never asked for.
    on(igNode("rd-1"), () => ok({ id: "rd-1", media_type: "IMAGE", media_url: "https://scontent.cdninstagram.com/rd-1.jpg" }));
    on(/cdninstagram\.com\/rd-1\.jpg/, () => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data/" } }));
    expect(await refusal(actions.downloadItem(me, away, { kind: "original", rights: true }))).toMatchObject({ status: 502, code: "FETCH_FAILED" });
    expect(fetched.some((u) => u.includes("169.254.169.254"))).toBe(false);
    expect(await db.media.count({ where: { userId: user.id } })).toBe(0);

    // A redirect to another of the platform's own file hosts is normal and still works.
    const photo = jpeg(1080, 1350, 900);
    on(igNode("rd-2"), () => ok({ id: "rd-2", media_type: "IMAGE", media_url: "https://scontent.cdninstagram.com/rd-2.jpg" }));
    on(/cdninstagram\.com\/rd-2\.jpg$/, () => new Response(null, { status: 302, headers: { location: "https://scontent-bom1-2.cdninstagram.com/rd-2-signed.jpg" } }));
    on(/rd-2-signed\.jpg/, () => new Response(photo, { status: 200, headers: { "content-type": "image/jpeg" } }));
    const files = filesOf(await actions.downloadItem(me, moved, { kind: "original", rights: true }));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ kind: "image", bytes: photo.length });
  });

  test("unsupported format: a PNG can't be kept as a photo; a words-only post can't go to Instagram", async () => {
    const { user, me } = await studio();
    const ig = await account(user.id, "instagram");
    await sync.storePage(ig, [item("png-1")]);
    on(igNode("png-1"), () => ok({ id: "png-1", media_type: "IMAGE", media_url: "https://scontent.cdninstagram.com/png-1.png" }));
    on(/cdninstagram\.com\/png-1\.png/, () => new Response(Buffer.from(`\x89PNG\r\n\x1a\n${"0".repeat(64)}`), { status: 200 }));
    expect(await refusal(actions.downloadItem(me, await xKey(ig.id, "png-1"), { kind: "original", rights: true }))).toMatchObject({ status: 415, code: "FORMAT" });
    expect(await db.media.count({ where: { userId: user.id, deletedAt: null } })).toBe(0);

    const th = await account(user.id, "threads");
    const th2 = await account(user.id, "threads");
    await sync.storePage(th, [item("t-1", { mediaType: "text", caption: "Words only." })]);
    const tk = await xKey(th.id, "t-1");
    expect((await actions.itemDetail(me, tk)).destinations.find((d) => d.id === ig.id)!.compat.level).toBe("error");
    expect(await refusal(actions.republish(me, tk, { accountIds: [ig.id], rights: true }))).toMatchObject({ status: 400, code: "FORMAT_UNSUPPORTED" });
    const r = await actions.republish(me, tk, { accountIds: [th2.id], rights: true });
    const post = await db.post.findUniqueOrThrow({ where: { id: r.drafts[0].postId }, include: { targets: true } });
    expect(post).toMatchObject({ status: "draft", format: "text", mediaId: null });
    expect(post.targets.map((t) => [t.platform, t.socialAccountId, t.caption])).toEqual([["threads", th2.id, "Words only."]]);
  });
});

/* ---------------- republish ---------------- */

describe("R1495 vault: republish", () => {
  test("duplicate warnings ask once and never block; confirmed, two Instagram accounts are one draft", async () => {
    const { user, me } = await studio();
    const igA = await account(user.id, "instagram");
    const igB = await account(user.id, "instagram");
    const igC = await account(user.id, "instagram");
    await sync.storePage(igA, [item("dup-1")]);
    const key = await xKey(igA.id, "dup-1");
    const photo = jpeg(1080, 1350, 500);
    on(igNode("dup-1"), () => ok({ id: "dup-1", media_type: "IMAGE", media_url: "https://scontent.cdninstagram.com/dup-1.jpg" }));
    on(/cdninstagram\.com\/dup-1\.jpg/, () => new Response(photo, { status: 200 }));

    expect((await refusal(actions.republish(me, key, { accountIds: [igB.id] }))).code).toBe("RIGHTS");
    expect((await refusal(actions.republish(me, key, { accountIds: [], rights: true }))).code).toBe("NO_ACCOUNTS");

    const first = await actions.republish(me, key, { accountIds: [igB.id], rights: true });
    expect(first.warnings).toEqual([]);
    expect(first.drafts).toHaveLength(1);
    const post = await db.post.findUniqueOrThrow({ where: { id: first.drafts[0].postId }, include: { targets: true, items: true } });
    const x = await db.externalPost.findUniqueOrThrow({ where: { id: key.slice(2) } });
    expect(post).toMatchObject({ status: "draft", format: "photo" });
    expect(post.items.map((i) => i.mediaId)).toEqual([x.savedMediaId!]);
    expect(post.targets.map((t) => [t.platform, t.socialAccountId, t.caption])).toEqual([["instagram", igB.id, "Caption dup-1"]]);
    expect(first.drafts[0].href).toBe(`/create?post=${post.id}`);

    const again = await refusal(actions.republish(me, key, { accountIds: [igB.id], rights: true }));
    expect(again).toMatchObject({ status: 409, code: "DUPLICATE" });
    expect(warningsOf(again)).toEqual([`${igB.id}:republished_before`]);
    const home = await refusal(actions.republish(me, key, { accountIds: [igA.id, igC.id], rights: true }));
    expect(warningsOf(home)).toEqual([`${igA.id}:source_account`]);
    expect((await actions.itemDetail(me, key)).destinations.find((d) => d.id === igA.id)!.warnings.map((w) => w.reason)).toEqual(["source_account"]);

    const confirmed = await actions.republish(me, key, { accountIds: [igA.id, igC.id], rights: true, ack: true });
    expect(confirmed.drafts.map((d) => d.accountIds)).toEqual([[igA.id, igC.id]]);
    const both = await db.post.findUniqueOrThrow({ where: { id: confirmed.drafts[0].postId }, include: { targets: true } });
    expect(both.targets.map((t) => [t.platform, t.socialAccountId]).sort()).toEqual([
      ["instagram", igA.id],
      ["instagram", igC.id],
    ].sort());
    const links = await db.republishLink.findMany({ where: { sourceExternalId: x.id }, orderBy: { createdAt: "asc" } });
    expect(links.map((l) => [JSON.parse(l.accountIds), l.duplicateAck, l.rights])).toEqual([
      [[igB.id], false, true],
      [[igA.id, igC.id], true, true],
    ]);
    // Drafts only: nothing was booked or published.
    expect(await db.post.count({ where: { userId: user.id, status: { not: "draft" } } })).toBe(0);
    expect(jobs.filter((j) => j.name !== "LIBRARY_SYNC")).toEqual([]);
    expect((await actions.itemHistory(me, key)).filter((e) => e.type === "republished")).toHaveLength(2);
    const back = (await actions.itemHistory(me, `p_${post.id}`)).find((e) => e.type === "republished_from");
    expect(back?.href).toBe(`/content/vault?item=${key}`);
  });

  test("the same video to two Instagram accounts: one draft holding both, each its own destination", async () => {
    const { user, me } = await studio();
    const igA = await account(user.id, "instagram");
    const igB = await account(user.id, "instagram");
    const v = await videoFile(user.id);
    expect(keys(await list.vaultList(me, Q()))).toEqual([`m_${v.id}`]);
    const r = await actions.republish(me, `m_${v.id}`, { accountIds: [igA.id, igB.id] });
    expect(r.warnings).toEqual([]);
    expect(r.drafts).toHaveLength(1);
    expect(r.drafts[0].accountIds).toEqual([igA.id, igB.id]);
    const p = await db.post.findUniqueOrThrow({ where: { id: r.drafts[0].postId }, include: { targets: true } });
    expect(p).toMatchObject({ status: "draft", format: "video", mediaId: v.id });
    expect(p.targets.map((t) => t.platform)).toEqual(["instagram", "instagram"]);
    expect(p.targets.map((t) => t.socialAccountId).sort()).toEqual([igA.id, igB.id].sort());
    // Each account gets its own job, status and result when it is published.
    expect(new Set(p.targets.map((t) => t.id)).size).toBe(2);
    // The upload is in posts now, so it is no longer an unused upload.
    expect(keys(await list.vaultList(me, Q()))).not.toContain(`m_${v.id}`);
    expect(await db.republishLink.count({ where: { sourceMediaId: v.id } })).toBe(1);
  });
});

/* ---------------- owner and scope ---------------- */

describe("R1495 vault: owner and scope", () => {
  test("another studio's item is a 404 on every action; their accounts can't be posted to or synced", async () => {
    const one = await studio();
    const igA = await account(one.user.id, "instagram");
    const p = await postOn(one.user.id, igA, { status: "draft" });
    await sync.storePage(igA, [item("o-1", { thumbUrl: "https://scontent.cdninstagram.com/o-1.jpg" })]);
    const xk = await xKey(igA.id, "o-1");
    const m = await videoFile(one.user.id);
    await sync.startSync(one.me, [igA.id]);
    const row = await syncRow(igA.id);

    const two = await studio();
    const ig2 = await account(two.user.id, "instagram");
    for (const k of [`p_${p.id}`, xk, `m_${m.id}`]) {
      const runs: (() => Promise<unknown>)[] = [
        () => actions.itemDetail(two.me, k),
        () => actions.itemHistory(two.me, k),
        () => actions.downloadItem(two.me, k, { kind: "caption" }),
        () => actions.downloadItem(two.me, k, { kind: "original", rights: true }),
        () => actions.republish(two.me, k, { accountIds: [ig2.id], rights: true, ack: true }),
        () => actions.itemFile(two.me, k, m.id),
      ];
      for (const run of runs) expect((await refusal(run())).status).toBe(404);
    }
    expect((await refusal(actions.thumbFor(two.me, xk))).status).toBe(404);
    for (const bad of ["", "p_", "q_abc", "x_../../etc", `x_${"a".repeat(41)}`]) expect((await refusal(actions.itemDetail(one.me, bad))).status).toBe(404);
    expect(await refusal(actions.republish(one.me, `m_${m.id}`, { accountIds: [ig2.id] }))).toMatchObject({ status: 403, code: "ROLE" });
    expect((await list.vaultList(two.me, Q({ accounts: [igA.id] }))).items).toEqual([]);
    expect(keys(await list.vaultList(two.me, Q()))).toEqual([]);
    expect((await refusal(sync.startSync(two.me, [igA.id]))).status).toBe(404);
    expect((await refusal(sync.syncJob(two.me, row.id))).status).toBe(404);
    expect(await db.post.count({ where: { userId: two.user.id } })).toBe(0);
  });

  test("a member limited to one account sees and acts on that account's posts only", async () => {
    const { user, me } = await studio();
    const igA = await account(user.id, "instagram");
    const igB = await account(user.id, "instagram");
    await sync.storePage(igA, [item("s-a")]);
    await sync.storePage(igB, [item("s-b")]);
    const xa = await xKey(igA.id, "s-a");
    const xb = await xKey(igB.id, "s-b");
    const onA = await postOn(user.id, igA, { status: "draft" });
    const onB = await postOn(user.id, igB, { status: "draft" });
    await sync.startSync(me, [igB.id]);
    const rowB = await syncRow(igB.id);
    const member = await memberOf(user, [igA.id]);

    expect((await list.vaultAccounts(member)).map((a) => a.id)).toEqual([igA.id]);
    expect(keys(await list.vaultList(member, Q()))).toEqual([`p_${onA.id}`, xa].sort());
    expect((await list.vaultList(member, Q({ accounts: [igB.id] }))).items).toEqual([]);
    for (const k of [xb, `p_${onB.id}`]) {
      expect((await refusal(actions.itemDetail(member, k))).status).toBe(404);
      expect((await refusal(actions.downloadItem(member, k, { kind: "caption" }))).status).toBe(404);
      expect((await refusal(actions.republish(member, k, { accountIds: [igA.id], rights: true, ack: true }))).status).toBe(404);
    }
    expect((await refusal(actions.thumbFor(member, xb))).status).toBe(404);
    expect((await actions.itemDetail(member, xa)).destinations.map((d) => d.id)).toEqual([igA.id]);
    expect(await refusal(actions.republish(member, xa, { accountIds: [igB.id], rights: true }))).toMatchObject({ status: 403, code: "ROLE" });
    expect((await refusal(sync.startSync(member, [igB.id]))).status).toBe(404);
    expect((await refusal(sync.syncJob(member, rowB.id))).status).toBe(404);
    jobs = [];
    expect((await sync.startSync(member, null)).map((s) => s.accountId)).toEqual([igA.id]);
    expect(jobs.map((j) => j.data.accountId)).toEqual([igA.id]);
    // What the member does is logged as them, in the owner's studio.
    await actions.downloadItem(member, xa, { kind: "caption" });
    const log = await db.contentDownload.findFirstOrThrow({ where: { externalPostId: xa.slice(2) } });
    expect(log.ownerId).toBe(user.id);
    expect(log.actorId).not.toBe(user.id);
  });
});
