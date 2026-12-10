/**
 * R1426: Bluesky publisher (atproto XRPC, app password). Text limits and facet byte offsets, photo fitting, the
 * sign-in that keeps no password, refresh rotation, the exact createdAt lookup that stops a second post, the
 * video flow, delete by rkey and the https-only, public-host-only rule for a server a person names. No network.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { resolver } from "../lib/net/assert-public";
import { fetchTransportForTests, pinnedTransport } from "../lib/net/pinned-fetch";
import {
  BlueskyPublisher,
  BSKY_IMAGE_MAX_BYTES,
  blueskyRkey,
  fitImage,
  forgetPdsCache,
  parseBlueskyRef,
  publicHttpsOrigin,
  rememberPds,
  xrpcFailure,
} from "../lib/social/bluesky";
import { blueskyPostUrl, blueskyText, blueskyTextIssue, detectFacets, graphemeCount, isAppPasswordShape, jwtExpiry, utf8Length } from "../lib/social/bluesky-text";
import { verifyBluesky } from "../lib/social/credentials";
import type { AccountContext, MediaContext, PublishContext } from "../lib/social/types";

const realFetch = globalThis.fetch;
const realLookup = resolver.lookup;
const realSend = pinnedTransport.send;
beforeEach(() => {
  forgetPdsCache();
  pinnedTransport.send = fetchTransportForTests();
  resolver.lookup = async (host: string) => [{ address: /private|internal/.test(host) ? "10.0.0.5" : "93.184.216.34" }];
});
afterEach(() => {
  globalThis.fetch = realFetch;
  pinnedTransport.send = realSend;
  resolver.lookup = realLookup;
});

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function mockFetch(handler: (c: Call, i: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    let body: unknown = null;
    if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    } else if (init.body) body = "<bytes>";
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const c: Call = { url, method: (init.method ?? "GET").toUpperCase(), headers, body };
    calls.push(c);
    return handler(c, calls.length - 1);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const xrpc = (url: string) => new URL(url).pathname.replace("/xrpc/", "");
/** What a PDS answers getRecord for a key with nothing under it. */
const notFound = () => json({ error: "RecordNotFound", message: "Could not locate record" }, 400);

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const PDS = "https://pds.example.test";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp: number, extra: Record<string, unknown> = {}) => `${b64({ alg: "ES256K" })}.${b64({ exp, sub: DID, ...extra })}.sig`;
const acct = (over: Partial<AccountContext> = {}) => ({ id: "acc1", platformUserId: DID, username: "@me.example.test", accessToken: "access-1", refreshToken: "refresh-1", ...over }) as AccountContext;
function ctx(over: Partial<PublishContext> = {}) {
  const refs: string[] = [];
  const c: PublishContext = { account: acct(), media: null, format: "text", items: [], content: { caption: "Shipping day", hashtags: "#build" }, attempt: 0, checkpoint: async (r) => void refs.push(r), ...over };
  return { c, refs };
}
function media(over: Partial<MediaContext> & { bytes?: Buffer } = {}): MediaContext {
  const bytes = over.bytes ?? Buffer.from("x");
  return {
    id: "m1",
    mimeType: "image/jpeg",
    size: bytes.length,
    width: 100,
    height: 100,
    publicUrl: async () => "https://cdn.example.test/m1",
    open: async () => ({ stream: (await import("node:stream")).Readable.from([bytes]), size: bytes.length }),
    readAll: async () => bytes,
    ...over,
  };
}
const facetText = (text: string, f: { index: { byteStart: number; byteEnd: number } }) => Buffer.from(text).subarray(f.index.byteStart, f.index.byteEnd).toString();

