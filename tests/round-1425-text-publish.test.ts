/**
 * R1425: text-only posts. X, Threads, Facebook and LinkedIn take the words alone (no upload call before the post,
 * no media in the body); Instagram, YouTube and TikTok refuse them. A lost answer is looked up by the words, only
 * from the first publish request on, and a post is never sent twice. Video, photo and carousel contexts are unchanged.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as realRegistry from "../lib/social/registry";
import { XPublisher } from "../lib/social/x";
import { ThreadsPublisher } from "../lib/social/threads";
import { FacebookPublisher } from "../lib/social/facebook";
import { LinkedInPublisher } from "../lib/social/linkedin";
import { MockPublisher } from "../lib/social/mock";
import { mainMedia, notConfirmed, sameText, textRef, textSince, type AccountContext, type PublishContext, type RemoteState, type SocialPublisher } from "../lib/social/types";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; method: string; body: Record<string, unknown> | string | null };
/** R1506: Telegram's files go as a hand-written multipart form that streams; read it back as the FormData it is. */
async function formOf(init: RequestInit) {
  if (init.body instanceof FormData) return init.body;
  const type = (init.headers as Record<string, string> | undefined)?.["content-type"] ?? "";
  if (!(init.body instanceof ReadableStream) || !type.startsWith("multipart/form-data")) return null;
  return new Request("https://form.test/", { method: "POST", headers: { "content-type": type }, body: await new Response(init.body).arrayBuffer() }).formData();
}
function mockFetch(handler: (c: Call, i: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    let body: Call["body"] = null;
    const form = await formOf(init);
    if (init.body instanceof URLSearchParams) body = Object.fromEntries(init.body);
    else if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    } else if (form) body = Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === "string" ? v : "<blob>"]));
    else if (init.body) body = "<bytes>";
    const c: Call = { url, method: (init.method ?? "GET").toUpperCase(), body };
    calls.push(c);
    return handler(c, calls.length - 1);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const noFetch = () => mockFetch(() => {
  throw new Error("no network call expected");
});

const acct = (id = "me1", username = "@me") => ({ id: "acc1", platformUserId: id, username, accessToken: "tok" }) as AccountContext;
function ctx(over: Partial<PublishContext> = {}) {
  const refs: string[] = [];
  const c: PublishContext = { account: acct(), media: null, format: "text", items: [], content: { caption: "Shipping day", hashtags: "#build" }, attempt: 0, checkpoint: async (r) => void refs.push(r), ...over };
  return { c, refs };
}
const asked = new Date("2026-12-09T10:00:00.000Z");
const iso = (msFromAsked: number) => new Date(asked.getTime() + msFromAsked).toISOString();

describe("R1425 shared helpers", () => {
  test("a text ref is made from the words, without a call", () => {
    expect(textRef("xtext:", "a")).toMatch(/^xtext:[0-9a-f]{16}$/);
    expect(textRef("xtext:", "a")).toBe(textRef("xtext:", "a"));
    expect(textRef("xtext:", "a")).not.toBe(textRef("xtext:", "b"));
  });
  test("the lookup window starts two minutes before the first publish request", () => {
    expect(textSince(ctx({ publishRequestedAt: asked }).c).toISOString()).toBe("2026-12-09T09:58:00.000Z");
    const now = new Date("2026-12-09T12:00:00.000Z");
    expect(textSince(ctx().c, now).toISOString()).toBe("2026-12-09T11:58:00.000Z");
  });
  test("words match through the platform's escaping, link shortening and spacing; other words don't", () => {
    expect(sameText("Tom & Jerry <3", "Tom &amp; Jerry &lt;3")).toBe(true);
    expect(sameText("Read https://example.test/a now", "Read https://t.co/abc123 now")).toBe(true);
    expect(sameText("one\n\ntwo", "one two")).toBe(true);
    expect(sameText("one two", "one three")).toBe(false);
    expect(sameText("one", undefined)).toBe(false);
  });
  test("a text post has no main media: the media formats say so instead of crashing", () => {
    expect(() => mainMedia(ctx().c)).toThrow("No photo or video");
    expect(notConfirmed("X")).toEqual({ state: "failed", code: "UNKNOWN", message: "X didn't confirm the post. Check your profile before you send it again." });
  });
});

