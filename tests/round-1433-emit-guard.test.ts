/**
 * R1433 review: an account.disconnected emit that fails (a failed import, or an emit that throws) must never fail
 * the publish failure handler or a take-down. lib/webhooks is replaced here with one whose emit throws.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realHooks from "../lib/webhooks";

const cookieApi = { get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} };
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
let emits = 0;
mock.module("../lib/webhooks", () => ({
  ...realHooks,
  emitAccountDisconnected: () => {
    emits++;
    throw new Error("emit broke");
  },
}));
const g = globalThis as unknown as { __queueBackend?: unknown };

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let handlers: typeof import("../lib/queue/handlers");
let socialKeys: typeof import("../lib/social/keys");
let savedBackend: unknown;

beforeAll(async () => {
  savedBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  handlers = await import("../lib/queue/handlers");
  socialKeys = await import("../lib/social/keys");
}, 60_000);
afterAll(() => {
  g.__queueBackend = savedBackend;
  socialKeys.__setKeys(undefined);
});

let n = 0;
const tag = () => `${Date.now().toString(36)}g${++n}`;
async function person() {
  const t = tag();
  const user = await db.user.create({ data: { name: `G${t}`, email: `r1433g-${t}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1433g/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  return { user, media };
}
const status = async (id: string) => (await db.socialAccount.findUniqueOrThrow({ where: { id } })).status;

describe("a failing account.disconnected emit", () => {
  test("the publish failure handler still records the failure and marks the account", async () => {
    const { user, media } = await person();
    const account = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-instagram-${tag()}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "publishing", title: "Clip", targets: { create: [{ platform: "instagram", socialAccountId: account.id, platformStatus: "queued" }] } }, include: { targets: true } });
    const before = emits;
    await handlers.runJob("SOCIAL_UPLOAD", { targetId: post.targets[0]!.id, platform: "instagram", simulate: "instagram-reconnect" });
    expect(emits).toBe(before + 1);
    const t = await db.postTarget.findUniqueOrThrow({ where: { id: post.targets[0]!.id } });
    expect(t.errorCode).toBe("AUTH_EXPIRED");
    expect(await status(account.id)).toBe("needs_reconnect");
  });

  test("a take-down still answers the platform's own error, not the emit's", async () => {
    const { user, media } = await person();
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "x", platformUserId: `real-x-${tag()}`, username: "@me", accessToken: encrypt("tok"), status: "connected" } });
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", title: "Live", targets: { create: [{ platform: "x", socialAccountId: acct.id, platformStatus: "published", platformPostId: "123", publishedAt: new Date() }] } }, include: { targets: true } });
    socialKeys.__setKeys({ x: { clientId: "cid", clientSecret: "sec" } } as never);
    const prev = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ title: "Unauthorized", status: 401 }), { status: 401 })) as unknown as typeof fetch;
    const before = emits;
    try {
      const { removeFromPlatform } = await import("../lib/social/remove");
      await expect(removeFromPlatform(user.id, post.targets[0]!.id, "delete")).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
    } finally {
      globalThis.fetch = prev;
      socialKeys.__setKeys(undefined);
    }
    expect(emits).toBe(before + 1);
    expect(await status(acct.id)).toBe("needs_reconnect");
  });

  test("every emit site carries the guard", async () => {
    const { readFileSync } = await import("node:fs");
    // R1619: the worker no longer emits itself; it calls markAccountAuth (lib/live/account.ts), the one writer.
    expect(readFileSync("lib/queue/handlers.ts", "utf8")).not.toContain("emitAccountDisconnected(");
    for (const f of ["lib/social/remove.ts", "lib/live/account.ts"]) {
      const line = readFileSync(f, "utf8").split(/\r?\n/).find((l) => l.includes("emitAccountDisconnected("))!;
      expect({ f, guarded: line.trimEnd().endsWith(".catch(() => {});") }).toEqual({ f, guarded: true });
    }
  });
});
