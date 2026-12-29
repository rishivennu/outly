/**
 * R1619 (ux): one set of state words for every destination and post (lib/posts/lifecycle.ts), the Needs attention
 * list (lib/posts/issues-core.ts + /api/issues), the "Sending X of Y" bar (sendProgress), and a destination's send
 * history (/api/targets/<id>/attempts) that only its owner can read.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { PUBLISH_STATES, PUBLISH_WORD, postState, postWord, targetState, targetWord } from "../lib/posts/lifecycle";
import { ISSUE_MAX, buildIssues, issueAction, sendProgress, type IssueAccount, type IssueTarget } from "../lib/posts/issues-core";

const cookieApi = { get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} };
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
const g = globalThis as unknown as { __r1619uxUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1619uxUser !== undefined ? g.__r1619uxUser : realGetCurrentUser()) }));

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-29T10:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000);
const reason = (p: string, code: string | null | undefined) => `why ${p} ${code}`;

let k = 0;
function tgt(o: Partial<IssueTarget> = {}): IssueTarget {
  k++;
  return { id: `t${k}`, postId: `p${k}`, platform: "instagram", status: "failed", errorCode: "NETWORK", updatedAt: ago(1), accountId: "acc1", handle: "me", postTitle: "Launch day", postText: null, postStatus: "failed", postDay: "2026-12-28", postWentLive: false, ...o };
}
const acct = (o: Partial<IssueAccount> = {}): IssueAccount => ({ id: "acc9", platform: "youtube", username: "chan", status: "connected", updatedAt: ago(2), ...o });

describe("one set of state words", () => {
  test("every state has a plain word, no dashes", () => {
    for (const s of PUBLISH_STATES) {
      expect(PUBLISH_WORD[s].length).toBeGreaterThan(0);
      expect(PUBLISH_WORD[s]).not.toMatch(/[\u2013\u2014]/);
    }
    expect(PUBLISH_WORD.needs_attention).toBe("Needs attention");
    expect(PUBLISH_WORD.partial).toBe("Partially published");
    expect(PUBLISH_WORD.retry_scheduled).toBe("Retry scheduled");
    expect(PUBLISH_WORD.cancelled).toBe("Cancelled");
  });
  test("a destination row reads as one state", () => {
    const rows: [Parameters<typeof targetState>, string][] = [
      [[{ status: "pending" }, "draft"], "draft"],
      [[{ status: "pending" }, "scheduled"], "scheduled"],
      [[{ status: "queued" }, "publishing"], "queued"],
      [[{ status: "queued" }, "publishing", "processing"], "preparing"],
      [[{ status: "uploading" }, "publishing"], "uploading"],
      [[{ status: "processing" }, "publishing"], "publishing"],
      [[{ status: "processing", publishRequested: true }, "publishing"], "provider_processing"],
      [[{ status: "queued", retryAt: new Date(NOW + 60_000) }, "publishing"], "retry_scheduled"],
      [[{ status: "processing", retryAt: "2026-12-29T10:05:00Z", publishRequested: true }, "publishing"], "retry_scheduled"],
      [[{ status: "published", retryAt: new Date() }, "published"], "published"],
      [[{ status: "failed", errorCode: "CANCELED" }, "failed"], "cancelled"],
      [[{ status: "failed", errorCode: "AUTH_EXPIRED" }, "failed"], "needs_attention"],
      [[{ status: "failed", errorCode: "MEDIA_REJECTED" }, "failed"], "needs_attention"],
      [[{ status: "failed", errorCode: "NETWORK" }, "failed"], "failed"],
      [[{ status: "failed", errorCode: null }, "failed"], "failed"],
    ];
    for (const [args, want] of rows) expect(`${JSON.stringify(args)} ${targetState(...args)}`).toBe(`${JSON.stringify(args)} ${want}`);
    expect(targetWord({ status: "processing", publishRequested: true }, "publishing")).toBe("Provider processing");
  });
  test("a whole post: moving wins, then how it ended", () => {
    expect(postState({ status: "draft", targets: [{ status: "pending" }] })).toBe("draft");
    expect(postState({ status: "scheduled", targets: [{ status: "pending" }] })).toBe("scheduled");
    expect(postState({ status: "publishing", targets: [{ status: "published" }, { status: "uploading" }] })).toBe("uploading");
    expect(postState({ status: "publishing", targets: [{ status: "queued", retryAt: new Date() }] })).toBe("retry_scheduled");
    expect(postState({ status: "published", targets: [{ status: "published" }] })).toBe("published");
    expect(postWord({ status: "partial", targets: [{ status: "published" }, { status: "failed", errorCode: "NETWORK" }] })).toBe("Partially published");
    expect(postState({ status: "failed", targets: [{ status: "failed", errorCode: "CANCELED" }, { status: "failed", errorCode: "CANCELED" }] })).toBe("cancelled");
    expect(postState({ status: "failed", targets: [{ status: "failed", errorCode: "AUTH_EXPIRED" }, { status: "failed", errorCode: "NETWORK" }] })).toBe("needs_attention");
    expect(postState({ status: "failed", targets: [{ status: "failed", errorCode: "NETWORK" }] })).toBe("failed");
  });
});

describe("Needs attention list", () => {
  test("an expired sign-in: Needs attention, Reconnect first with this account, then Retry and Details", () => {
    const t = tgt({ errorCode: "AUTH_EXPIRED", accountId: "accX" });
    const [i] = buildIssues({ targets: [t], accounts: [], now: NOW, reason });
    expect(i).toMatchObject({ key: `t:${t.id}`, status: "Needs attention", state: "needs_attention", failClass: "user", info: false, reason: "why instagram AUTH_EXPIRED", title: "Launch day" });
    expect(i.actions.map((a) => a.kind)).toEqual(["reconnect", "retry", "details"]);
    expect(i.actions[0].href).toContain("/api/accounts/instagram/connect?");
    expect(i.actions[0].href).toContain("intent=reconnect");
    expect(i.actions[0].href).toContain("expect=accX");
    expect(i.actions[1].post).toBe(`/api/targets/${t.id}/retry`);
  });
  test("a missed slot offers Retry and Reschedule on its calendar day; a post never booked reschedules in the editor", () => {
    const [i] = buildIssues({ targets: [tgt({ errorCode: "MISSED_SLOT", postId: "pp", postDay: "2026-12-28" })], accounts: [], now: NOW, reason });
    expect(i.actions.map((a) => a.kind)).toEqual(["retry", "reschedule", "details"]);
    expect(i.actions[0].label).toBe("Send now");
    expect(i.actions[1].href).toBe("/calendar?post=pp&day=2026-12-28");
    expect(issueAction("reschedule", { id: "x", postId: "pp", platform: "x", accountId: null, postDay: null }).href).toBe("/create?post=pp");
    expect(issueAction("fix_media", { id: "x", postId: "pp", platform: "x", accountId: null, postDay: null }).href).toBe("/create?post=pp");
  });
  test("a temporary failure reads Failed with the platform's reason", () => {
    const [i] = buildIssues({ targets: [tgt({ errorCode: "NETWORK", platform: "x" })], accounts: [], now: NOW, reason });
    expect(i).toMatchObject({ status: "Failed", reason: "why x NETWORK", failClass: "temporary" });
  });
  test("a stop counts only when nothing of the post went out", () => {
    const quiet = tgt({ errorCode: "CANCELED" });
    const onLive = tgt({ errorCode: "CANCELED", postWentLive: true });
    const out = buildIssues({ targets: [quiet, onLive], accounts: [], now: NOW, reason });
    expect(out.map((i) => i.targetId)).toEqual([quiet.id]);
    expect(out[0].status).toBe("Cancelled");
    expect(out[0].reason).toContain("Nothing of this post went out");
  });
  test("a retry already booked is shown as info with its time; a resent or live one drops out; older than 30 days drops out", () => {
    const booked = tgt({ status: "queued", errorCode: "NETWORK", retryAt: new Date(NOW + 120_000), updatedAt: ago(0.1) });
    const resent = tgt({ status: "queued", errorCode: null });
    const live = tgt({ status: "published", errorCode: null });
    const old = tgt({ updatedAt: ago(31) });
    const out = buildIssues({ targets: [booked, resent, live, old], accounts: [], now: NOW, reason });
    expect(out.map((i) => i.targetId)).toEqual([booked.id]);
    expect(out[0]).toMatchObject({ status: "Retry scheduled", info: true, retryAt: new Date(NOW + 120_000).toISOString() });
    expect(out[0].actions.map((a) => a.kind)).toEqual(["details"]);
  });
  test("accounts: a refused sign-in asks to reconnect, a platform switched off is info only, a healthy one is not listed", () => {
    const out = buildIssues({
      targets: [],
      accounts: [acct({ id: "a1", status: "needs_reconnect" }), acct({ id: "a2", platform: "tiktok" }), acct({ id: "a3", platform: "x" })],
      restricted: ["tiktok"],
      now: NOW,
      reason,
    });
    const by = Object.fromEntries(out.map((i) => [i.accountId, i]));
    expect(Object.keys(by).sort()).toEqual(["a1", "a2"]);
    expect(by.a1).toMatchObject({ kind: "account", state: "reconnect_required", status: "Reconnect needed", info: false });
    expect(by.a1.actions[0].href).toContain("expect=a1");
    expect(by.a2).toMatchObject({ state: "provider_restricted", info: true, actions: [] });
  });
  test("newest first, at most 50", () => {
    const many = Array.from({ length: 60 }, (_, n) => tgt({ updatedAt: new Date(NOW - n * 60_000) }));
    const out = buildIssues({ targets: [...many].reverse(), accounts: [], now: NOW, reason });
    expect(out.length).toBe(ISSUE_MAX);
    expect(out[0].targetId).toBe(many[0].id);
    for (let n = 1; n < out.length; n++) expect(Date.parse(out[n - 1].at)).toBeGreaterThanOrEqual(Date.parse(out[n].at));
  });
  test("a post with no title or words still has a name", () => {
    const [i] = buildIssues({ targets: [tgt({ postTitle: null, postText: null })], accounts: [], now: NOW, reason });
    expect(i.title.length).toBeGreaterThan(0);
  });
});

describe("Sending X of Y", () => {
  test("nothing in flight: no bar", () => {
    expect(sendProgress([])).toBeNull();
    expect(sendProgress([{ status: "published", targets: [{ status: "published" }] }])).toBeNull();
  });
  test("counts live out of all, a stop left out, a booked retry waiting", () => {
    const p = sendProgress([
      { status: "publishing", targets: [{ status: "published" }, { status: "uploading" }, { status: "failed", errorCode: "CANCELED" }] },
      { status: "publishing", targets: [{ status: "queued", retryAt: new Date() }, { status: "failed", errorCode: "AUTH_EXPIRED" }] },
      { status: "published", targets: [{ status: "published" }] },
    ])!;
    expect(p).toMatchObject({ done: 1, total: 4, waiting: 1, trouble: 1, label: "Sending 1 of 4" });
    expect(p.text).toBe("1 of 4 destinations published, 1 retry scheduled, 1 needs a hand");
  });
});

describe("routes", () => {
  let db: typeof import("../lib/db").db;
  let attempts: typeof import("../app/api/targets/[id]/attempts/route");
  let issues: typeof import("../app/api/issues/route");
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    attempts = await import("../app/api/targets/[id]/attempts/route");
    issues = await import("../app/api/issues/route");
  }, 60_000);
  afterAll(() => {
    delete g.__r1619uxUser;
  });
  let n = 0;
  async function studio() {
    n++;
    const user = await db.user.create({ data: { name: "UX", email: `r1619ux${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
    const post = await db.post.create({ data: { userId: user.id, title: `Post ${n}`, status: "failed", targets: { create: [{ platform: "instagram", caption: "hi", platformStatus: "failed", errorCode: "AUTH_EXPIRED" }] } }, include: { targets: true } });
    return { user, post, target: post.targets[0] };
  }
  const as = (user: { createdAt: Date }) => void (g.__r1619uxUser = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null });
  const req = (path: string) => new NextRequest(`http://localhost${path}`, { method: "GET", headers: { host: "localhost" } });

  test("the history: its owner reads it newest first without the platform's raw detail; anyone else gets 404", async () => {
    const a = await studio();
    const b = await studio();
    const base = { targetId: a.target.id, postId: a.post.id, platform: "instagram", step: "publish" };
    await db.postTargetAttempt.create({ data: { ...base, n: 0, outcome: "retry", code: "NETWORK", failClass: "temporary", message: "Instagram didn't answer", technical: "secret detail", waitMs: 60_000, createdAt: new Date(NOW - 120_000) } });
    await db.postTargetAttempt.create({ data: { ...base, n: 1, outcome: "failed", code: "AUTH_EXPIRED", failClass: "user", message: "Signed out", technical: "secret detail", createdAt: new Date(NOW - 60_000) } });
    as(a.user);
    const r = await attempts.GET(req(`/api/targets/${a.target.id}/attempts`), { params: { id: a.target.id } });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.attempts.map((x: { outcome: string }) => x.outcome)).toEqual(["failed", "retry"]);
    expect(j.attempts[1]).toMatchObject({ code: "NETWORK", waitMs: 60_000, message: "Instagram didn't answer" });
    expect(JSON.stringify(j)).not.toContain("technical");
    expect(JSON.stringify(j)).not.toContain("secret detail");
    as(b.user);
    const other = await attempts.GET(req(`/api/targets/${a.target.id}/attempts`), { params: { id: a.target.id } });
    expect(other.status).toBe(404);
  });
  test("/api/issues lists the studio's own failed destinations only", async () => {
    const a = await studio();
    const b = await studio();
    as(a.user);
    const j = await (await issues.GET(req("/api/issues"), { params: {} })).json();
    const ids = j.issues.map((i: { targetId: string | null }) => i.targetId);
    expect(ids).toContain(a.target.id);
    expect(ids).not.toContain(b.target.id);
    expect(j.issues.find((i: { targetId: string }) => i.targetId === a.target.id)).toMatchObject({ status: "Needs attention", title: a.post.title });
  });
});

describe("the screens use it", () => {
  test("Home shows Needs attention and the one bar, the publishing card the shared words and the history", () => {
    const home = src("app/(studio)/home/page.tsx");
    expect(home).toContain("<NeedsAttention />");
    const sn = src("components/home/SendingNow.tsx");
    expect(sn).toContain("sendProgress(");
    expect(sn).toContain('role="progressbar"');
    expect(sn).toContain("aria-expanded");
    const pv = src("components/create/PublishingView.tsx");
    expect(pv).toContain("targetWord(t, post.status)");
    expect(pv).toContain("<AttemptHistory targetId={t.id} dark />");
    expect(pv).toContain("nextTryWords(");
    const na = src("components/home/NeedsAttention.tsx");
    expect(na).toContain('api<{ issues: Issue[] }>("/api/issues")');
    expect(na).toContain("onSendingWake(");
    expect(na).toContain('aria-controls="attn-list"');
    expect(na).not.toMatch(/setInterval|transition-all|[\u2013\u2014]/);
  });
});