describe("R1425 X text posts", () => {
  test("upload makes no call; publish sends the words with no media key", async () => {
    const x = new XPublisher();
    const up = noFetch();
    const { c } = ctx();
    const ref = await x.upload(c);
    expect(ref.startsWith("xtext:")).toBe(true);
    expect(up.length).toBe(0);
    const calls = mockFetch(() => json({ data: { id: "t1" } }, 201));
    const r = await x.publish(c, ref);
    expect(r).toEqual({ state: "published", platformPostId: "t1", url: "https://x.com/me/status/t1" });
    expect(calls.length).toBe(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe("https://api.x.com/2/tweets");
    expect(calls[0].body).toEqual({ text: "Shipping day" });
  });
  test("a lost answer is found by its words from the request on; the same words from before don't count; it never posts", async () => {
    const x = new XPublisher();
    const { c } = ctx({ publishRequestedAt: asked });
    const ref = textRef("xtext:", "Shipping day");
    let calls = mockFetch(() => json({ data: [{ id: "old", text: "Shipping day", created_at: iso(-10 * 60_000) }, { id: "new", text: "Shipping  day", created_at: iso(5_000) }] }));
    expect(await x.getStatus(c, ref)).toEqual({ state: "published", platformPostId: "new", url: "https://x.com/me/status/new" });
    expect(calls.length).toBe(1);
    expect(calls[0].method).toBe("GET");
    const u = new URL(calls[0].url);
    expect(u.pathname).toBe("/2/users/me1/tweets");
    expect(u.searchParams.get("start_time")).toBe("2026-12-09T09:58:00.000Z");
    calls = mockFetch(() => json({ data: [{ id: "old", text: "Shipping day", created_at: iso(-10 * 60_000) }, { id: "other", text: "Something else", created_at: iso(5_000) }] }));
    expect(await x.getStatus(c, ref)).toEqual(notConfirmed("X"));
    expect(calls.every((k) => k.method === "GET")).toBe(true);
  });
  test("out of credit on the lookup: OUT_OF_CREDITS, and the error says to look before sending again", async () => {
    const x = new XPublisher();
    mockFetch(() => json({ title: "CreditsDepleted", type: "https://api.x.com/2/problems/credits-depleted" }, 402));
    const e = (await x.getStatus(ctx({ publishRequestedAt: asked }).c, textRef("xtext:", "Shipping day")).catch((err) => err)) as { code: string; technical: string };
    expect(e.code).toBe("OUT_OF_CREDITS");
    expect(e.technical).toContain("X didn't confirm the post. Check your profile before you send it again.");
  });
  test("X refusing the same words again is DUPLICATE", async () => {
    const x = new XPublisher();
    mockFetch(() => json({ detail: "You are not allowed to create a Tweet with duplicate content.", status: 403 }, 403));
    const e = (await x.publish(ctx().c, textRef("xtext:", "Shipping day")).catch((err) => err)) as { code: string };
    expect(e.code).toBe("DUPLICATE");
  });
});

describe("R1425 Threads text posts", () => {
  test("a TEXT container with the words and nothing else, then threads_publish", async () => {
    const th = new ThreadsPublisher();
    const { c, refs } = ctx();
    let calls = mockFetch(() => json({ id: "c1" }));
    const ref = await th.upload(c);
    expect(ref).toBe("c1");
    expect(refs).toEqual(["c1"]);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe("https://graph.threads.net/v1.0/me1/threads");
    expect(calls[0].body).toEqual({ media_type: "TEXT", text: "Shipping day\n\n#build", access_token: "tok" });
    calls = mockFetch((k) => (k.url.includes("fields=status") ? json({ status: "FINISHED" }) : k.url.endsWith("/threads_publish") ? json({ id: "p1" }) : json({ permalink: "https://www.threads.net/@me/post/p1" })));
    expect(await th.publish(c, ref)).toEqual({ state: "published", platformPostId: "p1", url: "https://www.threads.net/@me/post/p1" });
    const posts = calls.filter((k) => k.method === "POST");
    expect(posts.length).toBe(1);
    expect(posts[0].body).toEqual({ creation_id: "c1", access_token: "tok" });
  });
  test("an already published container is looked up by its words from the request on, never published again", async () => {
    const th = new ThreadsPublisher();
    const { c } = ctx({ publishRequestedAt: asked });
    let calls = mockFetch((k) =>
      k.url.includes("fields=status") ? json({ status: "PUBLISHED" }) : json({ data: [{ id: "old", text: "Shipping day\n\n#build", timestamp: iso(-3600_000) }, { id: "p9", text: "Shipping day #build", permalink: "https://www.threads.net/@me/post/p9", timestamp: iso(2_000) }] }),
    );
    expect(await th.getStatus(c, "c1")).toEqual({ state: "published", platformPostId: "p9", url: "https://www.threads.net/@me/post/p9" });
    expect(calls.every((k) => k.method === "GET")).toBe(true);
    const look = new URL(calls[1].url);
    expect(look.pathname).toBe("/v1.0/me1/threads");
    expect(look.searchParams.get("since")).toBe("2026-12-08");
    calls = mockFetch((k) => (k.url.includes("fields=status") ? json({ status: "PUBLISHED" }) : json({ data: [{ id: "old", text: "Shipping day #build", timestamp: iso(-3600_000) }] })));
    expect(await th.getStatus(c, "c1")).toEqual(notConfirmed("Threads"));
    expect(calls.every((k) => k.method === "GET")).toBe(true);
  });
  test("other formats still have no lookup", async () => {
    const calls = noFetch();
    expect(await new ThreadsPublisher().findExisting(ctx({ format: "video" }).c, { since: asked })).toBeNull();
    expect(calls.length).toBe(0);
  });
});

describe("R1425 Facebook text posts", () => {
  test("upload makes no call; publish is a /feed post with the message only", async () => {
    const fb = new FacebookPublisher();
    const up = noFetch();
    const { c } = ctx({ account: acct("page1", "My Page") });
    const ref = await fb.upload(c);
    expect(ref.startsWith("fbtext:")).toBe(true);
    expect(up.length).toBe(0);
    const calls = mockFetch((k) => (k.method === "POST" ? json({ id: "page1_9" }) : json({ permalink_url: "https://www.facebook.com/page1/posts/9" })));
    expect(await fb.publish(c, ref)).toEqual({ state: "published", platformPostId: "page1_9", url: "https://www.facebook.com/page1/posts/9" });
    const posts = calls.filter((k) => k.method === "POST");
    expect(posts.length).toBe(1);
    expect(posts[0].url).toBe("https://graph.facebook.com/v21.0/page1/feed");
    expect(posts[0].body).toEqual({ message: "Shipping day\n\n#build", access_token: "tok" });
  });
  test("a lost answer is looked up in published_posts from the request on; it is never posted again", async () => {
    const fb = new FacebookPublisher();
    const { c } = ctx({ account: acct("page1", "My Page"), publishRequestedAt: asked });
    const ref = textRef("fbtext:", "Shipping day\n\n#build");
    let calls = mockFetch(() => json({ data: [{ id: "old", message: "Shipping day\n\n#build", created_time: "2026-12-09T09:00:00+0000" }, { id: "page1_7", message: "Shipping day\n\n#build", permalink_url: "https://www.facebook.com/page1/posts/7", created_time: "2026-12-09T10:00:03+0000" }] }));
    expect(await fb.getStatus(c, ref)).toEqual({ state: "published", platformPostId: "page1_7", url: "https://www.facebook.com/page1/posts/7" });
    const u = new URL(calls[0].url);
    expect(u.pathname.endsWith("/page1/published_posts")).toBe(true);
    expect(u.searchParams.get("since")).toBe(String(Math.floor(asked.getTime() / 1000) - 120));
    calls = mockFetch(() => json({ data: [{ id: "old", message: "Shipping day\n\n#build", created_time: "2026-12-09T09:00:00+0000" }] }));
    expect(await fb.getStatus(c, ref)).toEqual(notConfirmed("Facebook", "Page"));
    expect(calls.every((k) => k.method === "GET")).toBe(true);
  });
  test("an automatic re-run after an unconfirmed publish never sends it again", async () => {
    const calls = noFetch();
    const r = await new FacebookPublisher().publish(ctx({ publishRequestedAt: asked, publishUnconfirmed: true }).c, textRef("fbtext:", "x"));
    expect(r).toEqual(notConfirmed("Facebook", "Page"));
    expect(calls.length).toBe(0);
  });
});

describe("R1425 LinkedIn text posts", () => {
  test("upload makes no call; the post has commentary and no content key", async () => {
    const li = new LinkedInPublisher();
    const up = noFetch();
    const { c } = ctx({ account: acct("person1", "Me") });
    const ref = await li.upload(c);
    expect(ref.startsWith("litext:")).toBe(true);
    expect(up.length).toBe(0);
    const calls = mockFetch(() => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:42" } }));
    expect(await li.publish(c, ref)).toEqual({ state: "published", platformPostId: "urn:li:share:42", url: "https://www.linkedin.com/feed/update/urn:li:share:42" });
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe("https://api.linkedin.com/rest/posts");
    const body = calls[0].body as Record<string, unknown>;
    expect("content" in body).toBe(false);
    expect(body).toMatchObject({ author: "urn:li:person:person1", commentary: "Shipping day\n\n\\#build", visibility: "PUBLIC", lifecycleState: "PUBLISHED" });
  });
  test("no lookup is possible: a lost answer fails with 'check your profile' and nothing is sent", async () => {
    const li = new LinkedInPublisher();
    const calls = noFetch();
    const ref = textRef("litext:", "x");
    expect(await li.getStatus(ctx({ account: acct("person1") }).c, ref)).toEqual(notConfirmed("LinkedIn", "profile"));
    expect(await li.publish(ctx({ account: acct("person1"), publishRequestedAt: asked, publishUnconfirmed: true }).c, ref)).toEqual(notConfirmed("LinkedIn", "profile"));
    expect(calls.length).toBe(0);
  });
});

describe("R1425 practice publisher", () => {
  test("takes a text post like any other, and x-rejects turns it away as a repeat", async () => {
    const m = new MockPublisher("x");
    const { c } = ctx({ simulate: "smooth" });
    const ref = await m.upload(c);
    expect(ref.startsWith("mock-upload-x-")).toBe(true);
    const e = (await m.publish(ctx({ simulate: "x-rejects" }).c, ref).catch((err) => err)) as { code: string };
    expect(e.code).toBe("DUPLICATE");
  }, 15_000);
});

/* ---------------- through the worker, against the throwaway database ---------------- */

const g = globalThis as unknown as { __tbPub?: SocialPublisher; __queueBackend?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => g.__tbPub ?? realFor(p, a),
}));

