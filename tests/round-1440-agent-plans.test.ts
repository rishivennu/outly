/**
 * R1440: the Outlly Agent on every paid plan. Cards and the limits table say what the plan's own agent allowance
 * is (never typed text), automatic agent replies can be topped up with a pack spent after the plan's own replies,
 * and the agent's cost (model tokens and X comment checks) lands on its own line in Infrastructure & Costs.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

import { CARD_FEATURES, agentLine, planFeatures } from "../lib/billing/money";
import { TOPUP_DEFAULT, TOPUP_KINDS, normalizeTopups, packBlock } from "../lib/billing/topups-core";
import { planLimits, type CopyPlan } from "../lib/marketing/plan-copy";
import { plansWithPerk } from "../lib/marketing/product";
import { FEATURE_LABEL, featureLabel } from "../lib/costs/core";

const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
const DAY = 86_400_000;

describe("R1440 pricing cards", () => {
  const five = ["Every supported platform, 1 brand", "45 posts a month, 15 to X", "Clips from 60 min", "AI captions on 25 videos", "5 GB of storage"];

  test("a card shows seven lines, and the agent line comes from the plan's allowance", () => {
    expect(CARD_FEATURES).toBe(7); // R1455b: 6 -> 7, so the keyword auto-replies line fits next to the agent line
    expect(agentLine({ agentRuns: 30, agentReplies: 40, perks: ["agent"] })).toBe("Outlly Agent: 30 tasks and 40 auto-replies a month");
    expect(agentLine({ agentRuns: 10, agentReplies: 0, perks: null })).toBe("Outlly Agent: 10 tasks a month");
    expect(agentLine({ agentRuns: 0, agentReplies: 40, perks: ["agent"] })).toBeNull();
    expect(agentLine({ agentRuns: 30, agentReplies: 40, perks: ["weekly-digest"] })).toBeNull();
  });

  test("the agent takes the last line a card shows, so nothing visible is pushed out on a five-line plan", () => {
    const f = planFeatures({ features: five, accountLimit: 0, agentRuns: 10, agentReplies: 10, perks: ["agent"] });
    expect(f).toHaveLength(6);
    expect(f[5]).toBe("Outlly Agent: 10 tasks and 10 auto-replies a month");
    expect(f.slice(0, 5)).toEqual(five);
    // A six-line plan (accounts line added): the agent takes the last visible line (R1455b: seven lines, so nothing folds).
    const g = planFeatures({ features: ["Everything in Creator", ...five.slice(1)], accountLimit: 6, agentRuns: 60, agentReplies: 100, perks: null });
    expect(g.indexOf("Outlly Agent: 60 tasks and 100 auto-replies a month")).toBe(CARD_FEATURES - 1);
    expect(g).toHaveLength(7);
  });

  test("admin text naming the agent never contradicts the plan", () => {
    const f = planFeatures({ features: ["Outlly Agent: 999 tasks", ...five.slice(0, 2)], accountLimit: 0, agentRuns: 10, agentReplies: 10, perks: ["agent"] });
    expect(f.join(" ")).not.toContain("999");
    const off = planFeatures({ features: ["Outlly Agent included", ...five.slice(0, 2)], accountLimit: 0, agentRuns: 0, agentReplies: 0, perks: [] });
    expect(off.join(" ")).not.toMatch(/outlly agent/i);
    // Older callers without agent fields keep their exact list.
    expect(planFeatures({ features: ["Reports"], accountLimit: 5 })).toEqual(["Up to 5 connected accounts", "Reports"]);
  });

  test("the limits table and Pip state the enforced allowance; a plan without the agent says nothing", () => {
    const base = { slug: "s", name: "Starter", note: "", features: [], state: "available", priceMinor: 40900, currency: "INR", interval: "month", accountLimit: 0, storageMb: 5120, maxUploadMb: 0, postLimit: 45, postPeriod: "month", replyLimit: 8, aiCaptions: true, captionVideos: 25, burnCaptions: true, aiMonthly: 60, xPostLimit: 15, platformLimit: 0, analyticsDays: 90, uploadMonthlyMb: null, quotaPolicy: "storage", clipMinutes: 60 } as unknown as CopyPlan;
    expect(planLimits({ ...base, agentRuns: 10, agentReplies: 10, perks: ["agent"] })).toContain("Outlly Agent: 10 tasks and 10 automatic replies a month (it uses the plan's AI requests)");
    expect(planLimits({ ...base, agentRuns: 0, agentReplies: 0, perks: ["agent"] }).join(" ")).not.toMatch(/agent/i);
    expect(planLimits(base).join(" ")).not.toMatch(/agent/i);
  });

  test("the pricing page's Extras row lists only plans that really run the agent", () => {
    const plans = [
      { name: "Free", state: "available", perks: [] as never[], priceMinor: 0, agentRuns: 0 },
      { name: "Starter", state: "available", perks: ["agent" as const], priceMinor: 40900, agentRuns: 10 },
      { name: "Studio", state: "available", perks: null, priceMinor: 163900, agentRuns: 60 },
      { name: "Old", state: "available", perks: null, priceMinor: 100, agentRuns: 0 },
    ];
    expect(plansWithPerk(plans, "agent")).toBe("Starter and Studio");
    expect(plansWithPerk(plans, "weekly-digest")).toContain("Old");
  });
});

describe("R1440 agent top-up pack", () => {
  const on = { ...TOPUP_DEFAULT, enabled: true };
  const pack = TOPUP_DEFAULT.packs.find((p) => p.kind === "agent")!;
  const lim = { xPostLimit: 15, captionVideos: 25, aiCaptions: true, brandLimit: 1 };

  test("a new kind with a default pack of 50 replies, and a label fallback", () => {
    expect(TOPUP_KINDS).toContain("agent");
    expect(pack).toMatchObject({ id: "agent-50", units: 50, days: 90, plans: [] });
    expect(normalizeTopups({ packs: [{ id: "agent-9", kind: "agent", units: 9, priceMinor: 9900 }] }).packs[0].label).toBe("9 more automatic agent replies");
  });

  test("only a plan with the agent (and AI) can buy it", () => {
    expect(packBlock(on, pack, "starter", true, { ...lim, agent: true })).toBeNull();
    expect(packBlock(on, pack, "starter", true, { ...lim, agent: false })).toMatch(/doesn't include the Outlly Agent/);
    expect(packBlock(on, pack, "starter", true, { ...lim, agent: true, aiCaptions: false })).toMatch(/doesn't include AI/);
    expect(packBlock(on, pack, "free", false, { ...lim, agent: false })).toMatch(/paid plans/);
    // Review fix: with top-ups open to everyone, an account whose plan is unknown (Free) still can't buy agent
    // replies it could never spend. The other kinds keep their rule: an unknown plan is not second-guessed.
    const open = { ...on, paidOnly: false };
    expect(packBlock(open, pack, "free", false)).toMatch(/doesn't include the Outlly Agent/);
    expect(packBlock(open, pack, "free", false, lim)).toMatch(/doesn't include the Outlly Agent/);
    expect(packBlock(open, TOPUP_DEFAULT.packs[0], "free", false)).toBeNull();
    // Other kinds ignore the agent flag.
    expect(packBlock(on, TOPUP_DEFAULT.packs[0], "starter", true, { ...lim, agent: false })).toBeNull();
  });

  test("admin and billing name the kind", () => {
    expect(read("components/admin/PricingLab.tsx")).toContain('agent: "Agent auto-replies"');
    expect(read("components/billing/PlanExtras.tsx")).toContain('h.kind === "agent" ? "automatic agent replies"');
    expect(read("lib/billing/service.ts")).toMatch(/agentRuns \?\? 0\) > 0 && hasPerk\(\{ perks: parsePerks\(best\.plan\.perks\) \}, "agent"\)/);
  });
});

describe("R1440 agent cost in Infrastructure & Costs", () => {
  test("the feature has its own label and the agent's X comment checks are booked to it", () => {
    expect(FEATURE_LABEL.agent).toBe("Outlly Agent");
    expect(featureLabel("agent")).toBe("Outlly Agent");
    expect(read("lib/agent/community.ts")).toContain('await meterXReads(ownerId, platform, list.length, practice, undefined, "agent");');
    expect(read("lib/costs/ledger.ts")).toContain("feature: o.feature ?? m.feature");
    expect(read("app/admin/(panel)/costs/page.tsx")).toContain("<AgentCard a={agent} totalMinor={o.totalMinor} />");
  });

  test("passes count pack replies, and a pack reply gives its draft's AI request back", () => {
    const c = read("lib/agent/community.ts");
    expect(c).toContain("agentRepliesLeft: Math.max(0, limits.repliesLimit - usedMonth) + packReplies,");
    expect(c).toContain('else if (agentSlot?.byPack && a.aiCharge?.used) await refundAi(a.ownerId, a.aiCharge, "ai", a.aiCharge.at).catch(() => {});');
    expect(c).toContain("aiCharge: draft.ai ?? null });");
    // Only a call the model answered reports its charge, and the stored-draft tool path never asks for a refund.
    expect(read("lib/agent/ai.ts")).toContain("else opts.onCharged?.({ used: charged.used, at: now });");
    expect(read("lib/agent/tools/community.ts")).not.toContain("aiCharge");
    expect(read("app/(studio)/billing/page.tsx")).toContain("used: agentA.replies.packUsed, limit: agentA.replies.extra");
    expect(read("app/(studio)/billing/page.tsx")).toContain("...agentMeters,");
  });
});

describe("R1440 with the database", () => {
  let db: typeof import("../lib/db").db;
  let usage: typeof import("../lib/agent/usage");
  let overview: typeof import("../lib/costs/overview");
  let service: typeof import("../lib/billing/service");
  let settings: typeof import("../lib/settings");
  let community: typeof import("../lib/agent/community");
  let encrypt: typeof import("../lib/crypto").encrypt;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    usage = await import("../lib/agent/usage");
    overview = await import("../lib/costs/overview");
    service = await import("../lib/billing/service");
    settings = await import("../lib/settings");
    community = await import("../lib/agent/community");
    ({ encrypt } = await import("../lib/crypto"));
  }, 60_000);
  afterAll(async () => {
    globalThis.fetch = realFetch;
    await db.$disconnect();
  });

  const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  async function owner(plan: { perks: string; agentRuns: number; agentReplies: number }) {
    const t = tag();
    const u = await db.user.create({ data: { name: `R${t}`, email: `r1440-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
    const p = await db.plan.create({ data: { slug: `r1440-${t}`, name: "Agent plan", priceMinor: 40900, state: "hidden", ...plan } });
    await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 40900, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
    return u.id;
  }
  const pack = (userId: string, units: number) => db.topUp.create({ data: { userId, kind: "agent", pack: "agent-50", units, remaining: units, expiresAt: new Date(Date.now() + 90 * DAY) } });

  test("the plan's replies first, then the pack; a release gives the unit back", async () => {
    const id = await owner({ perks: '["agent"]', agentRuns: 5, agentReplies: 1 });
    const a = await usage.reserveAgentReply(id, `i1-${tag()}`);
    expect(a).toMatchObject({ ok: true });
    expect(a.byPack).toBeFalsy();
    const full = await usage.reserveAgentReply(id, `i2-${tag()}`);
    expect(full.ok).toBe(false);
    expect(full.reason).toContain("used all 1 automatic replies");

    const t = await pack(id, 2);
    const item = `i3-${tag()}`;
    const b = await usage.reserveAgentReply(id, item);
    expect(b).toMatchObject({ ok: true, byPack: true });
    expect((await db.topUp.findUniqueOrThrow({ where: { id: t.id } })).remaining).toBe(1);
    expect((await db.featureUse.findFirstOrThrow({ where: { userId: id, feature: "agent_reply", ref: item } })).topUpId).toBe(t.id);
    expect(await usage.agentAllowance(id)).toMatchObject({ on: true, runs: { used: 0, limit: 5 }, replies: { used: 2, limit: 1, extra: 2, packUsed: 1 } });

    await b.release();
    expect((await db.topUp.findUniqueOrThrow({ where: { id: t.id } })).remaining).toBe(2);
    expect(await db.featureUse.count({ where: { userId: id, feature: "agent_reply", ref: item } })).toBe(0);
  });

  test("a plan with no automatic replies can still use a pack; no pack, no replies", async () => {
    const id = await owner({ perks: '["agent"]', agentRuns: 5, agentReplies: 0 });
    const none = await usage.reserveAgentReply(id, `j1-${tag()}`);
    expect(none.ok).toBe(false);
    expect(none.reason).toContain("aren't part of");
    await pack(id, 1);
    expect(await usage.reserveAgentReply(id, `j2-${tag()}`)).toMatchObject({ ok: true, byPack: true });
    // The pack is spent and the plan has none of its own: back to drafts for the creator to send.
    const out = await usage.reserveAgentReply(id, `j3-${tag()}`);
    expect(out.ok).toBe(false);
    expect(out.reason).toContain("can still draft replies");
  });

  test("without the agent on the plan, neither the plan nor a pack sends automatic replies", async () => {
    const id = await owner({ perks: '["weekly-digest"]', agentRuns: 5, agentReplies: 5 });
    await pack(id, 5);
    const r = await usage.reserveAgentReply(id, `k1-${tag()}`);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("isn't part of");
    expect((await usage.agentAllowance(id)).on).toBe(false);
  });

  test("the meters add up: used counts every reply, the top-up part is what packs sent plus what is left", async () => {
    const id = await owner({ perks: '["agent"]', agentRuns: 5, agentReplies: 1 });
    await pack(id, 3);
    for (const k of ["m1", "m2", "m3"]) expect((await usage.reserveAgentReply(id, `${k}-${tag()}`)).ok).toBe(true);
    // 3 sent of 1 on the plan + 3 from the top-up (2 sent, 1 left): never "3 of 1 + 1".
    expect((await usage.agentAllowance(id)).replies).toEqual({ used: 3, limit: 1, extra: 3, packUsed: 2 });
    expect((await usage.agentUsage(id, "UTC")).replies).toEqual({ used: 3, limit: 1, extra: 3 });
    const solo = await owner({ perks: '["agent"]', agentRuns: 5, agentReplies: 0 });
    await pack(solo, 2);
    expect((await usage.reserveAgentReply(solo, `s1-${tag()}`)).ok).toBe(true);
    expect((await usage.agentAllowance(solo)).replies).toEqual({ used: 1, limit: 0, extra: 2, packUsed: 1 });
    expect((await usage.agentUsage(solo, "UTC")).replies).toEqual({ used: 1, limit: 0, extra: 2 });
    // A plan that loses its own replies mid-month: the pack's bar counts only what the pack sent (2 of 3, not 3 of 3).
    const sub = await db.subscription.findFirstOrThrow({ where: { userId: id } });
    await db.plan.update({ where: { id: sub.planId }, data: { agentReplies: 0 } });
    expect((await usage.agentUsage(id, "UTC")).replies).toEqual({ used: 2, limit: 0, extra: 3 });
    expect((await usage.agentAllowance(id)).replies).toEqual({ used: 3, limit: 0, extra: 3, packUsed: 2 });
  });

  test("a plan slot that came back is used before another pack unit", async () => {
    const id = await owner({ perks: '["agent"]', agentRuns: 5, agentReplies: 2 });
    const t = await pack(id, 2);
    const a = await usage.reserveAgentReply(id, `p1-${tag()}`);
    const b = await usage.reserveAgentReply(id, `p2-${tag()}`);
    const c = await usage.reserveAgentReply(id, `p3-${tag()}`);
    expect([a, b, c].map((r) => [r.ok, !!r.byPack])).toEqual([[true, false], [true, false], [true, true]]);
    await a.release(); // a send that failed gives the plan's slot back
    const d = await usage.reserveAgentReply(id, `p4-${tag()}`);
    expect(d.ok).toBe(true);
    expect(d.byPack).toBeFalsy();
    expect((await db.topUp.findUniqueOrThrow({ where: { id: t.id } })).remaining).toBe(1);
    expect(await usage.replyCounts(id)).toEqual({ all: 3, byPack: 1, byPlan: 2 });
  });

  test("a pack-paid reply gives back only the AI request its own draft counted", async () => {
    const id = await owner({ perks: '["agent"]', agentRuns: 5, agentReplies: 1 });
    const s = tag();
    const media = await db.media.create({ data: { userId: id, originalFilename: "a.mp4", storageKey: `r1440/${s}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
    const post = await db.post.create({ data: { userId: id, mediaId: media.id, status: "published", title: "Goa trip" } });
    const acct = await db.socialAccount.create({ data: { userId: id, platform: "instagram", platformUserId: `real-ig-${s}`, username: "@maya", accessToken: encrypt("tok"), status: "connected" } });
    const target = await db.postTarget.create({ data: { postId: post.id, platform: "instagram", socialAccountId: acct.id, platformStatus: "published", platformPostId: `media-${s}`, practice: false, publishedAt: new Date() } });
    let sent = 0;
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: `ig-reply-${s}-${++sent}` }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    await db.aiUsage.create({ data: { userId: id, day, kind: "ai", count: 3 } });
    const aiCount = async () => (await db.aiUsage.findFirstOrThrow({ where: { userId: id, day, kind: "ai" } })).count;
    const answer = async (n: number, who: string, aiCharge?: { used: number; at: Date }) => {
      const { item } = await community.ingestItem(id, { accountId: acct.id, platform: "instagram", kind: "comment", itemId: `c${n}-${s}`, threadRef: target.id, text: "Love this, thank you!", author: who });
      return community.sendInboxReply({ ownerId: id, actorId: id, scope: null, inboxItemId: item.id, text: `Thank you ${who}!`, source: "autopilot", now, aiCharge });
    };
    try {
      // The plan's own reply: its draft's AI request stays spent.
      expect(await answer(1, "@ana", { used: 3, at: now })).toMatchObject({ outcome: "ok", practice: false });
      expect(await aiCount()).toBe(3);
      const t = await pack(id, 3);
      // Paid from the pack, drafted by the model in this pass: that one AI request goes back.
      expect(await answer(2, "@bo", { used: 3, at: now })).toMatchObject({ outcome: "ok", practice: false });
      expect((await db.topUp.findUniqueOrThrow({ where: { id: t.id } })).remaining).toBe(2);
      expect(await aiCount()).toBe(2);
      // Paid from the pack, but nothing was counted for the draft (canned, knowledge, stored, or no cap): nothing goes back.
      expect(await answer(3, "@cy")).toMatchObject({ outcome: "ok", practice: false });
      expect(await answer(4, "@di", { used: 0, at: now })).toMatchObject({ outcome: "ok", practice: false });
      expect((await db.topUp.findUniqueOrThrow({ where: { id: t.id } })).remaining).toBe(0);
      expect(await aiCount()).toBe(2);
      expect(await usage.replyCounts(id)).toEqual({ all: 4, byPack: 3, byPlan: 1 });
      // The pack is empty: the next one waits for the creator.
      expect(await answer(5, "@ed", { used: 3, at: now })).toMatchObject({ outcome: "needs_approval", code: "AGENT_CAP" });
      expect(await aiCount()).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("an account with no paid plan can't buy agent replies, even when top-ups are open to everyone", async () => {
    await settings.saveConfig("topups", { enabled: true, paidOnly: false, packs: TOPUP_DEFAULT.packs });
    try {
      const u = await db.user.create({ data: { name: "Free", email: `r1440-free-${tag()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
      const offer = await service.topUpOffer(u.id);
      expect(offer.packs.find((p) => p.kind === "agent")?.block).toMatch(/doesn't include the Outlly Agent/);
      await expect(service.startTopUp(u.id, "agent-50")).rejects.toMatchObject({ status: 409, code: "TOPUP_UNAVAILABLE" });
    } finally {
      await settings.saveConfig("topups", { enabled: false });
    }
  });

  test("checkout only offers the agent pack to a plan with the agent", async () => {
    await settings.saveConfig("topups", { enabled: true, paidOnly: true, packs: TOPUP_DEFAULT.packs });
    try {
      const yes = await owner({ perks: '["agent"]', agentRuns: 5, agentReplies: 5 });
      const no = await owner({ perks: '["agent"]', agentRuns: 0, agentReplies: 0 });
      const blockOf = async (id: string) => (await service.topUpOffer(id)).packs.find((p) => p.kind === "agent")?.block;
      expect(await blockOf(yes)).toBeNull();
      expect(await blockOf(no)).toMatch(/doesn't include the Outlly Agent/);
    } finally {
      await settings.saveConfig("topups", { enabled: false });
    }
  });

  test("the costs card adds up the agent's rows by where they went", async () => {
    const day = "2031-03-05";
    await db.costDaily.createMany({ data: [
      { day, provider: "gemini", category: "ai", feature: "agent", source: "reported", units: 3000, inrMinor: 51, count: 3 },
      { day, provider: "x", category: "x", feature: "agent", source: "estimate", units: 20, inrMinor: 947, count: 1 },
      { day, provider: "gemini", category: "ai", feature: "writing", source: "reported", units: 1000, inrMinor: 400, count: 1 },
    ] });
    const none = await overview.agentCosts({ from: "2031-03-01", to: "2031-03-31" });
    expect(none).toMatchObject({ modelCalls: 0, perCallMinor: null });
    // Review fix: calls are counted from the ledger (one token-in row per call), not from AgentRun.aiCalls, which
    // misses calls made outside a run. Token-out rows and other features' rows are not calls of the agent.
    const row = { day, provider: "gemini", category: "ai", currency: "USD", source: "reported" };
    await db.costEvent.createMany({ data: [
      ...[0, 1, 2].flatMap(() => [{ ...row, feature: "agent", unit: "token-in", units: 900, inrMinor: 10 }, { ...row, feature: "agent", unit: "token-out", units: 100, inrMinor: 7 }]),
      { ...row, feature: "writing", unit: "token-in", units: 1000, inrMinor: 400 },
    ] });
    const v = await overview.agentCosts({ from: "2031-03-01", to: "2031-03-31" });
    expect(v).toMatchObject({ totalMinor: 998, aiMinor: 51, xMinor: 947, otherMinor: 0, tasks: 0, perTaskMinor: null, modelCalls: 3, perCallMinor: 17 });
    expect(v.pricedPerCallMinor).toBeGreaterThan(0);
  });
});
