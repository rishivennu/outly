/**
 * R1435 S2: a first reply stored before X and Threads were counted their own way can be over the limit when it
 * is sent. The job does not call the platform; it keeps a true sentence on the target and leaves the post alone.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as realRegistry from "../lib/social/registry";
import type { SocialPublisher } from "../lib/social/types";
import { platformLength } from "../lib/domain";

const g = globalThis as unknown as { __r1435?: SocialPublisher; __queueBackend?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => g.__r1435 ?? realFor(p, a),
}));

let sent: string[] = [];
let jobs: string[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let handlers: typeof import("../lib/queue/handlers");
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string) => void jobs.push(name) };
  ({ db } = await import("../lib/db"));
  handlers = await import("../lib/queue/handlers");
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);
afterAll(() => {
  g.__r1435 = undefined;
  g.__queueBackend = previousBackend;
});
beforeEach(() => {
  sent = [];
  jobs = [];
  g.__r1435 = { postComment: async (_a: unknown, _id: string, text: string) => (sent.push(text), { id: "reply-1" }) } as unknown as SocialPublisher;
});

let n = 0;
async function fixture(platform: "x" | "threads", firstComment: string) {
  n++;
  const user = await db.user.create({ data: { name: "TL", email: `r1435-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1435/${n}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", publishedAt: new Date() } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `u${n}`, username: "@maker", accessToken: encrypt("tok"), status: "connected" } });
  const target = await db.postTarget.create({
    data: { postId: post.id, platform, socialAccountId: acct.id, caption: "hi", firstComment, platformStatus: "published", platformPostId: "live-1", publishedAt: new Date() },
  });
  return { post, target };
}
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });

describe("R1435 first reply over the limit at send time", () => {
  test("X: 200 Japanese characters (400 by X's count) are not sent and say why", async () => {
    const text = "あ".repeat(200);
    expect(platformLength("x", text)).toBe(400);
    const f = await fixture("x", text);
    await handlers.firstComment({ targetId: f.target.id, platform: "x" });
    const t = await target(f.target.id);
    expect(sent).toEqual([]);
    expect(t.firstCommentId).toBeNull();
    expect(t.firstCommentError).toBe("The reply was over X's limit, so it didn't go up. You can add it on X.");
    expect(t).toMatchObject({ platformStatus: "published", platformPostId: "live-1", errorCode: null });
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("published");
    expect(jobs).toEqual([]);
  });

  test("X: a reply right at the limit by X's count still goes up", async () => {
    const f = await fixture("x", "あ".repeat(140));
    await handlers.firstComment({ targetId: f.target.id, platform: "x" });
    expect(sent).toEqual(["あ".repeat(140)]);
    expect((await target(f.target.id)).firstCommentId).toBe("reply-1");
  });

  test("Threads: over 500 is not sent and says why; 500 goes up", async () => {
    const over = await fixture("threads", "a".repeat(501));
    await handlers.firstComment({ targetId: over.target.id, platform: "threads" });
    expect(sent).toEqual([]);
    expect((await target(over.target.id)).firstCommentError).toBe("The reply was over Threads' limit, so it didn't go up. You can add it on Threads.");
    const fits = await fixture("threads", "a".repeat(500));
    await handlers.firstComment({ targetId: fits.target.id, platform: "threads" });
    expect(sent).toEqual(["a".repeat(500)]);
  });

  test("the other failure words are unchanged", () => {
    expect(handlers.firstCommentFailure("x", "RATE_LIMITED")).toBe("X asked us to slow down, so the reply didn't go up. You can add it on X.");
    expect(handlers.firstCommentFailure("x", "NETWORK")).toBe("The reply didn't go up. You can add it on the platform.");
  });
});