class Spy implements SocialPublisher {
  constructor(readonly platform: SocialPublisher["platform"]) {}
  seen: PublishContext[] = [];
  async connect() { return { url: "", state: "" }; }
  async completeConnect(): Promise<never> { throw new Error("n/a"); }
  async refreshToken() { return { accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) }; }
  validateMedia() { return []; }
  async upload(c: PublishContext) { this.seen.push(c); return "up-1"; }
  async publish(): Promise<RemoteState> { return { state: "published", platformPostId: "p-1" }; }
  async getStatus(): Promise<RemoteState> { throw new Error("n/a"); }
  async delete() {}
}

type Job = { name: string; data: any };
let jobs: Job[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let runJob: typeof import("../lib/queue/handlers").runJob;
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ runJob } = await import("../lib/queue/handlers"));
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);
afterAll(() => {
  g.__tbPub = undefined;
  g.__queueBackend = previousBackend;
});
beforeEach(() => {
  jobs = [];
  g.__tbPub = undefined;
});

let n = 0;
async function textTarget(platform: string, caption: string, opts: { practice?: boolean; format?: string; mediaId?: string | null; userId?: string } = {}) {
  n++;
  const userId = opts.userId ?? (await db.user.create({ data: { name: "TB", email: `tb${n}-${Date.now()}@example.test`, passwordHash: "x" } })).id;
  const acc = await db.socialAccount.create({
    data: { userId, platform, platformUserId: opts.practice ? `mock-${platform}-${n}` : `${platform}-user-${n}`, username: "@me", accessToken: encrypt("tok"), status: "connected" },
  });
  const post = await db.post.create({ data: { userId, mediaId: opts.mediaId ?? null, format: opts.format ?? "text", title: "T", status: "publishing" } });
  const target = await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: acc.id, caption, platformStatus: "queued" } });
  return { userId, acc, post, target };
}
const job = (targetId: string, platform: string, simulate?: string) => ({ targetId, platform, simulate }) as any;
const fresh = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
async function drain(limit = 12) {
  for (let i = 0; i < limit && jobs.length; i++) {
    const j = jobs.shift()!;
    await runJob(j.name as any, j.data);
  }
}