describe("R1426 text: graphemes, bytes and facets", () => {
  test("the post is the caption (or description) with the hashtags under it", () => {
    expect(blueskyText({ caption: " Hi ", hashtags: "#a" })).toBe("Hi\n\n#a");
    expect(blueskyText({ caption: "", description: "Desc" })).toBe("Desc");
  });

  test("300 graphemes is the cap, counted as people see them", () => {
    expect(blueskyTextIssue("a".repeat(300))).toBeNull();
    expect(blueskyTextIssue("a".repeat(301))).toMatch(/300 characters/);
    expect(graphemeCount("👨‍👩‍👧")).toBe(1);
    expect(graphemeCount("👍🏽")).toBe(1);
  });

  test("3000 bytes is a cap too: 300 family emoji fit the grapheme count but not the bytes", () => {
    const fam = "👨‍👩‍👧".repeat(300);
    expect(graphemeCount(fam)).toBe(300);
    expect(utf8Length(fam)).toBeGreaterThan(3000);
    expect(blueskyTextIssue(fam)).toMatch(/too long for Bluesky/);
  });

  test("facets carry UTF-8 byte offsets around emoji and CJK, end exclusive", async () => {
    const text = "日本語 👋 see https://example.test/a?b=1. Hi @alice.example.test #ローンチ #2024 #go!";
    const facets = await detectFacets(text, async (h) => (h === "alice.example.test" ? "did:plc:alice" : null));
    const got = facets.map((f) => [facetText(text, f), f.features[0]]);
    expect(got).toEqual([
      ["https://example.test/a?b=1", { $type: "app.bsky.richtext.facet#link", uri: "https://example.test/a?b=1" }],
      ["@alice.example.test", { $type: "app.bsky.richtext.facet#mention", did: "did:plc:alice" }],
      ["#ローンチ", { $type: "app.bsky.richtext.facet#tag", tag: "ローンチ" }],
      ["#go", { $type: "app.bsky.richtext.facet#tag", tag: "go" }],
    ]);
    for (let i = 1; i < facets.length; i++) expect(facets[i].index.byteStart).toBeGreaterThanOrEqual(facets[i - 1].index.byteEnd);
    expect(facets[0].index.byteStart).toBe(utf8Length("日本語 👋 see "));
  });

  test("a mention that doesn't resolve stays plain text", async () => {
    expect(await detectFacets("hey @nobody.example.test", async () => null)).toEqual([]);
  });

  test("app password shape is the reference PDS one (four groups of four)", () => {
    expect(isAppPasswordShape("abcd-efgh-2345-ijkl")).toBe(true);
    expect(isAppPasswordShape(" ABCD-EFGH-2345-IJKL ")).toBe(true);
    expect(isAppPasswordShape("my-real-password")).toBe(false);
    expect(isAppPasswordShape("abcd-efgh-1890-ijkl")).toBe(false);
  });

  test("post links use the handle, else the DID", () => {
    expect(blueskyPostUrl("me.example.test", "3kabc")).toBe("https://bsky.app/profile/me.example.test/post/3kabc");
    expect(blueskyPostUrl(DID, "3kabc")).toBe(`https://bsky.app/profile/${DID}/post/3kabc`);
  });
});

describe("R1426 photos fit the 2,000,000-byte blob cap", () => {
  test("a big photo is re-encoded as JPEG under the cap", async () => {
    const big = await sharp({ create: { width: 3000, height: 3000, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 60 } } }).png().toBuffer();
    expect(big.length).toBeGreaterThan(BSKY_IMAGE_MAX_BYTES);
    const out = await fitImage(big, "image/png", { width: 3000, height: 3000 });
    expect(out.data.length).toBeLessThanOrEqual(BSKY_IMAGE_MAX_BYTES);
    expect(out.mimeType).toBe("image/jpeg");
    expect(Math.max(out.width!, out.height!)).toBeLessThanOrEqual(2000);
  }, 60_000);

  test("a photo that already fits goes as it is", async () => {
    const small = Buffer.from("tiny");
    expect((await fitImage(small, "image/png")).data).toBe(small);
  });

  test("a file that isn't a photo is refused, not sent", async () => {
    await expect(fitImage(Buffer.alloc(BSKY_IMAGE_MAX_BYTES + 1, 1), "image/jpeg")).rejects.toMatchObject({ code: "MEDIA_REJECTED", retryable: false });
  });
});

