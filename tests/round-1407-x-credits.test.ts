/**
 * R1407: X API credit ran out. X is pay-per-use; with no credit left it answers HTTP 402 "credits-depleted" to every
 * billed call. Before this round that reached people as "Reading posts needs a paid X API tier" on the dashboard and
 * "Something got in the way" on a failed post, and nobody on the admin side heard about it.
 * - httpFailure: 402 is OUT_OF_CREDITS, never retried on its own.
 * - Every place that shows a target or inbox code says the X app behind the connection ran out of API credit.
 * - The X dashboard stores a marker when its posts read is refused for credit and deletes it when a read goes through.
 * - The Watchdog's X publishing check is critical while the marker is there, and points at console.x.com.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { db } from "../lib/db";
import { humanError } from "../lib/domain";
import { targetErrorCopy } from "../components/shared/errorCopy";
import { inboxReason } from "../components/inbox/InboxView";
import { replyFailure } from "../lib/inbox-state";
import { failureCopy, NEEDS_ACTION } from "../lib/retention/publishing-push";
import { recoveryActions } from "../lib/posts/recovery";
import { httpFailure, PublisherError } from "../lib/social/types";
import { __resetCreditsMemory, creditsKey, creditsOut, noteCredits } from "../lib/social/credits";
import { xDashboard, xPostsNote } from "../lib/live/x";
import { runCheck } from "../lib/health/checks";

const X402 = JSON.stringify({ billing_url: "https://console.x.com", detail: "credits depleted", status: 402, title: "Payment Required", type: "https://api.x.com/2/problems/credits-depleted" });
const SAID = /ran out of API credit/;

const clean = async () => {
  __resetCreditsMemory();
  await db.setting.deleteMany({ where: { key: creditsKey("x") } });
};
beforeEach(clean);
afterAll(clean);

describe("R1407 the code", () => {
  test("402 credits-depleted is OUT_OF_CREDITS, not retried on its own, with X's answer kept as the detail", async () => {
    const e = await httpFailure(new Response(X402, { status: 402, statusText: "Payment Required" }), "x posts");
    expect(e.code).toBe("OUT_OF_CREDITS");
    expect(e.retryable).toBe(false);
    expect(e.technical).toContain("credits-depleted");
  });
  test("the neighbours keep their codes", async () => {
    expect((await httpFailure(new Response("", { status: 401 }), "x")).code).toBe("AUTH_EXPIRED");
    expect((await httpFailure(new Response('{"detail":"This endpoint requires a paid tier"}', { status: 403 }), "x")).code).toBe("FORBIDDEN");
    expect((await httpFailure(new Response("", { status: 404 }), "x")).code).toBe("UNKNOWN");
  });
});

describe("R1407 the words", () => {
  test("a failed post card says X ran out of API credit, not 'Something got in the way'", () => {
    for (const c of [humanError("x", "OUT_OF_CREDITS"), targetErrorCopy("x", "OUT_OF_CREDITS")]) {
      expect(c.title).toMatch(SAID);
      expect(c.title).toContain("X app behind your connection");
      expect(c.title).not.toContain("Something got in the way");
      expect(c.kind).toBe("retry");
    }
  });
  test("the failure push / email says the same, and it is not something the creator has to fix", () => {
    expect(failureCopy("x", "OUT_OF_CREDITS").body).toMatch(SAID);
    expect(NEEDS_ACTION).not.toContain("OUT_OF_CREDITS");
  });
  test("the calendar offers a later time first, then a retry", () => {
    expect(recoveryActions({ platform: "x", status: "failed", errorCode: "OUT_OF_CREDITS" }).map((a) => a.kind)).toEqual(["reschedule", "retry"]);
  });
  test("inbox: comments that can't load and a reply that wasn't sent say why", () => {
    expect(inboxReason("x", "OUT_OF_CREDITS")).toMatch(SAID);
    const r = replyFailure(new PublisherError("OUT_OF_CREDITS", "API credits ran out", X402, false));
    expect(r.status).toBe(503);
    expect(r.code).toBe("OUT_OF_CREDITS");
    expect(r.message).toMatch(SAID);
    expect(r.message).toContain("wasn't sent");
  });
  test("the dashboard note no longer claims a paid X API tier", () => {
    expect(xPostsNote("OUT_OF_CREDITS")).toMatch(SAID);
    expect(xPostsNote("FORBIDDEN")).not.toMatch(/tier/);
    expect(xPostsNote(undefined)).toContain("Try Refresh");
    expect(readFileSync("lib/live/x.ts", "utf8")).not.toContain("paid X API tier");
  });
});

describe("R1407 the marker", () => {
  test("stored on a refusal, throttled, deleted when a billed call goes through", async () => {
    const t0 = Date.now();
    await noteCredits("x", true, "x posts: HTTP 402", t0);
    expect((await creditsOut("x"))?.at).toBe(t0);
    await noteCredits("x", true, "again", t0 + 60_000); // inside the throttle: no second write
    expect((await creditsOut("x"))?.at).toBe(t0);
    await noteCredits("x", false, undefined, t0 + 61_000);
    expect(await creditsOut("x")).toBeNull();
  });

  const ACCT = { id: "acct-r1407", platformUserId: "42", username: "@r1407", accessToken: "tok" };
  const realFetch = globalThis.fetch;
  const fakeX = (postsStatus: number) =>
    (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/users/me")) return new Response(JSON.stringify({ data: { id: "42", name: "R", username: "r1407", public_metrics: { followers_count: 3, following_count: 1, tweet_count: 2 } } }), { status: 200 });
      if (url.includes("/users/42/tweets")) return postsStatus === 200 ? new Response(JSON.stringify({ data: [] }), { status: 200 }) : new Response(X402, { status: postsStatus, statusText: "Payment Required" });
      return realFetch(input);
    }) as typeof fetch;

  test("the X dashboard: a refused posts read shows the credit note and stores the marker; the next good read deletes it", async () => {
    try {
      globalThis.fetch = fakeX(402);
      const d = await xDashboard(ACCT, 28);
      expect(d.notes[0].text).toMatch(SAID);
      expect(d.notes[0].detail).toContain("credits-depleted");
      expect(d.headline.find((h) => h.key === "followers")?.value).toBe(3); // the profile still loads
      expect(await creditsOut("x")).not.toBeNull();
      __resetCreditsMemory();
      globalThis.fetch = fakeX(200);
      const ok = await xDashboard(ACCT, 28);
      expect(ok.notes).toHaveLength(0);
      expect(await creditsOut("x")).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("Watchdog: X publishing is critical while the marker is there and points at console.x.com; fine again once it is gone", async () => {
    const now = new Date();
    const ctx = { now, origin: "http://localhost:3000", arg: "x", fetch: realFetch, deadlineMs: 9_000 };
    await noteCredits("x", true, "x posts: HTTP 402", now.getTime() - 12 * 60_000);
    const bad = await runCheck("publish", ctx);
    expect(bad.level).toBe("critical");
    expect(bad.detail).toContain("lack of credit (HTTP 402)");
    expect(bad.detail).toContain("12 min ago");
    expect(bad.detail).toContain("console.x.com");
    expect(bad.metrics?.creditsOut).toBe(1);
    __resetCreditsMemory();
    await noteCredits("x", false);
    const good = await runCheck("publish", ctx);
    expect(good.detail).not.toContain("HTTP 402");
    expect(good.metrics?.creditsOut).toBe(0);
  });

  test("the queue sets the marker on a refused post and a post going live clears it", () => {
    const src = readFileSync("lib/queue/handlers.ts", "utf8");
    expect(src).toMatch(/pe\.code === "OUT_OF_CREDITS"[\s\S]{0,300}noteCredits\(t\.platform as Platform, true/);
    expect(src).toMatch(/status === "published" && isPlatform\(t\.platform\)\) await import\("\.\.\/social\/credits"\)\.then\(\(m\) => m\.noteCredits\(t\.platform as Platform, false\)\)/);
  });
});
