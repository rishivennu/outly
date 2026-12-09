/**
 * R1410 Outlly Agent: reply requests made outside a step (inbox sync, monitoring). Edit-and-approve sends only the
 * edited text to the message the request was stored for; an unclear send closes the request instead of reopening it.
 * The community send is a fake, so nothing reaches a platform.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

type Sent = { inboxItemId: string; text: string; source: string; approvalId?: string | null };
const sends: Sent[] = [];
let nextOutcome: "ok" | "unknown" | "failed" = "ok";
const fakeSend = async (a: Sent & { ownerId: string }) => {
  sends.push({ inboxItemId: a.inboxItemId, text: a.text, source: a.source, approvalId: a.approvalId });
  if (nextOutcome === "ok" && a.approvalId) await db.agentApproval.updateMany({ where: { id: a.approvalId }, data: { status: "executed" } });
  return nextOutcome === "ok" ? { outcome: "ok", message: "Sent.", practice: false } : { outcome: nextOutcome, message: "Not sent.", code: "X", practice: false };
};
const realCommunity = await import("../lib/agent/community");
mock.module("../lib/agent/community", () => ({
  ...realCommunity,
  sendInboxReply: fakeSend,
  executeReplyApproval: async (a: { ownerId: string; approval: { id: string; payload: string } }) => {
    const p = JSON.parse(a.approval.payload) as { inboxItemId: string; text: string };
    return fakeSend({ ownerId: a.ownerId, inboxItemId: p.inboxItemId, text: p.text, source: "approval", approvalId: a.approval.id });
  },
  currentReplyAction: async (_o: string, inboxItemId: string) => {
    const a = await db.agentApproval.findFirst({ where: { payload: { contains: inboxItemId } } });
    return a ? { kind: a.kind, accountId: a.accountId, platform: a.platform, payload: JSON.parse(a.payload) } : null;
  },
}));

const DAY = 86_400_000;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let ac: typeof import("../lib/agent/approval-core");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  engine = await import("../lib/agent/engine");
  ac = await import("../lib/agent/approval-core");
});
afterAll(async () => {
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function setup() {
  const t = tag();
  const u = await db.user.create({ data: { name: `R${t}`, email: `r1410r-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const p = await db.plan.create({ data: { slug: `r1410r-${t}`, name: "Agent", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 5, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const acct = await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${t}`, username: "brand", accessToken: "x", status: "connected" } });
  const item = `item-${t}`;
  const payload = { inboxItemId: item, commentId: "c1", threadRef: "t1", text: "Thanks!" };
  const a = await db.agentApproval.create({
    data: { ownerId: u.id, kind: "comment_reply", platform: "instagram", accountId: acct.id, summary: "Reply", payload: JSON.stringify(payload), actionHash: ac.actionHash({ kind: "comment_reply", accountId: acct.id, platform: "instagram", payload }), expiresAt: new Date(Date.now() + DAY) },
  });
  return { ownerId: u.id, a, item };
}

describe("run-less reply approvals", () => {
  test("edit sends only the edited text to the stored message; ids in changes are ignored", async () => {
    const s = await setup();
    nextOutcome = "ok";
    sends.length = 0;
    const r = await engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "edit", { version: 1, changes: { text: "  Thank you so much!  ", inboxItemId: "someone-else", accountId: "evil" } });
    expect(sends).toEqual([{ inboxItemId: s.item, text: "Thank you so much!", source: "creator", approvalId: s.a.id }]);
    expect(r.approval.status).toBe("executed");
  });

  test("edit refuses empty or too long text and editors; a failed send leaves it pending", async () => {
    const s = await setup();
    sends.length = 0;
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "edit", { version: 1, changes: { text: "   " } })).rejects.toMatchObject({ status: 400 });
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "edit", { version: 1, changes: { text: "x".repeat(5000) } })).rejects.toMatchObject({ status: 400 });
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "editor", s.a.id, "edit", { version: 1, changes: { text: "hi" } })).rejects.toMatchObject({ status: 403 });
    expect(sends).toEqual([]);
    nextOutcome = "failed";
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "edit", { version: 1, changes: { text: "hi" } })).rejects.toMatchObject({ status: 409 });
    expect((await db.agentApproval.findUnique({ where: { id: s.a.id } }))?.status).toBe("pending");
  });

  test("approve: an unclear send closes the request; a plain failure reopens it", async () => {
    const s = await setup();
    nextOutcome = "failed";
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "approve", { version: 1 })).rejects.toMatchObject({ status: 409 });
    expect((await db.agentApproval.findUnique({ where: { id: s.a.id } }))?.status).toBe("pending");
    nextOutcome = "unknown";
    sends.length = 0;
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "approve", { version: 1 })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("unclear") });
    const row = await db.agentApproval.findUnique({ where: { id: s.a.id } });
    expect(row?.status).toBe("expired");
    expect(row?.note).toContain("Check the platform");
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "approve", { version: 1 })).rejects.toMatchObject({ status: 409 });
    expect(sends.length).toBe(1);
  });

  test("edit: an unclear send closes the request, so Approve can't post the first draft on top of it", async () => {
    const s = await setup();
    nextOutcome = "unknown";
    sends.length = 0;
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "edit", { version: 1, changes: { text: "On its way" } })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("unclear") });
    expect((await db.agentApproval.findUnique({ where: { id: s.a.id } }))?.status).toBe("expired");
    nextOutcome = "ok";
    await expect(engine.decideApproval(s.ownerId, s.ownerId, "owner", s.a.id, "approve", { version: 1 })).rejects.toMatchObject({ status: 409 });
    expect(sends.length).toBe(1);
  });
});