describe("R1426 sign in with an app password", () => {
  test("createSession result keeps tokens, never the password", async () => {
    const access = jwt(Math.floor(Date.now() / 1000) + 7200);
    const refresh = jwt(Math.floor(Date.now() / 1000) + 90 * 86400);
    const calls = mockFetch((c) => {
      if (xrpc(c.url) === "com.atproto.server.createSession")
        return json({ did: DID, handle: "me.bsky.social", accessJwt: access, refreshJwt: refresh, didDoc: { id: DID, service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }] } });
      throw new Error(`unexpected ${c.url}`);
    });
    const r = await verifyBluesky({ identifier: "@Me.bsky.social", appPassword: "abcd-efgh-2345-ijkl" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(calls[0].url).toBe("https://bsky.social/xrpc/com.atproto.server.createSession");
    expect(calls[0].body).toEqual({ identifier: "me.bsky.social", password: "abcd-efgh-2345-ijkl" });
    expect(r.profile).toMatchObject({ platformUserId: DID, username: "@me.bsky.social", accessToken: access, refreshToken: refresh, metadata: { pds: PDS } });
    expect(r.profile.expiresAt?.getTime()).toBe(jwtExpiry(access)!.getTime());
    expect(JSON.stringify(r.profile)).not.toContain("abcd-efgh-2345-ijkl");
  });

  test("display name and avatar come from the public profile when it answers", async () => {
    mockFetch((c) => {
      if (xrpc(c.url) === "com.atproto.server.createSession")
        return json({ did: DID, handle: "me.bsky.social", accessJwt: jwt(2e9), refreshJwt: jwt(2e9), didDoc: { id: DID, service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }] } });
      if (xrpc(c.url) === "app.bsky.actor.getProfile") return json({ did: DID, displayName: " Me ", avatar: "https://cdn.example.test/a.jpg" });
      throw new Error(`unexpected ${c.url}`);
    });
    expect(await verifyBluesky({ identifier: "me.bsky.social", appPassword: "abcd-efgh-2345-ijkl" })).toMatchObject({ ok: true, profile: { displayName: "Me", avatar: "https://cdn.example.test/a.jpg" } });
  });

  test("the account password is refused before any call", async () => {
    const calls = mockFetch(() => json({}));
    const r = await verifyBluesky({ identifier: "me.bsky.social", appPassword: "hunter2hunter2" });
    expect(r).toMatchObject({ ok: false, code: "BAD_CREDENTIALS" });
    expect(calls.length).toBe(0);
  });

  test("wrong password, a sign-in code and a suspended account each get their own code", async () => {
    const answer = { body: {} as unknown, status: 401 };
    mockFetch(() => json(answer.body, answer.status));
    answer.body = { error: "AuthenticationRequired", message: "Invalid identifier or password" };
    expect(await verifyBluesky({ identifier: "me.bsky.social", appPassword: "abcd-efgh-2345-ijkl" })).toMatchObject({ ok: false, code: "BAD_CREDENTIALS" });
    answer.body = { error: "AuthFactorTokenRequired", message: "A sign in code has been sent" };
    expect(await verifyBluesky({ identifier: "me.bsky.social", appPassword: "abcd-efgh-2345-ijkl" })).toMatchObject({ ok: false, code: "TWO_FACTOR_REQUIRED" });
    answer.body = { error: "AccountTakedown" };
    expect(await verifyBluesky({ identifier: "me.bsky.social", appPassword: "abcd-efgh-2345-ijkl" })).toMatchObject({ ok: false, code: "SUSPENDED" });
    answer.status = 429;
    answer.body = { error: "RateLimitExceeded" };
    expect(await verifyBluesky({ identifier: "me.bsky.social", appPassword: "abcd-efgh-2345-ijkl" })).toMatchObject({ ok: false, code: "RATE_LIMITED", status: 429 });
  });

  test("a server the person names must be https and public", async () => {
    const calls = mockFetch(() => json({}));
    for (const service of ["http://pds.example.test", "https://127.0.0.1", "https://localhost", "https://169.254.169.254", "https://pds.private.example.test", "https://user:pw@pds.example.test"]) {
      const r = await verifyBluesky({ identifier: "me.example.test", appPassword: "abcd-efgh-2345-ijkl", service });
      expect(r).toMatchObject({ ok: false, code: "SERVER_NOT_ALLOWED" });
    }
    expect(calls.length).toBe(0);
    expect(await publicHttpsOrigin("https://pds.example.test/some/path")).toBe(PDS);
  });

  test("a PDS from a DID document that points somewhere private is refused", async () => {
    mockFetch((c) => {
      if (xrpc(c.url) === "com.atproto.identity.resolveHandle") return json({ did: DID });
      if (c.url === `https://plc.directory/${DID}`) return json({ id: DID, service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.internal.example.test" }] });
      throw new Error(`unexpected ${c.url}`);
    });
    expect(await verifyBluesky({ identifier: "me.example.test", appPassword: "abcd-efgh-2345-ijkl" })).toMatchObject({ ok: false, code: "SERVER_NOT_ALLOWED" });
  });

  test("a self-hosted account signs in at its own PDS", async () => {
    const calls = mockFetch((c) => {
      if (xrpc(c.url) === "com.atproto.identity.resolveHandle") return json({ did: DID });
      if (c.url === `https://plc.directory/${DID}`) return json({ id: DID, service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }] });
      if (c.url === `${PDS}/xrpc/com.atproto.server.createSession`) return json({ did: DID, handle: "me.example.test", accessJwt: jwt(2e9), refreshJwt: jwt(2e9) });
      throw new Error(`unexpected ${c.url}`);
    });
    expect(await verifyBluesky({ identifier: "me.example.test", appPassword: "abcd-efgh-2345-ijkl" })).toMatchObject({ ok: true, profile: { metadata: { pds: PDS } } });
    expect(calls.some((x) => x.url === `${PDS}/xrpc/com.atproto.server.createSession`)).toBe(true);
    expect(calls.some((x) => x.url.startsWith("https://bsky.social/"))).toBe(false);
  });
});

