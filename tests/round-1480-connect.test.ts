/**
 * R1480 (simulated 100-user test): a personal Instagram account is told how to switch, the Accounts page says one
 * platform is enough, and support Pip answers "why didn't my post go out?" from the person's own failed places.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

const prompts: string[] = [];
const realCreative = await import("../lib/ai/creative");
mock.module("../lib/ai/creative", () => ({
  ...realCreative,
  gemini: async (_system: string, prompt: string) => {
    prompts.push(prompt);
    return { answer: "Instagram needs you to reconnect.", answered: true, needsHuman: false, faqIds: [] };
  },
}));

const { db } = await import("../lib/db");
const { env } = await import("../lib/env");
const ig = await import("../lib/social/instagram");
const keys = await import("../lib/social/keys");
const reason = await import("../lib/social/connect-reason");
const ctx = await import("../lib/support/context");
const bot = await import("../lib/support/bot");
const { targetErrorCopy } = await import("../components/shared/errorCopy");
const { keywordPlan } = await import("../lib/pip/plan");

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const view = src("components/settings/AccountsView.tsx");
const route = src("app/api/support/chat/route.ts");
const realFetch = globalThis.fetch;
const DASHES = /[\u2013\u2014]/;

afterAll(() => {
  globalThis.fetch = realFetch;
  keys.__setKeys(undefined);
});

describe("Instagram personal account", () => {
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  let meUrls: string[] = [];
  const stub = (me: Record<string, unknown>) => {
    meUrls = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://api.instagram.com/oauth/access_token")) return ok({ access_token: "SHORT-1", user_id: "1001" });
      if (url.startsWith("https://graph.instagram.com/access_token")) return ok({ access_token: "LONG-1", expires_in: 5183944 });
      if (url.includes("/me?")) {
        meUrls.push(url);
        return ok({ user_id: "1001", username: "someone", ...me });
      }
      if (url.includes("refresh_access_token")) return ok({ access_token: "LONG-2", expires_in: 5183944 });
      return new Response("not stubbed", { status: 500 });
    }) as typeof fetch;
  };
  beforeAll(() => keys.__setKeys({ instagram: { clientId: "1234", clientSecret: "secret" } } as never));
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("assertProfessional refuses only an account Instagram calls personal", () => {
    for (const t of ["PERSONAL", "personal", " Personal "]) expect(() => ig.assertProfessional(t)).toThrow(/personal Instagram account/);
    for (const t of ["BUSINESS", "MEDIA_CREATOR", "Business", "Media_Creator", undefined, null, ""]) expect(() => ig.assertProfessional(t)).not.toThrow();
  });

  test("a personal account is refused at connect and never returned as connected", async () => {
    stub({ account_type: "PERSONAL" });
    let err: unknown;
    await new ig.InstagramPublisher().completeConnect("CODE", "https://example.test/cb").catch((e) => (err = e));
    expect((err as { code?: string }).code).toBe("NOT_PROFESSIONAL");
    expect(reason.connectReason(err)).toBe("not_professional");
    expect(meUrls[0]).toContain("account_type");
  });

  test("Business, Creator and an unknown type still connect", async () => {
    for (const me of [{ account_type: "BUSINESS" }, { account_type: "MEDIA_CREATOR" }, {}]) {
      stub(me);
      const prof = await new ig.InstagramPublisher().completeConnect("CODE", "https://example.test/cb");
      expect(prof.accessToken).toBe("LONG-1");
    }
  });

  test("a personal account's token is refused too", async () => {
    stub({ account_type: "PERSONAL" });
    let err: unknown;
    await new ig.InstagramPublisher().connectWithToken("T".repeat(60)).catch((e) => (err = e));
    expect((err as { code?: string }).code).toBe("NOT_PROFESSIONAL");
  });

  test("the copy says how to switch, plainly", () => {
    expect(reason.NOT_PROFESSIONAL_COPY).toBe(
      "Instagram only lets apps post to Business or Creator accounts. Switching is free: in the Instagram app open Settings, then Account type and tools, then Switch to professional account. Then connect again.",
    );
    expect(DASHES.test(reason.NOT_PROFESSIONAL_COPY + reason.IG_ACCOUNT_HINT)).toBe(false);
    expect(view).toContain("not_professional: () => NOT_PROFESSIONAL_COPY,");
    expect(view).toContain('instagram: "Connect an Instagram Business or Creator account. Switching is free in the Instagram app.",');
  });

  test("unclear Instagram failures name the account type; clear ones and other platforms don't", () => {
    const line = "Some line.";
    expect(reason.connectFailLine("instagram", "exchange", line, true)).toBe(`${line} ${reason.IG_ACCOUNT_HINT}`);
    expect(reason.connectFailLine("instagram", "access_denied", line, true)).toContain("Business or Creator");
    expect(reason.connectFailLine("instagram", "something_new", line, false)).toContain("Business or Creator");
    expect(reason.connectFailLine("instagram", "not_professional", line, true)).toBe(line);
    expect(reason.connectFailLine("instagram", "config", line, true)).toBe(line);
    expect(reason.connectFailLine("youtube", "exchange", line, true)).toBe(line);
    expect(view).toContain("toast(connectFailLine(e, reason,");
  });

  test("a personal account never opens the app-keys detail box, and the cookie is still cleared", () => {
    const block = view.slice(view.indexOf("if (m) {"), view.indexOf('document.cookie = "outlly-connect-detail=; path=/; max-age=0";'));
    expect(block).toContain('if (reason !== "not_professional")');
  });
});

describe("Accounts page: one platform is enough", () => {
  test("one short line, only while nothing is connected", () => {
    expect(view).toContain('{!accounts.some((a) => a.status === "connected") && <p className="mt-3 max-w-xl text-sm font-medium">Start with one platform. You can add the rest any time.</p>}');
  });
});

describe("support Pip knows the person's failed posts", () => {
  let A = "";
  let B = "";
  let acctA1 = "";
  let acctA2 = "";
  let seq = 0;
  const now = new Date();
  const mkUser = async (tag: string) => {
    const email = `r1480-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}@test.dev`;
    return (await db.user.create({ data: { name: `R1480 ${tag}`, email, passwordHash: "x", emailVerifiedAt: new Date(), emailVerifiedFor: email } })).id;
  };
  const mkAcct = async (userId: string, platform: string) =>
    (await db.socialAccount.create({ data: { userId, platform, platformUserId: `r1480-${platform}-${++seq}-${Date.now()}`, username: "@tester", accessToken: "secret-token-value", status: "connected" } })).id;
  async function failed(userId: string, acct: string, platform: string, title: string, hoursAgo: number, over: { practice?: boolean; errorCode?: string } = {}) {
    seq++;
    const media = await db.media.create({ data: { userId, originalFilename: "a.mp4", storageKey: `r1480/${seq}-${Date.now()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 12, width: 1080, height: 1920, status: "ready" } });
    const post = await db.post.create({ data: { userId, mediaId: media.id, title, status: "failed" } });
    const t = await db.postTarget.create({
      data: { postId: post.id, platform, socialAccountId: acct, platformStatus: "failed", errorCode: over.errorCode ?? "MEDIA_REJECTED", errorMessage: "raw platform body 190 OAuthException", practice: !!over.practice },
    });
    await db.postTarget.update({ where: { id: t.id }, data: { updatedAt: new Date(now.getTime() - hoursAgo * 36e5) } });
    return t.id;
  }

  beforeAll(async () => {
    A = await mkUser("a");
    B = await mkUser("b");
    acctA1 = await mkAcct(A, "instagram");
    acctA2 = await mkAcct(A, "youtube");
    const acctB = await mkAcct(B, "instagram");
    for (let i = 0; i < 6; i++) await failed(A, acctA1, "instagram", `Reel number ${i}`, 2 + i);
    await failed(A, acctA2, "youtube", "Short on YouTube\nsecond line", 1, { errorCode: "AUTH_EXPIRED" });
    await failed(A, acctA1, "instagram", "Too old", 15 * 24);
    await failed(A, acctA1, "instagram", "Just practice", 0.5, { practice: true });
    await failed(B, acctB, "instagram", "Someone else's post", 0.2);
  });

  test("capped at 5, newest first, the owner's real places from the last 14 days only", async () => {
    const f = await ctx.failedFacts(A, null, now);
    expect(f.length).toBe(ctx.FAILED_FACTS_MAX);
    expect(ctx.FAILED_FACTS_MAX).toBe(5);
    expect(f[0]).toMatchObject({ platform: "youtube", title: "Short on YouTube", reason: targetErrorCopy("youtube", "AUTH_EXPIRED").title, button: "Reconnect YouTube" });
    expect(f.slice(1).map((x) => x.title)).toEqual(["Reel number 0", "Reel number 1", "Reel number 2", "Reel number 3"]);
    for (const x of f) expect(["Too old", "Just practice", "Someone else's post"]).not.toContain(x.title);
    expect(f[1].reason).toBe(targetErrorCopy("instagram", "MEDIA_REJECTED").title);
  });

  test("another user's places never show, and a limited teammate sees only their accounts", async () => {
    const b = await ctx.failedFacts(B, null, now);
    expect(b.map((x) => x.title)).toEqual(["Someone else's post"]);
    const scoped = await ctx.failedFacts(A, [acctA2], now);
    expect(scoped.map((x) => x.platform)).toEqual(["youtube"]);
    expect(await ctx.failedFacts(A, [], now)).toEqual([]);
  });

  test("the prompt block holds friendly words only: no ids, tokens or raw errors", async () => {
    const f = await ctx.failedFacts(A, null, now);
    const block = ctx.failedFactsBlock(f, now);
    expect(block).toContain('- YouTube: "Short on YouTube", failed 1 hour ago. Reason: YouTube needs you to reconnect. Button: Reconnect YouTube.');
    expect(block).toContain('- Instagram: "Reel number 0", failed 2 hours ago.');
    expect(block).toContain("**Content**");
    expect(block).toContain("**Fix it**");
    expect(block.split("\n").filter((l) => l.startsWith("- ")).length).toBe(5);
    for (const bad of [acctA1, acctA2, A, "secret-token-value", "OAuthException", "raw platform body"]) expect(block).not.toContain(bad);
    expect(DASHES.test(block)).toBe(false);
    expect(ctx.failedFactsBlock([], now)).toContain("(none)");
    const old = ctx.failedFactsBlock([{ platform: "x", title: "T", at: new Date(now.getTime() - 3 * 864e5), reason: "R.", button: "B" }], now);
    expect(old).toContain("failed 3 days ago");
  });

  test("the chat model gets the block when it is passed, and visitors never do", async () => {
    const saved = env.GEMINI_API_KEY;
    (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
    try {
      prompts.length = 0;
      const block = ctx.failedFactsBlock(await ctx.failedFacts(A, null, now), now);
      const r = await bot.answer("Why didn't my post go out?", [], "en", { signedIn: true, userId: A, ai: true, failed: block });
      expect(r.answer).toBe("Instagram needs you to reconnect.");
      expect(prompts.at(-1)).toContain(block);
      prompts.length = 0;
      await bot.answer("Why didn't my post go out?", [], "en", { signedIn: false, ai: true });
      expect(prompts.at(-1)).not.toContain("FAILED POSTS");
    } finally {
      (env as { GEMINI_API_KEY: string | undefined }).GEMINI_API_KEY = saved;
    }
  });

  test("the chat route builds it for the signed-in person with their scope, only when the model answers", () => {
    expect(route).toContain("const failed = me && ai\n    ? await failedFacts(me.id, me.scope).then((f) => failedFactsBlock(f)");
    expect(route).toContain("{ signedIn: !!me, userId: me?.id ?? null, page: b.page, ai, failed }");
    expect(src("components/shared/errorCopy.ts").trimStart().startsWith('"use client"')).toBe(false);
  });

  test("the question is not taken by the records planner", () => {
    expect(keywordPlan("Why didn't my post go out?")).toBeNull();
  });
});
