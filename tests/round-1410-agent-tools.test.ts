/**
 * R1410: the agent's content, publishing and analytics tools against the test database. Publishing never acts
 * without ctx.approved and acts only on the approved payload; status never calls a failed or practice target live.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

const jar = new Map<string, string>();
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined), getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

type Ctx = import("../lib/agent/types").ToolCtx;
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: { name: string; data: Record<string, unknown> }[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let registry: typeof import("../lib/agent/registry");
let core: typeof import("../lib/agent/tools/publishing-core");
let types: typeof import("../lib/agent/types");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Record<string, unknown>) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  registry = await import("../lib/agent/registry");
  core = await import("../lib/agent/tools/publishing-core");
  types = await import("../lib/agent/types");
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
});

const DAY = 86_400_000;
let n = 0;
const tag = () => `${Date.now()}-${++n}`;

async function person(platforms: string[] = ["instagram", "youtube"]) {
  const t = tag();
  const user = await db.user.create({ data: { name: `A${t}`, email: `r1410-${t}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
  const plan = await db.plan.create({ data: { slug: `r1410-${t}`, name: "Creator", priceMinor: 100, state: "hidden" } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1410/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const accounts: Record<string, { id: string }> = {};
  for (const platform of platforms) accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  return { user, media, accounts };
}

function ctxFor(ownerId: string, over: Partial<Ctx> = {}): Ctx {
  return {
    ownerId,
    actorId: ownerId,
    scope: null,
    tz: "Asia/Kolkata",
    now: new Date(),
    runId: "",
    stepId: `step${tag().replace(/-/g, "")}`,
    idemKey: "k",
    settings: { enabled: true, replyMode: "approval", permissions: { ...types.DEFAULT_PERMISSIONS }, hours: null, maxActionsDay: 50, maxRepliesDay: 50, stoppedAt: null, stopReason: null },
    deps: {},
    log: async () => {},
    ...over,
  };
}

const tool = (name: Parameters<typeof registry.getTool>[0]) => {
  const t = registry.getTool(name);
  if (!t) throw new Error(`missing tool ${name}`);
  return t;
};

const CAPTIONS = { core: "Sunrise on the hill", items: [{ platform: "instagram", caption: "Sunrise on the hill, worth the 5am alarm", hashtags: "#sunrise #hike" }, { platform: "youtube", title: "Sunrise hike", caption: "", description: "Worth the 5am alarm", hashtags: "#shorts" }] };

async function draft(p: Awaited<ReturnType<typeof person>>) {
  const ctx = ctxFor(p.user.id, { deps: { captions: CAPTIONS } });
  const r = await tool("create_post_draft").run(ctx, { mediaId: p.media.id, platforms: ["instagram", "youtube"] });
  expect(r.outcome).toBe("ok");
  return { ctx, postId: (r.output as { postId: string }).postId, result: r };
}

describe("registry", () => {
  test("every non-community, non-workflow tool name resolves; plannerTools has no workflow tools; toolsDoc lists inputs", () => {
    const community = new Set(["retrieve_comments", "retrieve_inbox_messages", "classify_message", "retrieve_conversation_context", "generate_reply", "validate_reply", "send_approved_reply", "mark_conversation_status", "escalate_conversation", "monitor_comments"]);
    const workflow = new Set(["request_user_approval", "send_notification", "create_audit_event"]);
    for (const name of types.TOOL_NAMES) if (!community.has(name) && !workflow.has(name)) expect(registry.getTool(name)?.name).toBe(name);
    expect(registry.getTool("delete_everything" as never)).toBeNull();
    expect(registry.plannerTools().some((t) => t.category === "workflow")).toBe(false);
    const names = registry.listTools().map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    const doc = registry.toolsDoc(registry.plannerTools());
    expect(doc).toContain("- create_post_draft { mediaId: string, platforms: instagram|youtube|x|tiktok|threads|facebook|linkedin[]");
    expect(doc).toContain("schedule_post { postId?: string, when?: string } [asks the creator to approve first]");
    // Community replies follow the reply mode (settings); every publishing action always asks.
    for (const t of registry.listTools()) if (t.sideEffect === "external" && t.category !== "community") expect(t.approval).toBe("always");
  });
});

describe("content tools", () => {
  test("video analysis asks the open tab for frames, and reuses a stored analysis", async () => {
    const p = await person();
    const r = await tool("analyze_uploaded_video").run(ctxFor(p.user.id), { mediaId: p.media.id });
    expect(r.outcome).toBe("needs_client");
    expect(r.output).toEqual({ mediaId: p.media.id, needsClient: { kind: "frames", mediaId: p.media.id } });
    await db.media.update({ where: { id: p.media.id }, data: { analysis: JSON.stringify({ story: "A sunrise hike", seen: "a hill", model: "agent", at: new Date().toISOString() }) } });
    const again = await tool("analyze_uploaded_video").run(ctxFor(p.user.id), { mediaId: p.media.id });
    expect(again).toMatchObject({ outcome: "ok", output: { story: "A sunrise hike", seen: "a hill", reused: true } });
  });

  test("someone else's file is not found", async () => {
    const a = await person();
    const b = await person();
    const r = await tool("analyze_uploaded_video").run(ctxFor(a.user.id), { mediaId: b.media.id });
    expect(r.outcome).toBe("failed");
  });

  test("subtitles and thumbnails are honestly not supported, with a link", async () => {
    const p = await person();
    const s = await tool("generate_subtitles").run(ctxFor(p.user.id), { mediaId: p.media.id });
    expect(s).toMatchObject({ outcome: "not_supported", output: { link: `/create?media=${p.media.id}` } });
    expect((await tool("generate_thumbnail").run(ctxFor(p.user.id), {})).outcome).toBe("not_supported");
  });

  test("hashtags come from the captions with no model call", async () => {
    const p = await person();
    const r = await tool("generate_hashtags").run(ctxFor(p.user.id, { deps: { captions: CAPTIONS } }), {});
    expect(r).toMatchObject({ outcome: "ok", output: { byPlatform: { instagram: "#sunrise #hike", youtube: "#shorts" } } });
  });

  test("hooks need a story first", async () => {
    const p = await person();
    const r = await tool("generate_hook").run(ctxFor(p.user.id), {});
    expect(r.outcome).toBe("needs_info");
  });
});

describe("analyze_uploaded_image reads the photo on the server (QA photo flow)", () => {
  const realFetch = globalThis.fetch;
  let envMod: typeof import("../lib/env");
  let storage: typeof import("../lib/storage").storage;
  let saved: { g: string; k: string };
  let sent: { url: string; body: any }[] = [];
  let answer: string | null = null;

  beforeAll(async () => {
    envMod = await import("../lib/env");
    ({ storage } = await import("../lib/storage"));
    saved = { g: envMod.env.GEMINI_API_KEY, k: envMod.env.KIMI_API_KEY };
    (envMod.env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
    (envMod.env as { KIMI_API_KEY: string }).KIMI_API_KEY = "";
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (!u.includes("generativelanguage") && !u.includes("moonshot")) return realFetch(url, init);
      sent.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
      if (u.includes("moonshot") || answer === null) return new Response("nope", { status: 500 });
      const data = { candidates: [{ content: { parts: [{ text: answer }] } }] };
      return new Response(`data: ${JSON.stringify(data)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    (envMod.env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.g;
    (envMod.env as { KIMI_API_KEY: string }).KIMI_API_KEY = saved.k;
  });

  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.alloc(64, 7), Buffer.from([0xff, 0xd9])]);

  async function photo(userId: string, body: Buffer, mimeType = "image/jpeg", size = body.length) {
    const key = `r1410/${tag()}.jpg`;
    await storage.put(key, body, mimeType);
    return db.media.create({ data: { userId, originalFilename: "mug.jpg", storageKey: key, mimeType, size, width: 1080, height: 1350, status: "ready" } });
  }

  test("a JPEG with no stored analysis is read on the server, sent to the model and stored; no tab needed", async () => {
    const p = await person();
    const m = await photo(p.user.id, JPEG);
    sent = [];
    answer = JSON.stringify({ caption: "My new handmade mug, fresh out of the kiln", hashtags: "#pottery #handmade", alts: ["A blue handmade mug on a wooden table"] });
    const r = await tool("analyze_uploaded_image").run(ctxFor(p.user.id), { mediaId: m.id });
    expect(r.outcome).toBe("ok");
    expect(r.output).toMatchObject({ mediaId: m.id, story: "My new handmade mug, fresh out of the kiln", seen: "A blue handmade mug on a wooden table", reused: false });
    const parts = sent[0].body.contents[0].parts as { inline_data?: { mime_type: string; data: string } }[];
    expect(parts.find((x) => x.inline_data)?.inline_data).toEqual({ mime_type: "image/jpeg", data: JPEG.toString("base64") });
    const stored = JSON.parse((await db.media.findUniqueOrThrow({ where: { id: m.id } })).analysis!);
    expect(stored).toMatchObject({ story: "My new handmade mug, fresh out of the kiln", seen: "A blue handmade mug on a wooden table" });
    await storage.remove(m.storageKey);
  });

  test("never needs_client for a photo: model down, PNG, oversized or not really a JPEG fail plainly and ask", async () => {
    const p = await person();
    const run = (id: string) => tool("analyze_uploaded_image").run(ctxFor(p.user.id), { mediaId: id });
    answer = null;
    const jpg = await photo(p.user.id, JPEG);
    const png = await photo(p.user.id, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]), "image/png");
    const big = await photo(p.user.id, JPEG, "image/jpeg", 13 * 1024 * 1024);
    const fake = await photo(p.user.id, Buffer.from("not a jpeg at all, just text"));
    for (const m of [jpg, png, big, fake]) {
      const r = await run(m.id);
      expect(r.outcome).toBe("failed");
      expect(r.message).toMatch(/Tell me what (it|the photo) shows/);
      expect((await db.media.findUniqueOrThrow({ where: { id: m.id } })).analysis).toBeNull();
      await storage.remove(m.storageKey);
    }
    expect((await run(png.id)).message).toContain("JPEG");
    expect((await run(big.id)).message).toContain("too large");
  });

  test("someone else's photo is not read", async () => {
    const a = await person();
    const b = await person();
    const m = await photo(b.user.id, JPEG);
    sent = [];
    const r = await tool("analyze_uploaded_image").run(ctxFor(a.user.id), { mediaId: m.id });
    expect(r.outcome).toBe("failed");
    expect(sent.length).toBe(0);
    await storage.remove(m.storageKey);
  });

  test("with no analysis and no model, the caption step still writes from the creator's words with the built-in writer", async () => {
    const p = await person();
    answer = null;
    const r = await tool("generate_caption").run(ctxFor(p.user.id), { platforms: ["instagram"], text: "A short caption about my new handmade mug" });
    expect(r.outcome).toBe("ok");
    expect(r.output).toMatchObject({ source: "offline" });
    const none = await tool("generate_caption").run(ctxFor(p.user.id), { platforms: ["instagram"] });
    expect(none.outcome).toBe("needs_info");
    expect(none.question).toBeTruthy();
  });
});

describe("publishing tools", () => {
  test("create_post_draft saves the captions per platform on the creator's accounts, practice flagged, once per step", async () => {
    const p = await person();
    const { ctx, postId, result } = await draft(p);
    expect(result.output).toMatchObject({ practice: ["instagram", "youtube"], link: `/create?post=${postId}` });
    expect(result.message).toContain("practice");
    const post = await db.post.findUniqueOrThrow({ where: { id: postId }, include: { targets: true } });
    expect(post.status).toBe("draft");
    expect(post.clientKey).toBe(`agent_${ctx.stepId}`);
    const ig = post.targets.find((t) => t.platform === "instagram")!;
    expect(ig).toMatchObject({ caption: "Sunrise on the hill, worth the 5am alarm", hashtags: "#sunrise #hike", socialAccountId: p.accounts.instagram.id });
    const again = await tool("create_post_draft").run(ctx, { mediaId: p.media.id, platforms: ["instagram", "youtube"] });
    expect((again.output as { postId: string }).postId).toBe(postId);
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(1);
  });

  test("drafts off in settings: the tool says so", async () => {
    const p = await person();
    const ctx = ctxFor(p.user.id);
    ctx.settings.permissions.drafts = false;
    expect(await tool("create_post_draft").available(ctx)).toMatchObject({ ok: false, outcome: "permission_required" });
  });

  test("schedule_post: without approval it only asks, with the exact stored captions, media and time", async () => {
    const p = await person();
    const { ctx, postId } = await draft(p);
    const when = new Date(Date.now() + 3 * 3600_000);
    when.setUTCSeconds(0, 0);
    jobs = [];
    const r = await tool("schedule_post").run({ ...ctx, deps: { draft: { postId } } }, { when: when.toISOString() });
    expect(r.outcome).toBe("needs_approval");
    expect(r.approval).toMatchObject({ kind: "schedule", risk: "high" });
    const payload = r.approval!.payload as import("../lib/agent/tools/publishing-core").PostActionPayload;
    expect(payload).toMatchObject({ postId, mode: "schedule", when: when.toISOString(), mediaIds: [p.media.id] });
    expect(payload.targets.map((t) => [t.platform, t.caption, t.practice])).toEqual([
      ["instagram", "Sunrise on the hill, worth the 5am alarm", true],
      ["youtube", null, true],
    ]);
    expect(r.approval!.summary).toContain("(practice)");
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).status).toBe("draft");
    expect(jobs.length).toBe(0);
  });

  test("schedule_post with approval: a tampered or stale payload sends nothing; the approved one books once", async () => {
    const p = await person();
    const { ctx, postId } = await draft(p);
    const when = new Date(Date.now() + 3 * 3600_000).toISOString();
    const t = tool("schedule_post");
    const c = { ...ctx, deps: { draft: { postId } } };
    const asked = await t.run(c, { when });
    const payload = asked.approval!.payload as import("../lib/agent/tools/publishing-core").PostActionPayload;
    const tampered = { ...payload, targets: payload.targets.map((x) => ({ ...x, caption: "Buy now!!!" })) };
    const bad = await t.run({ ...c, approved: { approvalId: `ap${tag()}`.replace(/-/g, ""), version: 1, payload: tampered } }, { when });
    expect(bad.outcome).toBe("failed");
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).status).toBe("draft");
    // current() rebuilds from the DB: equal to what was asked.
    const cur = await t.current!(c, { when }, { kind: "schedule", accountId: null, platform: null, payload });
    expect(core.samePayload(cur!.payload, payload)).toBe(true);
    const approvalId = `ap${tag()}`.replace(/-/g, "");
    const ok = await t.run({ ...c, approved: { approvalId, version: 1, payload } }, { when });
    expect(ok.outcome).toBe("ok");
    expect(ok.message).toContain("Not sent yet");
    const post = await db.post.findUniqueOrThrow({ where: { id: postId } });
    expect(post.status).toBe("scheduled");
    expect(post.scheduledAt?.toISOString()).toBe(when);
    const twice = await t.run({ ...c, approved: { approvalId, version: 1, payload } }, { when });
    expect(twice.message).toContain("Already booked");
  });

  test("publish_approved_post never sends without ctx.approved", async () => {
    const p = await person();
    const { ctx, postId } = await draft(p);
    jobs = [];
    const r = await tool("publish_approved_post").run({ ...ctx, deps: { draft: { postId } } }, {});
    expect(r.outcome).toBe("needs_approval");
    expect(r.approval?.kind).toBe("publish");
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).status).toBe("draft");
    expect(jobs.length).toBe(0);
  });

  test("edit: only the text fields are taken from the browser; accounts, targets, media and time come from the DB", async () => {
    const p = await person();
    const other = await person();
    const { ctx, postId } = await draft(p);
    const when = new Date(Date.now() + 3 * 3600_000).toISOString();
    const t = tool("schedule_post");
    const c = { ...ctx, deps: { draft: { postId } } };
    const asked = await t.run(c, { when });
    const changes = {
      postId: "someone_else",
      when: new Date(Date.now() + 99 * DAY).toISOString(),
      mediaIds: [other.media.id],
      targets: [
        { platform: "instagram", caption: "Edited by me", accountId: other.accounts.instagram.id },
        { platform: "x", caption: "sneak in a new platform" },
      ],
    };
    const r = await t.edit!(c, { when }, { payload: asked.approval!.payload }, changes);
    expect(r.outcome).toBe("needs_approval");
    const payload = r.approval!.payload as import("../lib/agent/tools/publishing-core").PostActionPayload;
    expect(payload).toMatchObject({ postId, when, mediaIds: [p.media.id] });
    expect(payload.targets.map((x) => x.platform)).toEqual(["instagram", "youtube"]);
    expect(payload.targets[0]).toMatchObject({ caption: "Edited by me", accountId: p.accounts.instagram.id });
    const ig = await db.postTarget.findFirstOrThrow({ where: { postId, platform: "instagram" } });
    expect(ig).toMatchObject({ caption: "Edited by me", socialAccountId: p.accounts.instagram.id });
  });

  test("get_post_status: waits while booked or sending; failed and practice are never called published", async () => {
    const p = await person();
    const { ctx, postId } = await draft(p);
    const c = { ...ctx, deps: { launch: { postId } } };
    const st = tool("get_post_status");
    await db.post.update({ where: { id: postId }, data: { status: "publishing" } });
    await db.postTarget.updateMany({ where: { postId }, data: { platformStatus: "uploading" } });
    expect((await st.run(c, {})).outcome).toBe("waiting");
    await db.post.update({ where: { id: postId }, data: { status: "partial" } });
    await db.postTarget.updateMany({ where: { postId, platform: "instagram" }, data: { platformStatus: "published", practice: true, platformUrl: "https://example.invalid/p/1" } });
    await db.postTarget.updateMany({ where: { postId, platform: "youtube" }, data: { platformStatus: "failed", errorCode: "UNKNOWN" } });
    const r = await st.run(c, {});
    const out = r.output as import("../lib/agent/tools/publishing-core").StatusReport["output"];
    expect(out.live).toBe(0);
    expect(out.targets.map((x) => x.state).sort()).toEqual(["failed", "practice"]);
    expect(r.outcome).toBe("failed");
    expect(r.message).not.toMatch(/: live/);
    expect(r.message).toContain("Nothing was posted for real");
  });

  test("list_connected_accounts marks practice accounts and honours the settings' account list", async () => {
    const p = await person();
    const ctx = ctxFor(p.user.id);
    ctx.settings.permissions.accounts = [p.accounts.youtube.id];
    const r = await tool("list_connected_accounts").run(ctx, {});
    expect(r.outcome).toBe("ok");
    expect((r.output as { accounts: { platform: string; practice: boolean }[] }).accounts).toEqual([expect.objectContaining({ platform: "youtube", practice: true })]);
    expect(r.message).toContain("(practice)");
  });

  test("list_connected_accounts prints each handle with one @ and a spaced name with none (R1197)", async () => {
    const p = await person();
    await db.socialAccount.update({ where: { id: p.accounts.instagram.id }, data: { username: "@maya.makes" } });
    await db.socialAccount.update({ where: { id: p.accounts.youtube.id }, data: { username: "Maya Makes Things" } });
    const r = await tool("list_connected_accounts").run(ctxFor(p.user.id), {});
    expect(r.outcome).toBe("ok");
    expect(r.message).toContain("Instagram @maya.makes");
    expect(r.message).toContain("YouTube Maya Makes Things");
    expect(r.message).not.toContain("@@");
    expect(r.message).not.toContain("@Maya");
  });

  test("cancel_scheduled_post takes a booked post back to a draft", async () => {
    const p = await person();
    const { ctx, postId } = await draft(p);
    const when = new Date(Date.now() + 3 * 3600_000).toISOString();
    const c = { ...ctx, deps: { draft: { postId } } };
    const asked = await tool("schedule_post").run(c, { when });
    await tool("schedule_post").run({ ...c, approved: { approvalId: `ap${tag()}`.replace(/-/g, ""), version: 1, payload: asked.approval!.payload } }, { when });
    const r = await tool("cancel_scheduled_post").run(c, {});
    expect(r).toMatchObject({ outcome: "ok", output: { unscheduled: true } });
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).status).toBe("draft");
  });
});

describe("launch claim (verifier F1)", () => {
  const PENDING = "pending";
  const keyFor = (ownerId: string, approvalId: string) => `idem:${ownerId}:agent-launch:${approvalId}`.slice(0, 190);

  async function asked() {
    const p = await person();
    const { ctx, postId } = await draft(p);
    const when = new Date(Date.now() + 3 * 3600_000).toISOString();
    const c = { ...ctx, deps: { draft: { postId } } };
    const r = await tool("schedule_post").run(c, { when });
    const approvalId = `ap${tag()}`.replace(/-/g, "");
    return { p, c, postId, when, approvalId, key: keyFor(p.user.id, approvalId), approved: { approvalId, version: 1, payload: r.approval!.payload } };
  }

  test("a fresh pending claim waits and sends nothing", async () => {
    const a = await asked();
    await db.setting.create({ data: { key: a.key, value: PENDING } });
    jobs = [];
    const r = await tool("schedule_post").run({ ...a.c, approved: a.approved }, { when: a.when });
    expect(r.outcome).toBe("waiting");
    expect((await db.post.findUniqueOrThrow({ where: { id: a.postId } })).status).toBe("draft");
    expect((await db.setting.findUniqueOrThrow({ where: { key: a.key } })).value).toBe(PENDING);
    expect(jobs.length).toBe(0);
  });

  test("a pending claim younger than the stale window (still above the lease) is not taken over", async () => {
    const a = await asked();
    const { CLAIM_STALE_MS } = await import("../lib/agent/tools/publishing");
    const { LEASE_MS } = await import("../lib/agent/state-core");
    expect(CLAIM_STALE_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(CLAIM_STALE_MS).toBeGreaterThan(LEASE_MS);
    await db.setting.create({ data: { key: a.key, value: PENDING } });
    await db.setting.update({ where: { key: a.key }, data: { updatedAt: new Date(Date.now() - (CLAIM_STALE_MS - 60_000)) } });
    jobs = [];
    const r = await tool("schedule_post").run({ ...a.c, approved: a.approved }, { when: a.when });
    expect(r.outcome).toBe("waiting");
    expect((await db.post.findUniqueOrThrow({ where: { id: a.postId } })).status).toBe("draft");
    expect((await db.setting.findUniqueOrThrow({ where: { key: a.key } })).value).toBe(PENDING);
    expect(jobs.length).toBe(0);
  });

  test("a stale pending claim (older than the window) is taken over once and the post is booked", async () => {
    const a = await asked();
    const { CLAIM_STALE_MS } = await import("../lib/agent/tools/publishing");
    await db.setting.create({ data: { key: a.key, value: PENDING } });
    await db.setting.update({ where: { key: a.key }, data: { updatedAt: new Date(Date.now() - CLAIM_STALE_MS - 60_000) } });
    expect(Date.now() - (await db.setting.findUniqueOrThrow({ where: { key: a.key } })).updatedAt.getTime()).toBeGreaterThan(CLAIM_STALE_MS);
    const r = await tool("schedule_post").run({ ...a.c, approved: a.approved }, { when: a.when });
    expect(r.outcome).toBe("ok");
    const post = await db.post.findUniqueOrThrow({ where: { id: a.postId } });
    expect(post.status).toBe("scheduled");
    expect(post.scheduledAt?.toISOString()).toBe(a.when);
    expect(JSON.parse((await db.setting.findUniqueOrThrow({ where: { key: a.key } })).value)).toMatchObject({ body: { postId: a.postId } });
  });

  test("a finished claim: still booked says so; changed afterwards fails plainly and sends nothing more", async () => {
    const a = await asked();
    const t = tool("schedule_post");
    expect((await t.run({ ...a.c, approved: a.approved }, { when: a.when })).outcome).toBe("ok");
    const again = await t.run({ ...a.c, approved: a.approved }, { when: a.when });
    expect(again.message).toContain("Already booked");
    expect((await tool("cancel_scheduled_post").run(a.c, {})).outcome).toBe("ok");
    jobs = [];
    const r = await t.run({ ...a.c, approved: a.approved }, { when: a.when });
    expect(r.outcome).toBe("failed");
    expect(r.message).toContain("already used");
    expect(r.message).toContain("Nothing more was sent");
    expect((await db.post.findUniqueOrThrow({ where: { id: a.postId } })).status).toBe("draft");
    expect(jobs.length).toBe(0);
  });
});

describe("analytics with only practice accounts (QA)", () => {
  test("says the accounts are practice ones instead of asking to connect one; no numbers invented", async () => {
    const p = await person();
    for (const [name, input] of [["compare_content_performance", {}], ["retrieve_creator_insights", { focus: "top_posts" }]] as const) {
      const r = await tool(name).run(ctxFor(p.user.id), input);
      expect(r.outcome).toBe("ok");
      expect(r.message).toContain("practice accounts");
      expect(r.message).not.toContain("Connect an account first");
      expect((r.output as { facts: string[] }).facts).toEqual([]);
    }
  });
  test("with nothing connected the Pip line stays", async () => {
    const p = await person([]);
    const r = await tool("compare_content_performance").run(ctxFor(p.user.id), {});
    expect(r.outcome).toBe("ok");
    expect(r.message).not.toContain("practice accounts");
  });
});

describe("validate_content_for_platform: photos use the format rules, videos validateMedia (QA)", () => {
  const check = (ownerId: string, mediaId: string, platforms: string[]) =>
    tool("validate_content_for_platform").run(ctxFor(ownerId, { deps: { captions: CAPTIONS } }), { mediaId, platforms } as never);

  test("a JPEG to Instagram passes with no MP4 issue", async () => {
    const p = await person();
    const img = await db.media.create({ data: { userId: p.user.id, originalFilename: "mug.jpg", storageKey: `r1410/${tag()}.jpg`, mimeType: "image/jpeg", size: 200_000, width: 1080, height: 1350, status: "ready" } });
    const r = await check(p.user.id, img.id, ["instagram"]);
    expect(r.message).not.toContain("MP4");
    expect(r.outcome).toBe("ok");
  });

  test("a video still goes through validateMedia; a photo to a platform with no photos reports the format", async () => {
    const p = await person();
    const webm = await db.media.create({ data: { userId: p.user.id, originalFilename: "a.webm", storageKey: `r1410/${tag()}.webm`, mimeType: "video/webm", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
    const v = await check(p.user.id, webm.id, ["instagram"]);
    expect(v.outcome).toBe("failed");
    expect((v.output as { issues: { code: string }[] }).issues.some((i) => i.code === "media")).toBe(true);
    const ok = await check(p.user.id, p.media.id, ["instagram"]);
    expect(ok.outcome).toBe("ok");
    const img = await db.media.create({ data: { userId: p.user.id, originalFilename: "mug.jpg", storageKey: `r1410/${tag()}.jpg`, mimeType: "image/jpeg", size: 200_000, width: 1080, height: 1350, status: "ready" } });
    const yt = await check(p.user.id, img.id, ["youtube"]);
    expect(yt.outcome).toBe("failed");
    expect((yt.output as { issues: { code: string }[] }).issues.map((i) => i.code)).toContain("format");
  });
});

describe("plan post limit is checked before asking for approval (QA)", () => {
  async function useUp(p: Awaited<ReturnType<typeof person>>) {
    const { periodKey } = await import("../lib/billing/entitlements");
    const sub = await db.subscription.findFirstOrThrow({ where: { userId: p.user.id } });
    await db.plan.update({ where: { id: sub.planId }, data: { postLimit: 1, postPeriod: "week" } });
    await db.featureUse.create({ data: { userId: p.user.id, feature: "post", period: periodKey("week"), ref: `other${tag()}` } });
  }

  test("limit used up: no approval is asked, the plan message and upgrade link come back", async () => {
    const p = await person();
    await useUp(p);
    const { ctx, postId } = await draft(p);
    const c = { ...ctx, deps: { draft: { postId } } };
    for (const name of ["schedule_post", "publish_approved_post"] as const) {
      const r = await tool(name).run(c, { when: new Date(Date.now() + 3 * 3600_000).toISOString() });
      expect(r.outcome).toBe("permission_required");
      expect(r.approval).toBeUndefined();
      expect(r.message).toContain("You've used all 1 posts");
      expect(r.output).toMatchObject({ postId, upgrade: "/billing" });
    }
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).status).toBe("draft");
  });

  test("limit free: approval asked as before; used up between request and approval: blocked when run, nothing booked", async () => {
    const p = await person();
    const sub = await db.subscription.findFirstOrThrow({ where: { userId: p.user.id } });
    await db.plan.update({ where: { id: sub.planId }, data: { postLimit: 1, postPeriod: "week" } });
    const { ctx, postId } = await draft(p);
    const when = new Date(Date.now() + 3 * 3600_000).toISOString();
    const c = { ...ctx, deps: { draft: { postId } } };
    const asked = await tool("schedule_post").run(c, { when });
    expect(asked.outcome).toBe("needs_approval");
    const { periodKey } = await import("../lib/billing/entitlements");
    await db.featureUse.create({ data: { userId: p.user.id, feature: "post", period: periodKey("week"), ref: `other${tag()}` } });
    jobs = [];
    const r = await tool("schedule_post").run({ ...c, approved: { approvalId: `ap${tag()}`.replace(/-/g, ""), version: 1, payload: asked.approval!.payload } }, { when });
    expect(r.outcome).toBe("permission_required");
    expect(r.message).toContain("You've used all 1 posts");
    expect(r.output).toMatchObject({ upgrade: "/billing" });
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).status).toBe("draft");
    expect(jobs.length).toBe(0);
  });
});

describe("statusReport (pure)", () => {
  const now = new Date("2026-12-09T10:00:00Z");
  const tgt = (platform: string, platformStatus: string, practice = false) => ({ platform, platformStatus, practice, errorCode: null, url: platformStatus === "published" ? "https://example.invalid/x" : null, publishedAt: null });
  test("ok only with a real confirmed post; practice-only is labelled; a booked post waits", () => {
    expect(core.statusReport({ id: "p", status: "published", scheduledAt: null }, [tgt("instagram", "published")], now).outcome).toBe("ok");
    const practice = core.statusReport({ id: "p", status: "published", scheduledAt: null }, [tgt("instagram", "published", true)], now);
    expect(practice.outcome).toBe("ok");
    expect(practice.message.startsWith("Practice run only.")).toBe(true);
    expect(practice.output.practice).toBe(true);
    expect(practice.output.live).toBe(0);
    const booked = core.statusReport({ id: "p", status: "scheduled", scheduledAt: new Date(now.getTime() + 3600_000) }, [tgt("instagram", "pending")], now);
    expect(booked.outcome).toBe("waiting");
    const due = core.statusReport({ id: "p", status: "scheduled", scheduledAt: new Date(now.getTime() - 60_000) }, [tgt("instagram", "pending")], now);
    expect(due.outcome).toBe("waiting");
    expect(core.statusReport({ id: "p", status: "failed", scheduledAt: null }, [tgt("instagram", "failed")], now).outcome).toBe("failed");
    expect(core.statusReport({ id: "p", status: "draft", scheduledAt: null }, [tgt("instagram", "pending")], now).outcome).toBe("failed");
  });
});