describe("R1426 tokens", () => {
  test("refresh rotates both tokens with the refresh token as bearer", async () => {
    rememberPds(DID, PDS);
    const calls = mockFetch(() => json({ did: DID, handle: "me.example.test", accessJwt: jwt(2e9), refreshJwt: "refresh-2" }));
    const r = await new BlueskyPublisher().refreshToken(acct());
    expect(calls[0].url).toBe(`${PDS}/xrpc/com.atproto.server.refreshSession`);
    expect(calls[0].headers.authorization).toBe("Bearer refresh-1");
    expect(r).toMatchObject({ refreshToken: "refresh-2", expiresAt: new Date(2e12) });
  });

  test("ExpiredToken and InvalidToken mean reconnect, never retried", async () => {
    rememberPds(DID, PDS);
    mockFetch(() => json({ error: "ExpiredToken", message: "Token has been revoked" }, 400));
    await expect(new BlueskyPublisher().refreshToken(acct())).rejects.toMatchObject({ code: "AUTH_EXPIRED", retryable: false });
    const e = await xrpcFailure(json({ error: "InvalidToken" }, 400), "x");
    expect(e).toMatchObject({ code: "AUTH_EXPIRED", retryable: false });
  });

  test("429 waits for ratelimit-reset; 5xx is retryable; a bad embed is not", async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 60);
    const rl = await xrpcFailure(json({ error: "RateLimitExceeded" }, 429, { "ratelimit-reset": reset }), "x");
    expect(rl).toMatchObject({ code: "RATE_LIMITED", retryable: true });
    expect(rl.retryAfterMs!).toBeGreaterThan(50_000);
    expect(await xrpcFailure(json({}, 502), "x")).toMatchObject({ code: "PLATFORM_DOWN", retryable: true });
    expect(await xrpcFailure(json({ error: "InvalidRequest", message: "bad embed" }, 400), "x")).toMatchObject({ code: "MEDIA_REJECTED", retryable: false });
  });
});

