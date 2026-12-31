/**
 * R1595: the agent E2E suite (AUDIT.md section 5) against the test database. Every case asserts rows, not wording.
 * The caption writer and the router model are scripted here (no network). The last block goes through
 * engine.sendMessage, so the router v2, the resolver, the services and the logs run as they do in a chat.
 */
import { afterAll, beforeAll, describe, expect, mock, setSystemTime, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";
import { CAPTION_FIXTURES, seedR1595, smallCreator, type Seed } from "./fixtures/round-1595-seed";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const writer = { calls: [] as { text: string; platforms: string[] }[] };
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[] }) => {
    writer.calls.push({ text: input.text, platforms: [...input.platforms] });
    const items = input.platforms.map((p) => ({ platform: p, caption: `Written for ${p}: ${input.text}`, description: `Described for ${p}: ${input.text}`, title: `A title for ${p}`, hashtags: "#written #byagent", note: "" }));
    return { core: input.text, items, source: "ai" };
  },
}));

type TaskState = import("../lib/agent/contract").TaskState;
type ResolveContext = import("../lib/agent/contract").ResolveContext;
let db: typeof import("../lib/db").db;
let encrypt: (s: string) => string;
let scheduled: typeof import("../lib/agent/services/scheduled");
let resolver: typeof import("../lib/agent/accounts/resolver");
let resolverCore: typeof import("../lib/agent/accounts/resolver-core");
let pipeline: typeof import("../lib/agent/services/bulk-pipeline");
let router: typeof import("../lib/agent/router/route");
let settings: typeof import("../lib/agent/settings");
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let cards: typeof import("../components/agent/task-card-core");
let S: Seed;
const jobs: { name: string; data: unknown; opts?: { jobId?: string } }[] = [];