describe("R1425 worker", () => {
  test("practice accounts: a text post goes out on X, Threads, Facebook and LinkedIn", async () => {
    const made = await Promise.all((["x", "threads", "facebook", "linkedin"] as const).map((p) => textTarget(p, "Hello from a text post", { practice: true })));
    await Promise.all(made.map(({ target }) => runJob("SOCIAL_UPLOAD", job(target.id, target.platform, "smooth"))));
    for (let round = 0; round < 6 && jobs.length; round++) {
      const batch = jobs.splice(0);
      await Promise.all(batch.map((j) => runJob(j.name as any, j.data)));
    }
    for (const { target } of made) {
      const t = await fresh(target.id);
      expect([t.platform, t.platformStatus, t.errorMessage]).toEqual([target.platform, "published", null]);
      expect(t.platformPostId ?? "").toStartWith("practice_");
    }
  }, 40_000);

  test("Instagram, YouTube and TikTok refuse a text post before any call", async () => {
    for (const p of ["instagram", "youtube", "tiktok"]) {
      const spy = new Spy(p as never);
      g.__tbPub = spy;
      const { target } = await textTarget(p, "Words only");
      await runJob("SOCIAL_UPLOAD", job(target.id, p));
      const t = await fresh(target.id);
      expect([t.platformStatus, t.errorCode, t.errorMessage]).toEqual(["failed", "MEDIA_REJECTED", "Instagram, YouTube and TikTok need a photo or a video."]);
      expect(spy.seen.length).toBe(0);
    }
  });

  test("words over the platform's limit are refused with the composer's message, and nothing is sent", async () => {
    const spy = new Spy("x");
    g.__tbPub = spy;
    const { target } = await textTarget("x", "a".repeat(281));
    await runJob("SOCIAL_UPLOAD", job(target.id, "x"));
    const t = await fresh(target.id);
    expect([t.platformStatus, t.errorCode]).toEqual(["failed", "MEDIA_REJECTED"]);
    expect(t.errorMessage).toBe("The X post is 1 character over its 280 character limit.");
    expect(spy.seen.length).toBe(0);
    const ok = await textTarget("x", "a".repeat(280));
    await runJob("SOCIAL_UPLOAD", job(ok.target.id, "x"));
    expect(spy.seen.length).toBe(1);
  });

  test("the publish context of a text post: no media, no items, the request time once asked", async () => {
    const spy = new Spy("threads");
    g.__tbPub = spy;
    const { target } = await textTarget("threads", "Words");
    await runJob("SOCIAL_UPLOAD", job(target.id, "threads"));
    const c = spy.seen[0];
    expect([c.format, c.media, c.items, c.cover, c.publishRequestedAt, c.publishUnconfirmed]).toEqual(["text", null, [], null, null, false]);
  });

  test("X: a lost answer is found by its words on the re-run; the post is sent once", async () => {
    g.__tbPub = new XPublisher();
    const { target } = await textTarget("x", "Lost answer test");
    let tweets = 0;
    let since = "";
    mockFetch((k) => {
      if (k.method === "POST" && k.url.endsWith("/2/tweets")) {
        tweets++;
        throw new TypeError("fetch failed");
      }
      since = new URL(k.url).searchParams.get("start_time") ?? "";
      return json({ data: [{ id: "t77", text: "Lost answer test", created_at: new Date().toISOString() }] });
    });
    await runJob("SOCIAL_UPLOAD", job(target.id, "x"));
    await drain();
    const t = await fresh(target.id);
    expect([t.platformStatus, t.platformPostId]).toEqual(["published", "t77"]);
    expect(tweets).toBe(1);
    expect(Date.parse(since)).toBe(t.publishRequestedAt!.getTime() - 120_000);
  }, 20_000);

  test("X: a repeat refusal is settled from the lookup when the post is there", async () => {
    g.__tbPub = new XPublisher();
    const { target } = await textTarget("x", "Already there");
    mockFetch((k) =>
      k.method === "POST" ? json({ detail: "You are not allowed to create a Tweet with duplicate content.", status: 403 }, 403) : json({ data: [{ id: "t5", text: "Already there", created_at: new Date().toISOString() }] }),
    );
    await runJob("SOCIAL_UPLOAD", job(target.id, "x"));
    await drain();
    const t = await fresh(target.id);
    expect([t.platformStatus, t.platformPostId]).toEqual(["published", "t5"]);
  });

  test("Facebook: a lost answer with nothing found fails with 'check your Page' and is not sent again", async () => {
    g.__tbPub = new FacebookPublisher();
    const { target } = await textTarget("facebook", "Page words");
    let feed = 0;
    mockFetch((k) => {
      if (k.method === "POST") {
        feed++;
        throw new TypeError("fetch failed");
      }
      return json({ data: [] });
    });
    await runJob("SOCIAL_UPLOAD", job(target.id, "facebook"));
    await drain();
    const t = await fresh(target.id);
    expect([t.platformStatus, t.errorCode, t.errorMessage]).toEqual(["failed", "UNKNOWN", "Facebook didn't confirm the post. Check your Page before you send it again."]);
    expect(feed).toBe(1);
  }, 20_000);

  test("LinkedIn: a lost answer fails with 'check your profile' and is not sent again", async () => {
    g.__tbPub = new LinkedInPublisher();
    const { target } = await textTarget("linkedin", "Profile words");
    let posts = 0;
    mockFetch(() => {
      posts++;
      throw new TypeError("fetch failed");
    });
    await runJob("SOCIAL_UPLOAD", job(target.id, "linkedin"));
    await drain();
    const t = await fresh(target.id);
    expect([t.platformStatus, t.errorCode, t.errorMessage]).toEqual(["failed", "UNKNOWN", "LinkedIn didn't confirm the post. Check your profile before you send it again."]);
    expect(posts).toBe(1);
  }, 20_000);

  test("LinkedIn: a 429 is a refusal, so the re-run sends it", async () => {
    g.__tbPub = new LinkedInPublisher();
    const { target } = await textTarget("linkedin", "Rate limited words");
    let posts = 0;
    mockFetch(() => {
      posts++;
      return posts === 1 ? json({ message: "slow down" }, 429) : new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:7" } });
    });
    await runJob("SOCIAL_UPLOAD", job(target.id, "linkedin"));
    await drain();
    const t = await fresh(target.id);
    expect([t.platformStatus, t.platformPostId]).toEqual(["published", "urn:li:share:7"]);
    expect(posts).toBe(2);
  }, 20_000);

  test("video, photo and carousel contexts are unchanged: media is the first item, items in order with alt text", async () => {
    const { userId } = await textTarget("instagram", "seed");
    const m = (mimeType: string, name: string) =>
      db.media.create({ data: { userId, originalFilename: name, storageKey: `tb/${Date.now()}-${Math.random()}-${name}`, mimeType, size: 1000, width: 1080, height: 1350, duration: mimeType.startsWith("video") ? 20 : null, status: "ready" } });
    const v = await m("video/mp4", "v.mp4");
    const a = await m("image/jpeg", "a.jpg");
    const b = await m("image/jpeg", "b.jpg");
    const cases: { format: string; mediaId: string; items: { mediaId: string; altText?: string }[]; want: string[]; alts: (string | null)[] }[] = [
      { format: "video", mediaId: v.id, items: [], want: [v.id], alts: [null] },
      { format: "photo", mediaId: a.id, items: [{ mediaId: a.id, altText: "first" }], want: [a.id], alts: ["first"] },
      { format: "carousel", mediaId: b.id, items: [{ mediaId: b.id }, { mediaId: a.id, altText: "second" }], want: [b.id, a.id], alts: [null, "second"] },
    ];
    for (const k of cases) {
      const spy = new Spy("instagram");
      g.__tbPub = spy;
      const { target, post } = await textTarget("instagram", "cap", { format: k.format, mediaId: k.mediaId, userId });
      for (const [position, it] of k.items.entries()) await db.postMedia.create({ data: { postId: post.id, mediaId: it.mediaId, position, altText: it.altText ?? null } });
      await runJob("SOCIAL_UPLOAD", job(target.id, "instagram"));
      const c = spy.seen[0];
      expect(c.format).toBe(k.format as never);
      expect(c.items!.map((i) => i.id)).toEqual(k.want);
      expect(c.items!.map((i) => i.altText)).toEqual(k.alts);
      expect(c.media).toBe(c.items![0]);
      expect([c.publishRequestedAt, c.publishUnconfirmed]).toEqual([null, false]);
    }
  });

  test("a media post whose file is gone fails clearly instead of crashing", async () => {
    const spy = new Spy("instagram");
    g.__tbPub = spy;
    const { target } = await textTarget("instagram", "cap", { format: "photo", mediaId: null });
    await runJob("SOCIAL_UPLOAD", job(target.id, "instagram"));
    const t = await fresh(target.id);
    expect([t.platformStatus, t.errorCode]).toEqual(["failed", "MEDIA_REJECTED"]);
    expect(spy.seen.length).toBe(0);
  });
});