describe("R1426 publish: once, and found again after a lost answer", () => {
  test("a text post: no call at upload, putRecord with facets and the ref's createdAt", async () => {
    rememberPds(DID, PDS);
    const p = new BlueskyPublisher();
    const { c } = ctx({ content: { caption: "Read https://example.test", hashtags: "#ship" } });
    const none = mockFetch(() => {
      throw new Error("no call expected");
    });
    const ref = await p.upload(c);
    expect(none.length).toBe(0);
    const createdAt = (parseBlueskyRef(ref) as { createdAt: string }).createdAt;
    const calls = mockFetch((x) => (xrpc(x.url) === "com.atproto.repo.putRecord" ? json({ uri: `at://${DID}/app.bsky.feed.post/3kabc`, cid: "c" }) : notFound()));
    const r = await p.publish(c, ref);
    expect(r).toEqual({ state: "published", platformPostId: `at://${DID}/app.bsky.feed.post/3kabc`, url: "https://bsky.app/profile/me.example.test/post/3kabc" });
    const body = calls.find((x) => xrpc(x.url) === "com.atproto.repo.putRecord")!.body as { repo: string; record: Record<string, unknown> };
    expect(body.repo).toBe(DID);
    expect(body.record).toMatchObject({ $type: "app.bsky.feed.post", text: "Read https://example.test\n\n#ship", createdAt });
    expect(body.record.embed).toBeUndefined();
    expect((body.record.facets as unknown[]).length).toBe(2);
  });

  test("a story is refused; too long is refused, never cut", async () => {
    const p = new BlueskyPublisher();
    await expect(p.upload(ctx({ format: "story", media: media() }).c)).rejects.toMatchObject({ code: "MEDIA_REJECTED" });
    await expect(p.upload(ctx({ content: { caption: "a".repeat(301) } }).c)).rejects.toMatchObject({ code: "MEDIA_REJECTED", retryable: false });
  });

  test("findExisting reads the record under its key and needs our createdAt and our words", async () => {
    rememberPds(DID, PDS);
    const createdAt = "2026-12-09T10:00:00.000Z";
    const p = new BlueskyPublisher();
    const { c } = ctx();
    const key = blueskyRkey(createdAt, `account:${DID}:Shipping day\n\n#build`);
    let under: Record<string, unknown> | null = { text: "Shipping day\n\n#build", createdAt };
    const calls = mockFetch((x) => {
      const q = new URL(x.url).searchParams;
      if (xrpc(x.url) !== "com.atproto.repo.getRecord" || q.get("rkey") !== key) return notFound();
      return under ? json({ uri: `at://${DID}/app.bsky.feed.post/${key}`, value: under }) : notFound();
    });
    expect(await p.findExisting(c, { since: new Date(0), uploadRef: `bsky:${createdAt}` })).toEqual({ platformPostId: `at://${DID}/app.bsky.feed.post/${key}`, url: `https://bsky.app/profile/me.example.test/post/${key}` });
    expect(calls.every((x) => xrpc(x.url) === "com.atproto.repo.getRecord")).toBe(true);
    under = { text: "other words", createdAt };
    expect(await p.findExisting(c, { since: new Date(0), uploadRef: `bsky:${createdAt}` })).toBeNull();
    under = { text: "Shipping day\n\n#build", createdAt: "2026-12-09T10:00:00.001Z" };
    expect(await p.findExisting(c, { since: new Date(0), uploadRef: `bsky:${createdAt}` })).toBeNull();
  });

  test("a lost answer is looked up, never sent twice", async () => {
    rememberPds(DID, PDS);
    const p = new BlueskyPublisher();
    const { c } = ctx();
    const ref = await p.upload(c);
    const repo = new Map<string, unknown>();
    let creates = 0;
    mockFetch((x) => {
      if (xrpc(x.url) === "com.atproto.repo.putRecord") {
        creates++;
        const b = x.body as { rkey: string; record: unknown };
        repo.set(b.rkey, b.record);
        throw new TypeError("fetch failed");
      }
      const key = new URL(x.url).searchParams.get("rkey")!;
      if (xrpc(x.url) === "com.atproto.repo.getRecord") return repo.has(key) ? json({ uri: `at://${DID}/app.bsky.feed.post/${key}`, value: repo.get(key) }) : notFound();
      return json({}, 404);
    });
    await expect(p.publish(c, ref)).rejects.toThrow();
    const key = [...repo.keys()][0];
    // What the queue does next (reconciled / getStatus): look, find it, record it.
    const hit = await p.findExisting(c, { since: new Date(0), uploadRef: ref });
    expect(hit?.platformPostId).toBe(`at://${DID}/app.bsky.feed.post/${key}`);
    expect(await p.getStatus(c, ref)).toMatchObject({ state: "published", platformPostId: `at://${DID}/app.bsky.feed.post/${key}` });
    expect(creates).toBe(1);
  });

  test("not found after a lost answer: notConfirmed, still no second send", async () => {
    rememberPds(DID, PDS);
    let creates = 0;
    mockFetch((x) => {
      if (xrpc(x.url) === "com.atproto.repo.putRecord") creates++;
      return notFound();
    });
    const r = await new BlueskyPublisher().getStatus(ctx().c, "bsky:2026-12-09T10:00:00.000Z");
    expect(r).toMatchObject({ state: "failed", code: "UNKNOWN" });
    expect(creates).toBe(0);
  });

  test("a stale ref gets a fresh createdAt, saved before the post, only on the first ask", async () => {
    rememberPds(DID, PDS);
    const p = new BlueskyPublisher();
    const old = "bsky:2026-01-01T00:00:00.000Z";
    const calls = mockFetch((x) => (xrpc(x.url) === "com.atproto.repo.getRecord" ? notFound() : json({ uri: `at://${DID}/app.bsky.feed.post/3k1` })));
    const { c, refs } = ctx();
    await p.publish(c, old);
    expect(refs.length).toBe(1);
    const fresh = (parseBlueskyRef(refs[0]) as { createdAt: string }).createdAt;
    const put = calls.find((x) => xrpc(x.url) === "com.atproto.repo.putRecord")!;
    expect(((put.body as { record: { createdAt: string } }).record.createdAt)).toBe(fresh);
    const again = ctx({ publishRequestedAt: new Date() });
    await p.publish(again.c, old);
    expect(again.refs.length).toBe(0);
  });

  test("photos: each blob is uploaded right before the post, under the cap, with alt text", async () => {
    rememberPds(DID, PDS);
    const big = await sharp({ create: { width: 2500, height: 2500, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 60 } } }).png().toBuffer();
    const a = media({ id: "a", mimeType: "image/png", bytes: big, width: 2500, height: 2500, altText: "A chart" });
    const b = media({ id: "b", bytes: Buffer.from("small-jpeg") });
    const p = new BlueskyPublisher();
    const { c } = ctx({ format: "carousel", media: a, items: [a, b] });
    const none = mockFetch(() => {
      throw new Error("no call expected");
    });
    const ref = await p.upload(c);
    expect(none.length).toBe(0);
    expect(ref.startsWith("bskyimg:")).toBe(true);
    const sizes: number[] = [];
    const calls = mockFetch((x) => {
      if (xrpc(x.url) === "com.atproto.repo.uploadBlob") {
        sizes.push(Number(x.headers["content-length"] ?? 0));
        return json({ blob: { $type: "blob", ref: { $link: `b${sizes.length}` }, mimeType: x.headers["content-type"], size: 1 } });
      }
      if (xrpc(x.url) === "com.atproto.repo.getRecord") return notFound();
      return json({ uri: `at://${DID}/app.bsky.feed.post/3kimg` });
    });
    await p.publish(c, ref);
    expect(calls.map((x) => xrpc(x.url))).toEqual(["com.atproto.repo.uploadBlob", "com.atproto.repo.uploadBlob", "com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(calls[0].headers["content-type"]).toBe("image/jpeg");
    const embed = (calls[3].body as { record: { embed: { $type: string; images: { alt: string }[] } } }).record.embed;
    expect(embed.$type).toBe("app.bsky.embed.images");
    expect(embed.images.map((i) => i.alt)).toEqual(["A chart", ""]);
  }, 60_000);

  test("five photos are refused before anything is sent", async () => {
    const items = [1, 2, 3, 4, 5].map((i) => media({ id: `p${i}` }));
    await expect(new BlueskyPublisher().upload(ctx({ format: "carousel", media: items[0], items }).c)).rejects.toMatchObject({ code: "MEDIA_REJECTED" });
  });
});

describe("R1426 video", () => {
  const vid = () => media({ id: "v1", mimeType: "video/mp4", bytes: Buffer.alloc(1000, 1), duration: 30, width: 1080, height: 1920 });

  test("limits checked, service token for the PDS, upload, then poll the job and post once", async () => {
    rememberPds(DID, PDS);
    const order: string[] = [];
    let polls = 0;
    const calls = mockFetch((x) => {
      const m = xrpc(x.url);
      order.push(m);
      if (m === "com.atproto.server.getServiceAuth") return json({ token: "svc" });
      if (m === "app.bsky.video.getUploadLimits") return json({ canUpload: true, remainingDailyVideos: 20 });
      if (m === "app.bsky.video.uploadVideo") return json({ jobId: "job1", state: "JOB_STATE_CREATED" });
      if (m === "app.bsky.video.getJobStatus") return json({ jobStatus: polls++ === 0 ? { jobId: "job1", state: "JOB_STATE_ENCODING" } : { jobId: "job1", state: "JOB_STATE_COMPLETED", blob: { $type: "blob", ref: { $link: "vb" }, mimeType: "video/mp4", size: 1000 } } });
      if (m === "com.atproto.repo.getRecord") return notFound();
      if (m === "com.atproto.repo.putRecord") return json({ uri: `at://${DID}/app.bsky.feed.post/3kvid` });
      return json({}, 404);
    });
    const p = new BlueskyPublisher();
    const { c } = ctx({ format: "video", media: vid(), items: [vid()] });
    const ref = await p.upload(c);
    expect(parseBlueskyRef(ref)).toMatchObject({ kind: "video", jobId: "job1" });
    expect(order).toEqual(["com.atproto.server.getServiceAuth", "app.bsky.video.getUploadLimits", "com.atproto.server.getServiceAuth", "app.bsky.video.uploadVideo"]);
    const auth = calls.filter((x) => xrpc(x.url) === "com.atproto.server.getServiceAuth").map((x) => new URL(x.url).searchParams);
    expect(auth[0].get("aud")).toBe("did:web:video.bsky.app");
    expect(auth[1].get("aud")).toBe("did:web:pds.example.test");
    expect(auth[1].get("lxm")).toBe("com.atproto.repo.uploadBlob");
    const up = new URL(calls.find((x) => xrpc(x.url) === "app.bsky.video.uploadVideo")!.url);
    expect(up.searchParams.get("did")).toBe(DID);
    expect(await p.publish(c, ref)).toEqual({ state: "processing", ref });
    const r = await p.getStatus(c, ref);
    expect(r).toMatchObject({ state: "published", platformPostId: `at://${DID}/app.bsky.feed.post/3kvid` });
    const rec = calls.find((x) => xrpc(x.url) === "com.atproto.repo.putRecord")!.body as { record: { embed: Record<string, unknown> } };
    expect(rec.record.embed).toMatchObject({ $type: "app.bsky.embed.video", aspectRatio: { width: 1080, height: 1920 } });
    expect(calls.filter((x) => xrpc(x.url) === "com.atproto.repo.putRecord").length).toBe(1);
  });

  test("canUpload false refuses with Bluesky's words and uploads nothing", async () => {
    rememberPds(DID, PDS);
    const calls = mockFetch((x) => {
      const m = xrpc(x.url);
      if (m === "com.atproto.server.getServiceAuth") return json({ token: "svc" });
      if (m === "app.bsky.video.getUploadLimits") return json({ canUpload: false, message: "Daily video limit reached" });
      return json({}, 500);
    });
    await expect(new BlueskyPublisher().upload(ctx({ format: "video", media: vid(), items: [vid()] }).c)).rejects.toMatchObject({ code: "RATE_LIMITED", message: "Daily video limit reached", retryable: false });
    expect(calls.some((x) => xrpc(x.url) === "app.bsky.video.uploadVideo")).toBe(false);
  });

  test("over 10 minutes, over 300 MB or not MP4 is refused up front", () => {
    const p = new BlueskyPublisher();
    expect(p.validateMedia({ mimeType: "video/mp4", size: 1, duration: 601 })[0].level).toBe("error");
    expect(p.validateMedia({ mimeType: "video/mp4", size: 300_000_001 })[0].level).toBe("error");
    expect(p.validateMedia({ mimeType: "video/quicktime", size: 1 })[0].level).toBe("error");
    expect(p.validateMedia({ mimeType: "video/mp4", size: 1, duration: 600 })).toEqual([]);
  });

  test("a failed job fails the post", async () => {
    rememberPds(DID, PDS);
    mockFetch(() => json({ jobStatus: { jobId: "j", state: "JOB_STATE_FAILED", error: "bad codec" } }));
    expect(await new BlueskyPublisher().getStatus(ctx({ format: "video", media: vid() }).c, "bskyvid:2026-12-09T10:00:00.000Z:j")).toMatchObject({ state: "failed", code: "MEDIA_REJECTED" });
  });
});

describe("R1426 delete", () => {
  test("deleteRecord by the uri's rkey", async () => {
    rememberPds(DID, PDS);
    const calls = mockFetch(() => json({}));
    await new BlueskyPublisher().delete(acct(), `at://${DID}/app.bsky.feed.post/3kdel`);
    expect(calls[0].url).toBe(`${PDS}/xrpc/com.atproto.repo.deleteRecord`);
    expect(calls[0].body).toEqual({ repo: DID, collection: "app.bsky.feed.post", rkey: "3kdel" });
    expect(calls[0].headers.authorization).toBe("Bearer access-1");
  });

  test("an id that isn't a post uri is refused", async () => {
    mockFetch(() => json({}));
    await expect(new BlueskyPublisher().delete(acct(), "12345")).rejects.toMatchObject({ code: "UNKNOWN" });
  });
});