const routerCalls: string[] = [];
const ROUTER_ANSWERS: Record<string, unknown> = {
  "give me scheduled posts for brightpixl_studio": { objective: "retrieve_scheduled", kind: "request", action: "list", accounts: ["brightpixl_studio"], platforms: ["instagram"], statuses: ["scheduled"], allDates: true, confidence: 0.9 },
};

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, data: unknown, opts?: { jobId?: string }) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  scheduled = await import("../lib/agent/services/scheduled");
  resolver = await import("../lib/agent/accounts/resolver");
  resolverCore = await import("../lib/agent/accounts/resolver-core");
  pipeline = await import("../lib/agent/services/bulk-pipeline");
  router = await import("../lib/agent/router/route");
  settings = await import("../lib/agent/settings");
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  cards = await import("../components/agent/task-card-core");
  router.setRouterModel({
    complete: async ({ message }) => {
      routerCalls.push(message);
      return ROUTER_ANSWERS[message.trim().toLowerCase()] ?? null;
    },
  });
  S = await seedR1595(db as never, encrypt);
}, 60_000);
afterAll(async () => {
  router.setRouterModel(null);
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ctxOf = (ownerId: string, pick: string[] | null = null): ResolveContext => ({ ownerId, actorId: ownerId, scope: null, pick });
const whoOf = async (ownerId: string, pick: string[] | null = null) => ({ ownerId, scope: null, settings: await settings.getAgentSettings(ownerId), pick });
const state = (patch: Partial<TaskState>): TaskState => ({ v: 1, objective: null, turn: 1, updatedAt: new Date().toISOString(), ...patch });

/** Every page of a scheduled query, with the page sizes seen. */
async function pages(q: Parameters<typeof scheduled.scheduledTargets>[0]) {
  const sizes: number[] = [];
  const rows = [];
  let cursor: string | null = null;
  let first: Awaited<ReturnType<typeof scheduled.scheduledTargets>> | null = null;
  do {
    const p = await scheduled.scheduledTargets({ ...q, cursor });
    first ??= p;
    sizes.push(p.rows.length);
    rows.push(...p.rows);
    cursor = p.nextCursor;
  } while (cursor && sizes.length < 20);
  return { rows, sizes, first: first! };
}
const sortedByTime = (rows: { scheduledAt: string; targetId: string }[]) => rows.every((r, i) => i === 0 || rows[i - 1]!.scheduledAt < r.scheduledAt || (rows[i - 1]!.scheduledAt === r.scheduledAt && rows[i - 1]!.targetId < r.targetId));

async function grant(ownerId: string, accounts: string[]) {
  await db.agentSettings.update({ where: { ownerId }, data: { permissions: JSON.stringify({ accounts }) } });
}

describe("R1595 E2E: retrieval", () => {
  test("1. all scheduled posts: every granted destination, sorted, the held account counted, the unlinked one counted", async () => {
    const res = await resolver.resolveAccountsFor(await whoOf(S.u1.id), [{ kind: "all_connected" }]);
    const ready = resolverCore.readyIds(res);
    expect(ready.sort()).toEqual([...S.granted].sort());
    const { rows, first } = await pages({ ownerId: S.u1.id, scope: null, accountIds: ready });
    // R1595: brand_main has 7 caption fixtures + 5 + the half-published IG + the both-pending IG; brand_yt: the both-pending YT.
    expect(rows.length).toBe(15);
    expect(first.total).toBe(15);
    expect(sortedByTime(rows)).toBe(true);
    expect(first.restricted).toEqual([{ accountId: S.acc.curious.id, handle: expect.stringContaining("brightpixel_studio"), count: 45, platform: "instagram" }]);
    expect(first.unlinked).toBe(1);
    expect(new Set(rows.map((r) => r.targetId)).size).toBe(rows.length);
  });

  test("2. @brightpixel_studio: not allowed for the agent + grant_access; after the grant, 45 rows over two pages", async () => {
    const before = await resolver.resolveAccountsFor(await whoOf(S.u1.id), [{ kind: "handle", text: "@brightpixel_studio" }]);
    const hit = before.accounts.find((a) => a.id === S.acc.curious.id) ?? before.restricted?.find((a) => a.id === S.acc.curious.id);
    expect(hit?.state).toBe("agent_denied");
    expect(hit?.action).toBe("grant_access");
    expect(resolverCore.readyIds(before)).not.toContain(S.acc.curious.id);
    await grant(S.u1.id, [...S.granted, S.acc.curious.id]);
    try {
      const after = await resolver.resolveAccountsFor(await whoOf(S.u1.id), [{ kind: "handle", text: "@brightpixel_studio" }]);
      expect(resolverCore.readyIds(after)).toEqual([S.acc.curious.id]);
      const { rows, sizes, first } = await pages({ ownerId: S.u1.id, scope: null, accountIds: resolverCore.readyIds(after) });
      expect(sizes).toEqual([30, 15]);
      expect(first.total).toBe(45);
      expect(new Set(rows.map((r) => r.postId))).toEqual(new Set(S.curious.map((c) => c.post.id)));
      expect(sortedByTime(rows)).toBe(true);
      const all = await pages({ ownerId: S.u1.id, scope: null, accountIds: [...S.granted, S.acc.curious.id] });
      expect(all.rows.length).toBe(60);
      expect(all.sizes).toEqual([30, 30]);
      expect(all.first.restricted).toEqual([]);
    } finally {
      await grant(S.u1.id, S.granted);
    }
  });

  test("3. a typed typo still finds the account, and the router names retrieve_scheduled with no capability step", async () => {
    const res = await resolver.resolveAccountsFor(await whoOf(S.u1.id), [{ kind: "handle", text: "brightpixl_studio" }]);
    const hit = [...res.accounts, ...(res.restricted ?? []), ...(res.candidates ?? [])].find((a) => a.id === S.acc.curious.id);
    expect(hit).toBeDefined();
    expect(hit?.state).toBe("agent_denied");
    const rows = await resolver.accountRows({ ownerId: S.u1.id, scope: null });
    const routed = await router.routeTurn({ text: "Give me scheduled posts for brightpixl_studio", ctx: { open: null, lastOp: null, lastList: null }, state: null, rows, o: { tz: "UTC", now: new Date() }, ownerId: S.u1.id, mayUseModel: async () => true });
    expect(routed.plan?.objective).toBe("retrieve_scheduled");
    const refs = routed.plan?.route.patch.accountRefs ?? [];
    const typed = refs.flatMap((r) => (r.kind === "handle" ? [resolverCore.normHandle(r.text)] : []));
    expect(typed.some((h) => h === "brightpixel_studio" || h === "brightpixl_studio")).toBe(true);
    const steps = await db.agentStep.count({ where: { ownerId: S.u1.id } });
    expect(steps).toBe(0);
  });

  test("caption states: each placeholder fixture reads as its state; the valid caption reads ok", async () => {
    const { rows } = await pages({ ownerId: S.u1.id, scope: null, accountIds: [S.acc.brandMain.id] });
    for (const f of S.captions) {
      const row = rows.find((r) => r.postId === f.post.id);
      expect({ name: f.name, state: row?.caption.state }).toEqual({ name: f.name, state: f.state });
    }
    expect(CAPTION_FIXTURES.length).toBe(7);
  });

  test("12. cross-platform: the IG destination still waiting shows although YouTube already published", async () => {
    const { rows } = await pages({ ownerId: S.u1.id, scope: null, accountIds: S.granted });
    const mine = rows.filter((r) => r.postId === S.halfPublished.post.id);
    expect(mine.map((r) => r.platform)).toEqual(["instagram"]);
    const both = rows.filter((r) => r.postId === S.bothPending.post.id).map((r) => r.platform).sort();
    expect(both).toEqual(["instagram", "youtube"]);
    const yt = rows.find((r) => r.postId === S.bothPending.post.id && r.platform === "youtube");
    expect(yt?.caption.field).toBe("description");
    expect(yt?.caption.state).toBe("ok");
  });

  test("13. isolation: U2's account id and handle never reach U1's rows", async () => {
    const leak = await pages({ ownerId: S.u1.id, scope: null, accountIds: [S.acc.u2Ig.id] });
    expect(leak.rows).toEqual([]);
    expect(leak.first.total).toBe(0);
    const mixed = await pages({ ownerId: S.u1.id, scope: null, accountIds: [...S.granted, S.acc.u2Ig.id] });
    const u2Ids = new Set(S.u2Posts.map((p) => p.post.id));
    expect(mixed.rows.some((r) => u2Ids.has(r.postId))).toBe(false);
    expect(mixed.first.restricted.some((r) => r.accountId === S.acc.u2Ig.id)).toBe(false);
    const res = await resolver.resolveAccountsFor(await whoOf(S.u1.id), [{ kind: "handle", text: "other_brand" }]);
    expect([...res.accounts, ...(res.restricted ?? []), ...(res.candidates ?? [])].some((a) => a.id === S.acc.u2Ig.id)).toBe(false);
    expect(resolverCore.readyIds(res)).toEqual([]);
  });

  test("account states: disconnected says connect, a missing capability says grant_access, never 'not found'", async () => {
    const rows = await resolver.accountRows({ ownerId: S.u1.id, scope: null });
    const res = resolverCore.resolveRefs(rows, [{ kind: "handle", text: "juzt_x" }, { kind: "handle", text: "second_ig" }], {
      limits: (await settings.getAgentSettings(S.u1.id)).permissions,
      pick: null,
      missingOf: (a) => (a.id === S.acc.secondIg.id ? ["publish"] : []),
    });
    const all = [...res.accounts, ...(res.restricted ?? [])];
    expect(all.find((a) => a.id === S.acc.juzt.id)).toMatchObject({ state: "not_connected", action: "connect" });
    expect(all.find((a) => a.id === S.acc.secondIg.id)).toMatchObject({ state: "missing_permission", action: "grant_access", missing: ["publish"] });
    expect(resolverCore.readyIds(res)).toEqual([]);
  });
});

describe("R1595 E2E: bulk changes through the pipeline", () => {
  test("4. generate missing captions: only non-ok destinations change, the rest stay byte-identical; undo restores", async () => {
    const ids = S.captions.map((c) => c.post.id).concat(S.brandRest.map((b) => b.post.id));
    const snap = async () => db.postTarget.findMany({ where: { postId: { in: ids } }, select: { id: true, postId: true, caption: true, description: true, hashtags: true, post: { select: { scheduledAt: true, mediaId: true } } }, orderBy: { id: "asc" } });
    const before = await snap();
    const req = { ctx: ctxOf(S.u1.id), state: state({ objective: "generate_missing_captions", platforms: ["instagram"], accountRefs: [{ kind: "handle", text: "brand_main" }], operation: { kind: "generate_captions", onlyMissing: true } }), correlationId: "c-e2e-4", autopilot: false };
    const preview = await pipeline.bulkPipeline.preview(req);
    expect(preview.operationId).not.toBe("");
    expect(preview.needsApproval).toBe(true);
    expect(await snap()).toEqual(before);
    const verify = await pipeline.bulkPipeline.apply(req.ctx, preview.operationId, "c-e2e-4");
    expect(["done", "partial"]).toContain(verify.status);
    expect(verify.unintended).toEqual([]);
    const after = await snap();
    const byId = new Map(before.map((b) => [b.id, b]));
    const bad = new Set(S.captions.filter((c) => c.state !== "ok").map((c) => c.post.id));
    for (const a of after) {
      const b = byId.get(a.id)!;
      expect(a.post).toEqual(b.post);
      if (bad.has(a.postId) && S.captions.find((c) => c.post.id === a.postId)?.name !== "series") {
        expect(a.caption).not.toBe(b.caption);
        expect(a.caption?.startsWith("Written for instagram")).toBe(true);
      } else if (!bad.has(a.postId)) {
        expect(a.caption).toBe(b.caption);
      }
    }
    const series = after.find((a) => a.postId === S.captions.find((c) => c.name === "series")!.post.id)!;
    if (series.caption !== "Part 1 of 10") expect(series.caption).toContain("Part 1 of 10");
    expect(await db.agentOperation.count({ where: { ownerId: S.u1.id, id: preview.operationId } })).toBe(1);
    const posts = new Set(ids);
    expect(after.every((a) => posts.has(a.postId))).toBe(true);
    await pipeline.bulkPipeline.undo(req.ctx, preview.operationId, "c-e2e-4-undo");
    const undone = await snap();
    expect(undone.map((u) => [u.id, u.caption, u.description, u.hashtags])).toEqual(before.map((b) => [b.id, b.caption, b.description, b.hashtags]));
  }, 60_000);

  test("5. hashtags for IG reels: Instagram destinations only, one batch of GEN_MAX, YouTube and the captions stay; undo restores", async () => {
    const { GEN_MAX } = await import("../lib/agent/bulk");
    const ids = [...S.captions, ...S.brandRest, S.halfPublished, S.bothPending].map((x) => x.post.id);
    const snap = async () => db.postTarget.findMany({ where: { postId: { in: ids } }, select: { id: true, platform: true, platformStatus: true, caption: true, description: true, hashtags: true }, orderBy: { id: "asc" } });
    const before = await snap();
    const req = { ctx: ctxOf(S.u1.id), state: state({ objective: "generate_hashtags", contentType: "reel", platforms: ["instagram"], accountRefs: [{ kind: "handle", text: "brand_main" }], operation: { kind: "generate_hashtags", mode: "add" } }), correlationId: "c-e2e-5", autopilot: false };
    const preview = await pipeline.bulkPipeline.preview(req);
    expect(preview.operationId).not.toBe("");
    expect(preview.changes.length).toBeGreaterThan(0);
    expect(preview.changes.every((c) => c.field === "hashtags")).toBe(true);
    const verify = await pipeline.bulkPipeline.apply(req.ctx, preview.operationId, "c-e2e-5");
    expect(verify.unintended).toEqual([]);
    const after = await snap();
    const was = new Map(before.map((b) => [b.id, b]));
    const changed = after.filter((a) => a.hashtags !== was.get(a.id)!.hashtags);
    expect(changed.length).toBe(Math.min(GEN_MAX, after.filter((a) => a.platform === "instagram").length));
    expect(changed.every((a) => a.platform === "instagram" && a.hashtags!.includes("#written") && a.hashtags!.includes("#one"))).toBe(true);
    for (const a of after) expect([a.caption, a.description]).toEqual([was.get(a.id)!.caption, was.get(a.id)!.description]);
    expect(after.filter((a) => a.platform === "youtube").map((a) => a.hashtags)).toEqual(before.filter((b) => b.platform === "youtube").map((b) => b.hashtags));
    await pipeline.bulkPipeline.undo(req.ctx, preview.operationId, "c-e2e-5-undo");
    expect((await snap()).map((u) => u.hashtags)).toEqual(before.map((b) => b.hashtags));
  }, 60_000);

  test("7. 8 AM: the post moves, its publish job is queued again, undo puts the time back", async () => {
    const p = S.bothPending.post;
    const req = { ctx: ctxOf(S.u1.id), state: state({ objective: "reschedule", platforms: ["youtube"], accountRefs: [{ kind: "handle", text: "brand_yt" }], operation: { kind: "reschedule", time: "08:00" } }), correlationId: "c-e2e-7", autopilot: false };
    const preview = await pipeline.bulkPipeline.preview(req);
    expect(preview.operationId).not.toBe("");
    const moves = preview.changes.filter((c) => c.field === "scheduledAt");
    expect(moves.map((m) => m.postId)).toContain(p.id);
    expect((await db.post.findUnique({ where: { id: p.id } }))!.scheduledAt!.toISOString()).toBe(p.scheduledAt!.toISOString());
    const jobsBefore = jobs.length;
    const verify = await pipeline.bulkPipeline.apply(req.ctx, preview.operationId, "c-e2e-7");
    expect(verify.unintended).toEqual([]);
    expect(verify.queueSynced).toBe(true);
    const moved = (await db.post.findUnique({ where: { id: p.id } }))!.scheduledAt!;
    expect(moved.getUTCHours()).toBe(8);
    expect(moved.getUTCMinutes()).toBe(0);
    expect(jobs.slice(jobsBefore).some((j) => JSON.stringify(j.data).includes(p.id))).toBe(true);
    const igCaption = (await db.postTarget.findFirst({ where: { postId: p.id, platform: "instagram" } }))!.caption;
    expect(igCaption).toBe("Both still waiting.");
    await pipeline.bulkPipeline.undo(req.ctx, preview.operationId, "c-e2e-7-undo");
    expect((await db.post.findUnique({ where: { id: p.id } }))!.scheduledAt!.toISOString()).toBe(p.scheduledAt!.toISOString());
  }, 60_000);

  test("7b/11. blocked: a move on a disconnected or ungranted account changes nothing and says why (never 'none')", async () => {
    const snapBefore = await db.post.findMany({ where: { id: { in: S.curious.map((c) => c.post.id) } }, select: { id: true, scheduledAt: true }, orderBy: { id: "asc" } });
    const req = { ctx: ctxOf(S.u1.id), state: state({ objective: "reschedule", platforms: ["instagram"], accountRefs: [{ kind: "handle", text: "brightpixel_studio" }], operation: { kind: "reschedule", time: "08:00" } }), correlationId: "c-e2e-11", autopilot: false };
    const preview = await pipeline.bulkPipeline.preview(req);
    const blockedRows = preview.rows.filter((r) => r.result === "blocked");
    if (preview.operationId) {
      expect(preview.changes.filter((c) => S.curious.some((x) => x.post.id === c.postId))).toEqual([]);
      expect(blockedRows.every((r) => !!r.action)).toBe(true);
    } else {
      expect(preview.empty).not.toBeNull();
    }
    expect(await db.post.findMany({ where: { id: { in: S.curious.map((c) => c.post.id) } }, select: { id: true, scheduledAt: true }, orderBy: { id: "asc" } })).toEqual(snapBefore);
  }, 60_000);

  test("13b. isolation: U1's bulk change never touches U2's rows", async () => {
    const u2 = await db.postTarget.findMany({ where: { postId: { in: S.u2Posts.map((p) => p.post.id) } }, select: { id: true, caption: true, description: true, hashtags: true }, orderBy: { id: "asc" } });
    const req = { ctx: ctxOf(S.u1.id), state: state({ objective: "generate_missing_captions", platforms: ["instagram"], accountRefs: [{ kind: "handle", text: "other_brand" }], operation: { kind: "generate_captions", onlyMissing: true } }), correlationId: "c-e2e-13", autopilot: false };
    const preview = await pipeline.bulkPipeline.preview(req);
    const u2Ids = new Set(S.u2Posts.map((p) => p.post.id));
    expect(preview.changes.some((c) => u2Ids.has(c.postId))).toBe(false);
    expect(await db.postTarget.findMany({ where: { postId: { in: [...u2Ids] } }, select: { id: true, caption: true, description: true, hashtags: true }, orderBy: { id: "asc" } })).toEqual(u2);
  }, 60_000);
});

describe("R1595 E2E: through engine.sendMessage (router v2)", () => {
  type Session = import("../lib/auth").SessionUser;
  const send = (s: unknown, conversationId: string | null, text: string) => engine.sendMessage(s as Session, conversationId, { text, clientKey: `k-${Date.now()}-${Math.random().toString(36).slice(2)}` }, { budgetMs: 20_000 });
  const convOf = async (messageId: string) => (await db.agentMessage.findUniqueOrThrow({ where: { id: messageId } })).conversationId;
  const stateOf = async (conversationId: string) => JSON.parse((await db.agentConversation.findUniqueOrThrow({ where: { id: conversationId } })).taskState ?? "null") as TaskState | null;
  const monday = () => {
    const n = new Date();
    return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - ((n.getUTCDay() + 6) % 7) * DAY);
  };
  const u1 = () => ({ id: S.u1.id, role: "owner", scope: null, actor: null, timezone: "UTC" });

  test("3b. three turns narrow one retrieval: Instagram, then a typo'd handle; held on a card that asks for access; no run, no step", async () => {
    const t1 = await send(u1(), null, "Give me the scheduled posts");
    const conv = await convOf(t1.message.id);
    expect(t1.task?.action).toBe("list");
    expect(t1.task?.cards?.scheduled?.total).toBe(15);
    expect(t1.task?.cards?.scheduled?.restricted).toEqual([{ accountId: S.acc.curious.id, handle: "@brightpixel_studio", count: 45, platform: "instagram", reason: "not_allowed" }]);
    const t2 = await send(u1(), conv, "On Instagram");
    expect(t2.task?.cards?.scheduled?.rows.every((r) => r.platform === "instagram")).toBe(true);
    expect(t2.task?.cards?.scheduled?.total).toBe(14);
    const t3 = await send(u1(), conv, "On brightpixl_studio");
    // R1628: the list itself waits for the yes, on its own card.
    expect(t3.task).toMatchObject({ action: "list", status: "needs_permission", access: { op: "read", accounts: [{ id: S.acc.curious.id, state: "agent_denied" }] } });
    expect(t3.reply?.data?.accounts).toEqual([expect.objectContaining({ id: S.acc.curious.id, state: "agent_denied", action: "grant_access", matchedFrom: "brightpixl_studio" })]);
    const st = (await stateOf(conv))!;
    expect(st.objective).toBe("retrieve_scheduled");
    expect(st.platforms).toEqual(["instagram"]);
    // R1628: a held request keeps the account's real name, as one that runs already did (applyResolution).
    expect(st.accountRefs).toEqual([{ kind: "handle", text: "brightpixel_studio" }]);
    expect(st.turn).toBe(3);
    expect(await db.agentRun.count({ where: { ownerId: S.u1.id } })).toBe(0);
    expect(await db.agentStep.count({ where: { ownerId: S.u1.id } })).toBe(0);
    expect(routerCalls).not.toContain("On brightpixl_studio");
  }, 60_000);

  test("Show more: after the grant the card holds 30 of 45; the real page route gives the other 15; another owner gets 404", async () => {
    await grant(S.u1.id, [...S.granted, S.acc.curious.id]);
    try {
      const r = await send(u1(), null, "Give me the scheduled posts on brightpixel_studio");
      const card = r.task!.cards!.scheduled!;
      expect([card.rows.length, card.total, !!card.nextCursor]).toEqual([30, 45, true]);
      expect(cards.showMoreLabel(card)).not.toBeNull();
      const { page } = await tasks.taskScheduledPage(u1() as never, r.task!.id, card.nextCursor);
      expect(page.rows.length).toBe(15);
      expect(page.nextCursor).toBeNull();
      const merged = cards.mergePage(card, page);
      expect(new Set(merged.rows.map((x) => x.postId))).toEqual(new Set(S.curious.map((c) => c.post.id)));
      expect(cards.showMoreLabel(merged)).toBeNull();
      const other = { id: S.u2.id, role: "owner", scope: null, actor: null, timezone: "UTC" };
      const err = await tasks.taskScheduledPage(other as never, r.task!.id, card.nextCursor).catch((e: { status?: number }) => e);
      expect((err as { status?: number }).status).toBe(404);
    } finally {
      await grant(S.u1.id, S.granted);
    }
  }, 60_000);

  test("logs: a v2 turn writes route and outcome rows under the task's correlation id, with no caption words", async () => {
    const r = await send(u1(), null, "Give me the scheduled posts");
    const cid = (await db.agentTask.findUniqueOrThrow({ where: { id: r.task!.id } })).correlationId!;
    expect(cid).toBeTruthy();
    const rows = await db.agentEvent.findMany({ where: { ownerId: S.u1.id, correlationId: cid }, orderBy: { createdAt: "asc" } });
    const types = rows.map((x) => x.type);
    for (const t of ["v2.route", "v2.resolve", "v2.service", "v2.state", "v2.outcome"]) expect(types).toContain(t);
    for (const x of rows) expect(JSON.parse(x.data ?? "{}").cid).toBe(cid);
    const all = JSON.stringify(rows.map((x) => [x.summary, x.data]));
    for (const words of ["Three things I learned", "Caption 1", "with real words", "Still waiting on Instagram", "Both still waiting"]) expect(all).not.toContain(words);
    expect(r.task!.cards?.diagnostics?.correlationId).toBe(cid);
  }, 60_000);

  test("6. CTA next week: asked for the words, then added once to next week's destinations only; undo restores", async () => {
    const c = await smallCreator(db as never, encrypt, "Cta");
    const m = monday();
    const inside = [];
    const outside = [];
    for (let i = 0; i < 3; i++) inside.push(await c.post(new Date(m.getTime() + (7 + i) * DAY + 10 * HOUR)));
    for (let i = 0; i < 2; i++) outside.push(await c.post(new Date(m.getTime() + (14 + i) * DAY + 10 * HOUR)));
    const ids = [...inside, ...outside].map((p) => p.id);
    const snap = () => db.postTarget.findMany({ where: { postId: { in: ids } }, select: { id: true, postId: true, caption: true, description: true, hashtags: true, post: { select: { scheduledAt: true } } }, orderBy: { id: "asc" } });
    const before = await snap();
    const ask = await send(c.session, null, "Add a website CTA to the captions of my scheduled posts next week");
    expect(ask.task?.status).toBe("awaiting_clarification");
    const conv = await convOf(ask.message.id);
    expect(await snap()).toEqual(before);
    const CTA = "Shop the look at example.com";
    const preview = await send(c.session, conv, CTA);
    expect(preview.task?.status).toBe("awaiting_approval");
    expect(await snap()).toEqual(before);
    const done = await send(c.session, conv, "yes");
    expect(done.task?.operation?.status ?? (await db.agentOperation.findFirstOrThrow({ where: { ownerId: c.user.id } })).status).toMatch(/completed|partial/);
    const after = await snap();
    const was = new Map(before.map((b) => [b.id, b]));
    const inIds = new Set(inside.map((p) => p.id));
    for (const a of after) {
      const b = was.get(a.id)!;
      const field = a.caption !== null ? "caption" : "description";
      const n = (a[field] ?? "").split(CTA).length - 1;
      expect({ post: a.postId, n }).toEqual({ post: a.postId, n: inIds.has(a.postId) && b[field] ? 1 : 0 });
      expect(a.post).toEqual(b.post);
      expect(a.hashtags).toBe(b.hashtags);
    }
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(1);
    await send(c.session, conv, "undo");
    expect((await snap()).map((x) => [x.caption, x.description])).toEqual(before.map((x) => [x.caption, x.description]));
  }, 90_000);

  // The clock is fixed (a few days ahead, so the database's own timestamps stay behind it), once before and once
  // after 08:00 UTC: after it, today's 08:00 is gone and the first reel goes to tomorrow at 08:00, never 12:00 today.
  for (const [label, at, firstDay] of [["before 08:00", 7 * HOUR, 0], ["after 08:00", 8.5 * HOUR, 1]] as const) {
    test(`8. spread (${label} UTC): one reel per day at 08:00 after the yes, nothing else moves; the publish jobs follow`, async () => {
      const today = Math.floor(Date.now() / DAY) * DAY + 3 * DAY;
      setSystemTime(new Date(today + at));
      try {
        const c = await smallCreator(db as never, encrypt, `Spread ${firstDay}`);
        const base = new Date(today + at + 2 * DAY);
        const ps = [];
        for (let i = 0; i < 4; i++) ps.push(await c.post(new Date(base.getTime() + i * HOUR)));
        const preview = await send(c.session, null, "Spread my scheduled reels to one per day at 8 AM");
        expect(preview.task?.status).toBe("awaiting_approval");
        expect(preview.task?.action).toBe("redistribute");
        const conv = await convOf(preview.message.id);
        const times = async () => (await db.post.findMany({ where: { id: { in: ps.map((p) => p.id) } }, select: { id: true, scheduledAt: true } })).map((p) => p.scheduledAt!);
        expect((await times()).map((t) => t.toISOString()).sort()).toEqual(ps.map((p) => p.scheduledAt!.toISOString()).sort());
        const jobsBefore = jobs.length;
        await send(c.session, conv, "yes");
        const after = (await times()).map((t) => t.toISOString()).sort();
        expect(after).toEqual([0, 1, 2, 3].map((d) => new Date(today + (firstDay + d) * DAY + 8 * HOUR).toISOString()));
        const words = await db.postTarget.findMany({ where: { postId: { in: ps.map((p) => p.id) } }, select: { caption: true, description: true } });
        expect(words.every((w) => /^Words of clip \d+\.$/.test(w.caption ?? w.description ?? ""))).toBe(true);
        expect(jobs.slice(jobsBefore).filter((j) => ps.some((p) => JSON.stringify(j.data).includes(p.id))).length).toBeGreaterThanOrEqual(4);
      } finally {
        setSystemTime();
      }
    }, 90_000);
  }

  test("9. same-day check: an answer about clashes, no operation, nothing moved", async () => {
    const c = await smallCreator(db as never, encrypt, "Same");
    const at = new Date(Date.now() + 3 * DAY);
    const ps = [await c.post(at, { only: "instagram" }), await c.post(new Date(at.getTime() + HOUR), { only: "instagram" })];
    const before = await db.post.findMany({ where: { id: { in: ps.map((p) => p.id) } }, select: { id: true, scheduledAt: true, targets: { select: { caption: true } } }, orderBy: { id: "asc" } });
    const r = await send(c.session, null, "Do I have two posts scheduled on the same day?");
    expect(r.task?.action).toBe("check_schedule");
    expect(r.task?.status).toBe("completed");
    expect(r.task?.operation ?? null).toBeNull();
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
    expect(await db.post.findMany({ where: { id: { in: ps.map((p) => p.id) } }, select: { id: true, scheduledAt: true, targets: { select: { caption: true } } }, orderBy: { id: "asc" } })).toEqual(before);
  }, 60_000);

  test("10. underperforming: a read-only answer, no operation, no run, nothing changed", async () => {
    const c = await smallCreator(db as never, encrypt, "Perf");
    const ps = [await c.post(new Date(Date.now() - 5 * DAY), { status: "published" }), await c.post(new Date(Date.now() - 4 * DAY), { status: "published" }), await c.post(new Date(Date.now() + DAY))];
    const snapOf = () => db.post.findMany({ where: { id: { in: ps.map((p) => p.id) } }, select: { id: true, status: true, scheduledAt: true, targets: { select: { caption: true, description: true, hashtags: true, platformStatus: true } } }, orderBy: { id: "asc" } });
    const before = await snapOf();
    const r = await send(c.session, null, "Which of my posts are underperforming?");
    expect(r.reply?.text.length).toBeGreaterThan(0);
    expect(r.task?.operation ?? null).toBeNull();
    expect(r.run).toBeNull();
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
    expect(await snapOf()).toEqual(before);
  }, 60_000);

  test("14. a write that fails is not repeated: a hand edit after the preview is kept, a second yes applies nothing", async () => {
    const c = await smallCreator(db as never, encrypt, "Eval");
    const ps = [await c.post(new Date(Date.now() + 2 * DAY), { only: "instagram" }), await c.post(new Date(Date.now() + 2 * DAY + HOUR), { only: "instagram" })];
    const preview = await send(c.session, null, 'Add "Link in bio" at the end of the captions of all my scheduled posts on all dates');
    expect(preview.task?.status).toBe("awaiting_approval");
    const conv = await convOf(preview.message.id);
    const HAND = "The creator rewrote this by hand.";
    await db.postTarget.updateMany({ where: { postId: ps[0]!.id }, data: { caption: HAND } });
    await send(c.session, conv, "yes");
    const op = await db.agentOperation.findFirstOrThrow({ where: { ownerId: c.user.id } });
    const rowsAfterFirst = await db.agentOperationChange.findMany({ where: { operationId: op.id }, select: { id: true, status: true, postId: true }, orderBy: { idx: "asc" } });
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: ps[0]!.id } })).caption).toBe(HAND);
    const second = (await db.postTarget.findFirstOrThrow({ where: { postId: ps[1]!.id } })).caption!;
    expect(second.startsWith("Words of clip")).toBe(true);
    expect(second.split("Link in bio").length - 1).toBe(1);
    expect(rowsAfterFirst.find((x) => x.postId === ps[0]!.id)?.status).not.toBe("applied");
    await send(c.session, conv, "yes");
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(1);
    expect(await db.agentOperationChange.findMany({ where: { operationId: op.id }, select: { id: true, status: true, postId: true }, orderBy: { idx: "asc" } })).toEqual(rowsAfterFirst);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: ps[0]!.id } })).caption).toBe(HAND);
  }, 90_000);
});
