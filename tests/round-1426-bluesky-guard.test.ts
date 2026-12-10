/**
 * R1426 review fixes: the guarded fetch for hosts a creator can influence (B1 DNS rebinding, B2 response caps, S3
 * upload deadlines), Bluesky failure details that never reach the creator as the platform's words (S4), refresh
 * rotation with compare-and-set (S1) and the deterministic record key that makes a resend the same post (S2).
 * No network: every request is a stubbed transport or is refused before it connects.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { resolver } from "../lib/net/assert-public";
import { cappedFetch, ERROR_MAX_BYTES, GuardedFetchError, JSON_MAX_BYTES, pinnedFetch, pinnedTransport, type RawResponse, type TransportRequest } from "../lib/net/pinned-fetch";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer as tlsServer, connect as tlsConnect } from "node:tls";
import type { AddressInfo } from "node:net";
import { blockedHostReason } from "../lib/net/public-host";
import { BlueskyPublisher, blueskyCreatedAt, blueskyRkey, bumpRkey, cleanRemote, forgetPdsCache, parseBlueskyRef, refreshSession, rememberPds, TID_MAX_MS, uploadDeadlineMs, xrpcFailure } from "../lib/social/bluesky";
import { verifyBluesky } from "../lib/social/credentials";
import { platformReason } from "../lib/client/failed-posts";
import { PublisherError, type PublishContext } from "../lib/social/types";

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const PDS = "https://pds.example.test";
const realLookup = resolver.lookup;
const realSend = pinnedTransport.send;
const realFetch = globalThis.fetch;

beforeEach(() => {
  forgetPdsCache();
  resolver.lookup = async () => [{ address: "93.184.216.34" }];
});
afterEach(() => {
  resolver.lookup = realLookup;
  pinnedTransport.send = realSend;
  globalThis.fetch = realFetch;
});

/** A transport that runs the guarded lookup as a socket would, records what would go on the wire, then answers. */
function wire(answer: (req: TransportRequest, body: string) => RawResponse | Promise<RawResponse>) {
  const sent: { url: string; body: string }[] = [];
  pinnedTransport.send = async (req) => {
    await new Promise<void>((ok, fail) => req.lookup(req.url.hostname, { all: true }, (e) => (e ? fail(e) : ok())));
    const body = req.body === undefined ? "" : typeof req.body === "string" ? req.body : `<${req.body.length} bytes>`;
    sent.push({ url: req.url.toString(), body });
    return answer(req, body);
  };
  return sent;
}
const raw = (status: number, chunks: AsyncIterable<Uint8Array> | Uint8Array[], onDestroy = () => {}): RawResponse => ({
  status,
  statusText: "",
  headers: new Headers({ "content-type": "application/json" }),
  body: Array.isArray(chunks) ? (async function* () { yield* chunks; })() : chunks,
  destroy: onDestroy,
});
const jsonRaw = (status: number, o: unknown) => raw(status, [new TextEncoder().encode(JSON.stringify(o))]);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp: number) => `${b64({ alg: "ES256K" })}.${b64({ exp, sub: DID })}.sig`;

describe("B1: the address checked is the address connected to", () => {
  test("a name that answers public, then 127.0.0.1: the second request is refused before a byte is sent", async () => {
    const answers = ["93.184.216.34", "127.0.0.1"];
    resolver.lookup = async () => [{ address: answers.shift() ?? "127.0.0.1" }];
    const sent = wire(() => jsonRaw(200, { ok: true }));
    expect((await pinnedFetch(`${PDS}/xrpc/a`, {}, { timeoutMs: 2000 })).status).toBe(200);
    const e = await pinnedFetch(`${PDS}/xrpc/b`, { method: "POST", body: "secret" }, { timeoutMs: 2000 }).catch((x) => x);
    expect(e).toBeInstanceOf(GuardedFetchError);
    expect(e.kind).toBe("unsafe_host");
    expect(sent.map((s) => s.url)).toEqual([`${PDS}/xrpc/a`]);
  });

  test("production transport (node:https): a rebinding between the early check and the sign-in is refused at connect", async () => {
    // publicHttpsOrigin's early check sees a public address; the socket's own lookup then sees loopback.
    const answers = ["93.184.216.34", "127.0.0.1"];
    let asked = 0;
    resolver.lookup = async () => (asked++, [{ address: answers.shift() ?? "127.0.0.1" }]);
    const r = await verifyBluesky({ identifier: "me.example.test", appPassword: "abcd-efgh-ijkl-mnop", service: "https://pds.rebind.test" });
    expect(r).toMatchObject({ ok: false, code: "SERVER_NOT_ALLOWED" });
    expect(asked).toBe(2);
    expect(JSON.stringify(r)).not.toContain("abcd-efgh-ijkl-mnop");
  });

  test("every answer must be public: one private address among public ones refuses the request", async () => {
    resolver.lookup = async () => [{ address: "93.184.216.34" }, { address: "10.1.2.3" }];
    const sent = wire(() => jsonRaw(200, {}));
    await expect(pinnedFetch(`${PDS}/x`, {}, { timeoutMs: 2000 })).rejects.toMatchObject({ kind: "unsafe_host" });
    expect(sent).toHaveLength(0);
  });

  test.each(["169.254.169.254", "::ffff:127.0.0.1", "::1", "100.64.0.1", "0.0.0.0", "fd00::1", "fe80::1"])("a DNS answer of %s is refused", async (address) => {
    resolver.lookup = async () => [{ address }];
    const sent = wire(() => jsonRaw(200, {}));
    await expect(pinnedFetch(`${PDS}/x`, {}, { timeoutMs: 2000 })).rejects.toMatchObject({ kind: "unsafe_host" });
    expect(sent).toHaveLength(0);
  });

  test.each(["https://169.254.169.254/latest/meta-data", "https://[::ffff:127.0.0.1]/x", "http://pds.example.test/x", "https://pds.example.test:8443/x", "https://u:p@pds.example.test/x"])("%s is refused before any lookup", async (url) => {
    let asked = 0;
    resolver.lookup = async () => (asked++, [{ address: "93.184.216.34" }]);
    await expect(pinnedFetch(url, {}, { timeoutMs: 2000 })).rejects.toMatchObject({ kind: "unsafe_host" });
    expect(asked).toBe(0);
  });

  test("a redirect is not followed: it is a failed answer", async () => {
    wire(() => ({ ...jsonRaw(302, {}), headers: new Headers({ location: "https://169.254.169.254/" }) }));
    const e = await refreshSession(PDS, "r").catch((x) => x);
    expect(e).toBeInstanceOf(PublisherError);
    expect(e.code).toBe("UNKNOWN");
  });
});

describe("B2: answers are read through a cap", () => {
  test("a 10 MB JSON answer stops at the cap, drops the connection and fails in plain words", async () => {
    let yielded = 0;
    let destroyed = false;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    wire(() =>
      raw(200, (async function* () {
        for (let i = 0; i < 160 && !destroyed; i++) {
          yielded++;
          yield chunk;
        }
      })(), () => void (destroyed = true)),
    );
    const e = await refreshSession(PDS, "r").catch((x) => x);
    expect(e).toBeInstanceOf(PublisherError);
    expect(e.code).toBe("UNKNOWN");
    expect(e.retryable).toBe(false);
    expect(e.message).toBe("The Bluesky server sent back far more than expected, so Outlly stopped reading.");
    expect(destroyed).toBe(true);
    expect(yielded * chunk.length).toBeLessThanOrEqual(JSON_MAX_BYTES + chunk.length);
  });

  test("an error body is cut at 64 KB, and the stored detail at 300 characters", async () => {
    wire(() => raw(400, [new TextEncoder().encode(JSON.stringify({ error: "InvalidRequest", message: "x".repeat(200_000) }))]));
    const r = await pinnedFetch(`${PDS}/x`, {}, { timeoutMs: 2000 });
    expect((await r.clone().arrayBuffer()).byteLength).toBe(ERROR_MAX_BYTES);
    const e = await xrpcFailure(r, "bluesky putRecord");
    expect(e.technical!.length).toBeLessThanOrEqual(300);
  });

  test("a slow drip past the deadline is cut off", async () => {
    let destroyed = false;
    wire(() =>
      raw(200, (async function* () {
        while (!destroyed) {
          await new Promise((r) => setTimeout(r, 50));
          yield new Uint8Array([0x20]);
        }
      })(), () => void (destroyed = true)),
    );
    const t0 = Date.now();
    const e = await pinnedFetch(`${PDS}/x`, {}, { timeoutMs: 300 }).catch((x) => x);
    expect(e).toMatchObject({ kind: "timeout", message: "The server took too long to answer." });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(destroyed).toBe(true);
  });

  test("a fixed host gets the same cap (cappedFetch)", async () => {
    globalThis.fetch = (async () => new Response(new Uint8Array(JSON_MAX_BYTES + 10), { status: 200 })) as unknown as typeof fetch;
    await expect(cappedFetch("https://public.api.bsky.app/xrpc/x", {}, { timeoutMs: 2000 })).rejects.toMatchObject({ kind: "too_large" });
  });

  test("a network failure's detail never repeats a bot token from the URL", async () => {
    const token = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    globalThis.fetch = (async (u: string) => {
      throw new TypeError(`Unable to connect to ${u}`);
    }) as unknown as typeof fetch;
    const e = await cappedFetch(`https://api.telegram.org/bot${token}/getMe`, {}, { timeoutMs: 2000 }).catch((x) => x);
    expect(e.kind).toBe("network");
    expect(`${e.message} ${e.technical}`).not.toContain(token);
  });

  test("S3: uploads get a deadline sized to what they send", () => {
    expect(uploadDeadlineMs(2_000_000)).toBe(64_000);
    expect(uploadDeadlineMs(300_000_000)).toBeGreaterThan(10 * 60_000);
    expect(uploadDeadlineMs(300_000_000)).toBeLessThan(11 * 60_000);
  });
});

describe("S4: a server's own words are never the creator's reason", () => {
  test("message is Outlly's; the detail is short, has no control characters, and its shown line is Outlly's", async () => {
    const said = "Your account is locked.\u0007\r\nVisit https://evil.example/fix to unlock it \u001b[31m now";
    const e = await xrpcFailure(new Response(JSON.stringify({ error: "InvalidRequest", message: said }), { status: 400 }), "bluesky putRecord");
    expect(e.message).toBe("Bluesky refused it. The technical details say why.");
    expect(e.technical!.length).toBeLessThanOrEqual(300);
    expect(e.technical).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(e.technical!.split("\n")[0]).toBe("bluesky putRecord: HTTP 400 InvalidRequest");
    const shown = platformReason(e.technical)!;
    expect(shown).not.toContain("evil");
    expect(shown).not.toContain("locked");
  });

  test("an error name that isn't a plain word is left out of the shown line", async () => {
    const e = await xrpcFailure(new Response(JSON.stringify({ error: "Go to evil.example now" }), { status: 400 }), "bluesky putRecord");
    expect(platformReason(e.technical)).toBe("bluesky putRecord: HTTP 400");
  });

  test("only error names from the lexicons Outlly handles reach the shown line", async () => {
    const odd = await xrpcFailure(new Response(JSON.stringify({ error: "PleaseSendBitcoinToMe" }), { status: 400 }), "bluesky putRecord");
    expect(platformReason(odd.technical)).toBe("bluesky putRecord: HTTP 400");
    const known = await xrpcFailure(new Response(JSON.stringify({ error: "InvalidSwap" }), { status: 400 }), "bluesky putRecord");
    expect(platformReason(known.technical)).toBe("bluesky putRecord: HTTP 400 InvalidSwap");
  });

  test("bidi overrides, zero-width marks and the BOM are taken out", () => {
    const s = "a\u202eb\u2066c\u2069d\u200be\u200ff\ufeffg\u202ah";
    expect(cleanRemote(s)).toBe("a b c d e f g h");
    expect(cleanRemote(s)).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
  });
});

describe("S2: a resend is the same record", () => {
  const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
  const S32 = "234567abcdefghijklmnopqrstuvwxyz";
  const decode = (k: string) => [...k].reduce((n, c) => n * BigInt(32) + BigInt(S32.indexOf(c)), BigInt(0));

  test("a valid TID: the createdAt in microseconds, a 10-bit clock id from the destination", () => {
    const at = "2026-12-09T10:11:12.345Z";
    const k = blueskyRkey(at, "target:t1");
    expect(k).toMatch(TID);
    expect(blueskyRkey(at, "target:t1")).toBe(k);
    const n = decode(k);
    expect(n >> BigInt(10)).toBe(BigInt(Date.parse(at)) * BigInt(1000));
    expect(n >> BigInt(63)).toBe(BigInt(0));
    const others = new Set(Array.from({ length: 50 }, (_, i) => blueskyRkey(at, `target:t${i}`)));
    expect(others.size).toBeGreaterThan(45);
  });

  test("timeout after the server took it, then a resend: one record, published with the right uri", async () => {
    rememberPds(DID, PDS);
    const records = new Map<string, unknown>();
    let puts = 0;
    wire((req, body) => {
      const m = req.url.pathname.replace("/xrpc/", "");
      if (m === "com.atproto.repo.putRecord") {
        puts++;
        const b = JSON.parse(body) as { rkey: string; record: unknown };
        records.set(b.rkey, b.record);
        if (puts === 1) throw new GuardedFetchError("timeout", "The server took too long to answer.", "putRecord: no full answer");
        return jsonRaw(200, { uri: `at://${DID}/app.bsky.feed.post/${b.rkey}`, cid: "c" });
      }
      const key = req.url.searchParams.get("rkey")!;
      if (m === "com.atproto.repo.getRecord") return records.has(key) ? jsonRaw(200, { uri: `at://${DID}/app.bsky.feed.post/${key}`, value: records.get(key) }) : jsonRaw(400, { error: "RecordNotFound" });
      return jsonRaw(404, { error: "NotFound" });
    });
    const createdAt = new Date().toISOString();
    const ctx = {
      account: { id: "a", platformUserId: DID, username: "@me.bsky.social", accessToken: "acc", refreshToken: "ref" },
      media: null,
      format: "text",
      content: { title: "", caption: "hello there", description: "", hashtags: "" },
      attempt: 0,
      targetId: "target-123",
      publishRequestedAt: new Date(),
    } as unknown as PublishContext;
    const p = new BlueskyPublisher();
    const first = await p.publish(ctx, `bsky:${createdAt}`).catch((x) => x);
    expect(first).toMatchObject({ code: "NETWORK", retryable: true });
    const again = await p.publish({ ...ctx, attempt: 1 }, `bsky:${createdAt}`);
    const rkey = blueskyRkey(createdAt, "target:target-123");
    expect(records.size).toBe(1);
    expect([...records.keys()]).toEqual([rkey]);
    expect(puts).toBe(1); // the resend found its own record under the key and wrote nothing
    expect(again).toMatchObject({ state: "published", platformPostId: `at://${DID}/app.bsky.feed.post/${rkey}`, url: `https://bsky.app/profile/me.bsky.social/post/${rkey}` });
  });

  test("the lookup reads the key itself, however many posts came after", async () => {
    rememberPds(DID, PDS);
    const createdAt = "2026-12-09T10:00:00.000Z";
    const rkey = blueskyRkey(createdAt, "target:t9");
    const sent = wire((req) =>
      req.url.searchParams.get("rkey") === rkey ? jsonRaw(200, { uri: `at://${DID}/app.bsky.feed.post/${rkey}`, value: { text: "hello there", createdAt } }) : jsonRaw(400, { error: "RecordNotFound" }),
    );
    const ctx = { account: { id: "a", platformUserId: DID, username: "@me.bsky.social", accessToken: "acc" }, content: { caption: "hello there" }, targetId: "t9" } as unknown as PublishContext;
    expect(await new BlueskyPublisher().findExisting(ctx, { since: new Date(0), uploadRef: `bsky:${createdAt}` })).toMatchObject({ platformPostId: `at://${DID}/app.bsky.feed.post/${rkey}` });
    expect(sent.map((x) => new URL(x.url).pathname)).toEqual(["/xrpc/com.atproto.repo.getRecord"]);
  });
});

describe("S2 re-review: two destinations on one key never replace each other", () => {
  // A fake PDS: one repo, putRecord writes under the key it is given, getRecord reads it back.
  function pds(opts: { loseFirstAnswerOf?: string } = {}) {
    const repo = new Map<string, Record<string, unknown>>();
    let lost = false;
    const puts: string[] = [];
    wire((req, body) => {
      const m = req.url.pathname.replace("/xrpc/", "");
      if (m === "com.atproto.repo.getRecord") {
        const key = req.url.searchParams.get("rkey")!;
        return repo.has(key) ? jsonRaw(200, { uri: `at://${DID}/app.bsky.feed.post/${key}`, cid: "c", value: repo.get(key) }) : jsonRaw(400, { error: "RecordNotFound", message: "Could not locate record" });
      }
      if (m === "com.atproto.repo.putRecord") {
        const b = JSON.parse(body) as { rkey: string; record: Record<string, unknown> };
        puts.push(b.rkey);
        repo.set(b.rkey, b.record);
        if (opts.loseFirstAnswerOf === b.record.text && !lost) {
          lost = true;
          throw new GuardedFetchError("timeout", "The server took too long to answer.", "putRecord: no full answer");
        }
        return jsonRaw(200, { uri: `at://${DID}/app.bsky.feed.post/${b.rkey}`, cid: "c" });
      }
      return jsonRaw(400, { error: "InvalidRequest" });
    });
    return { repo, puts };
  }
  const createdAt = new Date().toISOString();
  // Two target ids whose hashes share the first 10 bits, so their derived keys are the same.
  const [A, B] = (() => {
    const seen = new Map<string, string>();
    for (let i = 0; ; i++) {
      const id = `tgt-${i}`;
      const k = blueskyRkey(createdAt, `target:${id}`);
      if (seen.has(k)) return [seen.get(k)!, id];
      seen.set(k, id);
    }
  })();
  function ctxFor(targetId: string, caption: string, refs: string[]) {
    return {
      account: { id: "a", platformUserId: DID, username: "@me.bsky.social", accessToken: "acc", refreshToken: "ref" },
      media: null,
      format: "text",
      content: { title: "", caption, description: "", hashtags: "" },
      attempt: 0,
      targetId,
      publishRequestedAt: new Date(),
      checkpoint: async (r: string) => void refs.push(r),
    } as unknown as PublishContext;
  }

  test("forced collision: two records, two different uris; each resend still leaves two", async () => {
    expect(blueskyRkey(createdAt, `target:${A}`)).toBe(blueskyRkey(createdAt, `target:${B}`));
    rememberPds(DID, PDS);
    const { repo, puts } = pds();
    const p = new BlueskyPublisher();
    const refsA: string[] = [];
    const refsB: string[] = [];
    const a = await p.publish(ctxFor(A, "post A", refsA), `bsky:${createdAt}`);
    const b = await p.publish(ctxFor(B, "post B", refsB), `bsky:${createdAt}`);
    expect(a.state === "published" && b.state === "published").toBe(true);
    const ua = (a as { platformPostId: string }).platformPostId;
    const ub = (b as { platformPostId: string }).platformPostId;
    expect(ua).not.toBe(ub);
    expect(repo.size).toBe(2);
    expect([...repo.values()].map((r) => r.text).sort()).toEqual(["post A", "post B"]);
    // B moved to the next clock id and kept it in its ref; A never moved.
    expect(refsA).toEqual([]);
    expect(refsB).toHaveLength(1);
    const keyB = parseBlueskyRef(refsB[0])!.rkey!;
    expect(keyB).toBe(bumpRkey(blueskyRkey(createdAt, `target:${A}`)));
    expect(ub).toBe(`at://${DID}/app.bsky.feed.post/${keyB}`);
    // Resends, with the stored refs: same two records, no write.
    expect(await p.publish(ctxFor(A, "post A", []), `bsky:${createdAt}`)).toMatchObject({ platformPostId: ua });
    expect(await p.publish(ctxFor(B, "post B", []), refsB[0])).toMatchObject({ platformPostId: ub });
    // Even a resend from B's old ref (its key not saved) walks to its own record, never onto A's.
    expect(await p.publish(ctxFor(B, "post B", []), `bsky:${createdAt}`)).toMatchObject({ platformPostId: ub });
    expect(repo.size).toBe(2);
    expect(puts).toHaveLength(2);
    expect(await p.getStatus(ctxFor(B, "post B", []), refsB[0])).toMatchObject({ state: "published", platformPostId: ub });
    expect(await p.getStatus(ctxFor(B, "post B", []), `bsky:${createdAt}`)).toMatchObject({ state: "published", platformPostId: ub });
  });

  test("a collision plus a lost answer: the lookup finds B's own record, A stays", async () => {
    rememberPds(DID, PDS);
    const { repo, puts } = pds({ loseFirstAnswerOf: "post B" });
    const p = new BlueskyPublisher();
    const refsB: string[] = [];
    const a = await p.publish(ctxFor(A, "post A", []), `bsky:${createdAt}`);
    await expect(p.publish(ctxFor(B, "post B", refsB), `bsky:${createdAt}`)).rejects.toMatchObject({ code: "NETWORK" });
    expect(refsB).toHaveLength(1);
    const keyB = parseBlueskyRef(refsB[0])!.rkey!;
    const found = await p.findExisting(ctxFor(B, "post B", []), { since: new Date(0), uploadRef: refsB[0] });
    expect(found?.platformPostId).toBe(`at://${DID}/app.bsky.feed.post/${keyB}`);
    expect(found?.platformPostId).not.toBe((a as { platformPostId: string }).platformPostId);
    expect(await p.publish(ctxFor(B, "post B", []), refsB[0])).toMatchObject({ platformPostId: `at://${DID}/app.bsky.feed.post/${keyB}` });
    expect(repo.size).toBe(2);
    expect(puts).toHaveLength(2);
  });

  test("every key taken by other posts: refused in plain words, not retryable, nothing written", async () => {
    rememberPds(DID, PDS);
    const { repo, puts } = pds();
    let k = blueskyRkey(createdAt, `target:${A}`);
    for (let i = 0; i < 4; i++, k = bumpRkey(k)) repo.set(k, { text: `other ${i}`, createdAt });
    const e = await new BlueskyPublisher().publish(ctxFor(A, "post A", []), `bsky:${createdAt}`).catch((x) => x);
    expect(e).toMatchObject({ code: "UNKNOWN", retryable: false, message: "Bluesky already holds other posts where this one would go, so Outlly didn't send it rather than replace them." });
    expect(puts).toHaveLength(0);
  });

  test("a bump keeps the time and moves only the clock id, wrapping at 1024", () => {
    const S32 = "234567abcdefghijklmnopqrstuvwxyz";
    const decode = (x: string) => [...x].reduce((n, c) => n * BigInt(32) + BigInt(S32.indexOf(c)), BigInt(0));
    const k = blueskyRkey(createdAt, "target:x");
    const n = decode(k);
    const m = decode(bumpRkey(k));
    expect(m >> BigInt(10)).toBe(n >> BigInt(10));
    expect(m & BigInt(1023)).toBe(((n & BigInt(1023)) + BigInt(1)) % BigInt(1024));
    let w = k;
    for (let i = 0; i < 1024; i++) w = bumpRkey(w);
    expect(w).toBe(k);
  });

  test("SHOULD FIX 3: the last millisecond a TID can hold is taken, the next is refused", () => {
    const last = new Date(TID_MAX_MS - 1).toISOString();
    expect(blueskyRkey(last, "s")).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/);
    expect(() => blueskyRkey(new Date(TID_MAX_MS).toISOString(), "s")).toThrow(PublisherError);
    expect(() => blueskyRkey("1969-12-31T23:59:59.999Z", "s")).toThrow(PublisherError);
  });
});

describe("SHOULD FIX 4: documentation, site-local and discard ranges are refused", () => {
  test.each(["fec0::1", "feff:1::", "2001:db8::1", "2001:0db8:ffff::1", "100::", "100::1", "100:0:0:0:ffff::1", "198.51.100.7", "203.0.113.200", "::ffff:198.51.100.1"])("%s is refused", (h) => {
    expect(blockedHostReason(h)).not.toBeNull();
  });
  test.each(["2001:db9::1", "100:0:0:1::1", "1000::1", "198.51.101.1", "203.0.112.255", "203.0.114.1", "93.184.216.34", "2606:4700::1111"])("%s still passes", (h) => {
    expect(blockedHostReason(h)).toBeNull();
  });
});

describe("the real https transport against a local TLS server", () => {
  // A throwaway self-signed certificate (P-256), built here: no files, no network, no openssl.
  function selfSigned() {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const len = (n: number) => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
    const tlv = (tag: number, ...parts: Buffer[]) => {
      const body = Buffer.concat(parts);
      return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
    };
    const seq = (...p: Buffer[]) => tlv(0x30, ...p);
    const ecdsaSha256 = seq(Buffer.from("06082a8648ce3d040302", "hex"));
    const name = seq(tlv(0x31, seq(Buffer.from("0603550403", "hex"), tlv(0x0c, Buffer.from("local.test")))));
    const utc = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"));
    const tbs = seq(
      Buffer.from("a003020102", "hex"),
      Buffer.from("020101", "hex"),
      ecdsaSha256,
      name,
      seq(utc(new Date(Date.now() - 3600_000)), utc(new Date(Date.now() + 3600_000))),
      name,
      publicKey.export({ type: "spki", format: "der" }),
    );
    const der = seq(tbs, ecdsaSha256, tlv(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
    const pem = `-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`;
    return { key: privateKey.export({ type: "pkcs8", format: "pem" }) as string, cert: pem };
  }

  test("the socket reaches 127.0.0.1 and is dropped by the connect check before any request byte", async () => {
    const tcp: number[] = [];
    let secureBytes = 0;
    const server = tlsServer(selfSigned(), (s) => s.on("data", (d: Buffer) => (secureBytes += d.length)));
    server.on("connection", () => tcp.push(Date.now()));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const port = (server.address() as AddressInfo).port;
    try {
      // Control: the server does take bytes from a client that gets through.
      await new Promise<void>((ok, fail) => {
        const c = tlsConnect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => c.write("ping", () => setTimeout(() => (c.end(), ok()), 50)));
        c.on("error", fail);
      });
      expect(secureBytes).toBe(4);
      const before = tcp.length;
      // A lookup that lets loopback through stands in for one that missed it: the connect check must catch it.
      const permissive = ((_h: string, o: { all?: boolean }, cb: (e: Error | null, a: unknown, f?: number) => void) =>
        o?.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4)) as unknown as TransportRequest["lookup"];
      const e = await realSend({
        url: new URL(`https://local.test:${port}/xrpc/com.atproto.server.createSession`),
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier: "me", password: "SECRET-app-password" }),
        lookup: permissive,
        signal: new AbortController().signal,
      }).catch((x) => x);
      await new Promise((r) => setTimeout(r, 200));
      expect(e).toBeInstanceOf(GuardedFetchError);
      expect(e.kind).toBe("unsafe_host");
      expect(tcp.length).toBe(before + 1);
      expect(secureBytes).toBe(4);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe("S1: refresh rotation is compare-and-set", () => {
  let db: typeof import("../lib/db").db;
  let crypto: typeof import("../lib/crypto");
  let live: typeof import("../lib/live/account");
  const made: string[] = [];
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    crypto = await import("../lib/crypto");
    live = await import("../lib/live/account");
  }, 60_000);
  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: made } } });
  });
  async function account(refresh: string) {
    const t = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const user = await db.user.create({ data: { name: "S1", email: `r1426s1-${t}@test.dev`, passwordHash: "x" } });
    made.push(user.id);
    return db.socialAccount.create({
      data: { userId: user.id, platform: "bluesky", platformUserId: DID, username: "@me.bsky.social", accessToken: crypto.encrypt("old-access"), refreshToken: crypto.encrypt(refresh), tokenExpiresAt: new Date(Date.now() + 60_000) },
    });
  }
  const sentRefresh = (req: TransportRequest) => req.headers.authorization?.replace(/^Bearer /, "");

  test("another process saved a newer pair meanwhile: ours is not written, theirs is used", async () => {
    const acct = await account("R1");
    const winner = jwt(Math.floor(Date.now() / 1000) + 7200);
    wire(async () => {
      // The other process finished its refresh while ours was in flight.
      await db.socialAccount.update({ where: { id: acct.id }, data: { accessToken: crypto.encrypt(winner), refreshToken: crypto.encrypt("R-theirs"), tokenExpiresAt: new Date(Date.now() + 7200_000) } });
      return jsonRaw(200, { accessJwt: jwt(Math.floor(Date.now() / 1000) + 7200), refreshJwt: "R-ours" });
    });
    rememberPds(DID, PDS);
    const row = await live.freshAccount(acct);
    expect(crypto.decrypt(row.accessToken)).toBe(winner);
    expect(crypto.decrypt(row.refreshToken!)).toBe("R-theirs");
    const stored = await db.socialAccount.findUnique({ where: { id: acct.id } });
    expect(crypto.decrypt(stored!.refreshToken!)).toBe("R-theirs");
  });

  test("ExpiredToken with a refresh token rotated meanwhile: retried once with the stored one, still connected", async () => {
    const acct = await account("R1");
    const sent: string[] = [];
    const fresh = jwt(Math.floor(Date.now() / 1000) + 7200);
    wire(async (req) => {
      const r = sentRefresh(req)!;
      sent.push(r);
      if (r === "R1") {
        await db.socialAccount.update({ where: { id: acct.id }, data: { refreshToken: crypto.encrypt("R2") } });
        return jsonRaw(400, { error: "ExpiredToken", message: "Token has been revoked" });
      }
      return jsonRaw(200, { accessJwt: fresh, refreshJwt: "R3" });
    });
    rememberPds(DID, PDS);
    const row = await live.freshAccount(acct);
    expect(sent).toEqual(["R1", "R2"]);
    expect(row.status).toBe("connected");
    expect(crypto.decrypt(row.accessToken)).toBe(fresh);
    expect(crypto.decrypt(row.refreshToken!)).toBe("R3");
  });

  test("InvalidToken with nothing newer stored: AUTH_EXPIRED and the account needs reconnecting, one call only", async () => {
    const acct = await account("R1");
    const sent: string[] = [];
    wire(async (req) => (sent.push(sentRefresh(req)!), jsonRaw(400, { error: "InvalidToken" })));
    rememberPds(DID, PDS);
    await expect(live.freshAccount(acct)).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
    expect(sent).toEqual(["R1"]);
    expect((await db.socialAccount.findUnique({ where: { id: acct.id } }))!.status).toBe("needs_reconnect");
  });
});

describe("Re-review 2: putRecord never replaces, and one post never settles two destinations", () => {
  // A fake PDS that follows the real one (packages/pds/src/api/com/atproto/repo/putRecord.ts): with swapRecord null a
  // key that holds a different record is refused with 400 InvalidSwap, and an identical record is a no-op success.
  function pds(opts: { beforePut?: (rkey: string) => void; loseFirstPut?: boolean; ignoreSwap?: boolean } = {}) {
    const repo = new Map<string, Record<string, unknown>>();
    const puts: { rkey: string; swapRecord: unknown; wrote: boolean }[] = [];
    let lost = false;
    wire((req, body) => {
      const m = req.url.pathname.replace("/xrpc/", "");
      const uri = (k: string) => `at://${DID}/app.bsky.feed.post/${k}`;
      if (m === "com.atproto.repo.getRecord") {
        const key = req.url.searchParams.get("rkey")!;
        return repo.has(key) ? jsonRaw(200, { uri: uri(key), cid: "c", value: repo.get(key) }) : jsonRaw(400, { error: "RecordNotFound", message: "Could not locate record" });
      }
      if (m === "com.atproto.repo.putRecord") {
        const b = JSON.parse(body) as { rkey: string; record: Record<string, unknown>; swapRecord?: unknown };
        opts.beforePut?.(b.rkey);
        const cur = repo.get(b.rkey);
        if (cur && JSON.stringify(cur) === JSON.stringify(b.record)) {
          puts.push({ rkey: b.rkey, swapRecord: b.swapRecord, wrote: false });
          return jsonRaw(200, { uri: uri(b.rkey), cid: "c" });
        }
        if (cur && b.swapRecord === null && !opts.ignoreSwap) {
          puts.push({ rkey: b.rkey, swapRecord: b.swapRecord, wrote: false });
          return jsonRaw(400, { error: "InvalidSwap", message: "Record was at c" });
        }
        puts.push({ rkey: b.rkey, swapRecord: b.swapRecord, wrote: true });
        repo.set(b.rkey, b.record);
        if (opts.loseFirstPut && !lost) {
          lost = true;
          throw new GuardedFetchError("timeout", "The server took too long to answer.", "putRecord: no full answer");
        }
        return jsonRaw(200, { uri: uri(b.rkey), cid: "c", commit: { cid: "c2", rev: "r" } });
      }
      return jsonRaw(400, { error: "InvalidRequest" });
    });
    return { repo, puts };
  }
  // What the worker saves: the uri each destination settled on (PostTarget.platformPostId).
  const owners = new Map<string, string>();
  beforeEach(() => owners.clear());
  const save = (targetId: string, r: unknown) => {
    const uri = (r as { platformPostId?: string }).platformPostId;
    if (uri) owners.set(uri, targetId);
    return uri!;
  };
  const legacyAt = "2026-12-09T10:00:00.000Z";
  // Two target ids with the same 10 clock bits, so a millisecond-only createdAt gives them the same key.
  const [A, B] = (() => {
    const seen = new Map<string, string>();
    for (let i = 0; ; i++) {
      const id = `pair-${i}`;
      const k = blueskyRkey(legacyAt, `target:${id}`);
      if (seen.has(k)) return [seen.get(k)!, id];
      seen.set(k, id);
    }
  })();
  function ctxFor(targetId: string, refs: string[] = [], caption = "same words") {
    return {
      account: { id: "a", platformUserId: DID, username: "@me.bsky.social", accessToken: "acc", refreshToken: "ref" },
      media: null,
      format: "text",
      content: { title: "", caption, description: "", hashtags: "" },
      attempt: 0,
      targetId,
      publishRequestedAt: new Date(),
      checkpoint: async (r: string) => void refs.push(r),
      heldElsewhere: async (uri: string) => owners.has(uri) && owners.get(uri) !== targetId,
    } as unknown as PublishContext;
  }

  test("every putRecord carries swapRecord: null", async () => {
    rememberPds(DID, PDS);
    const { puts } = pds();
    await new BlueskyPublisher().publish(ctxFor(A), `bsky:${legacyAt}`);
    expect(puts).toEqual([{ rkey: blueskyRkey(legacyAt, `target:${A}`), swapRecord: null, wrote: true }]);
  });

  test("same words, same millisecond, same clock bits, sent at once: two records, two uris", async () => {
    rememberPds(DID, PDS);
    const { repo } = pds();
    const now = new Date("2026-12-09T10:00:00.123Z");
    const p = new BlueskyPublisher();
    const refA = await p.upload({ ...ctxFor(A), publishRequestedAt: null });
    const refB = await p.upload({ ...ctxFor(B), publishRequestedAt: null });
    // The upload refs are dated now; pin both to the same millisecond with each one's own microseconds.
    const atA = blueskyCreatedAt(ctxFor(A), now);
    const atB = blueskyCreatedAt(ctxFor(B), now);
    expect(parseBlueskyRef(refA)!.createdAt).toMatch(/\.\d{6}Z$/);
    expect(parseBlueskyRef(refB)!.createdAt).toMatch(/\.\d{6}Z$/);
    expect(atA.slice(0, 23)).toBe(atB.slice(0, 23));
    expect(atA).not.toBe(atB);
    expect(Date.parse(atA)).toBe(now.getTime());
    const [a, b] = await Promise.all([p.publish(ctxFor(A), `bsky:${atA}`), p.publish(ctxFor(B), `bsky:${atB}`)]);
    expect(save(A, a)).not.toBe(save(B, b));
    expect(repo.size).toBe(2);
    expect([...repo.values()].map((r) => r.createdAt).sort()).toEqual([atA, atB].sort());
  });

  test("an old millisecond ref, same words: the second destination never takes the first one's post", async () => {
    rememberPds(DID, PDS);
    const { repo, puts } = pds();
    const p = new BlueskyPublisher();
    const refsB: string[] = [];
    const ua = save(A, await p.publish(ctxFor(A), `bsky:${legacyAt}`));
    // B reads A's record under the shared key: its words and date, but A holds it, so B moves on.
    const ub = save(B, await p.publish(ctxFor(B, refsB), `bsky:${legacyAt}`));
    expect(ub).not.toBe(ua);
    expect(repo.size).toBe(2);
    expect(refsB).toHaveLength(1);
    expect(ub).toBe(`at://${DID}/app.bsky.feed.post/${parseBlueskyRef(refsB[0])!.rkey}`);
    expect(puts.filter((x) => x.wrote)).toHaveLength(2);
    // The lookups agree: B's old ref walks past A's post to its own.
    expect((await p.findExisting(ctxFor(B), { since: new Date(0), uploadRef: `bsky:${legacyAt}` }))?.platformPostId).toBe(ub);
    expect((await p.findExisting(ctxFor(A), { since: new Date(0), uploadRef: `bsky:${legacyAt}` }))?.platformPostId).toBe(ua);
  });

  test("an identical record already there is a no-op success: taken only when no other destination holds it", async () => {
    rememberPds(DID, PDS);
    const key = blueskyRkey(legacyAt, `target:${A}`);
    // A wrote and was saved after B's read found the key free: B's put is answered as a success with A's uri.
    const { repo, puts } = pds({ beforePut: (k) => k === key && !repo.has(k) && owners.size === 0 && (repo.set(k, { $type: "app.bsky.feed.post", text: "same words", createdAt: legacyAt }), owners.set(`at://${DID}/app.bsky.feed.post/${k}`, A)) });
    const ub = save(B, await new BlueskyPublisher().publish(ctxFor(B), `bsky:${legacyAt}`));
    expect(ub).toBe(`at://${DID}/app.bsky.feed.post/${bumpRkey(key)}`);
    expect(repo.size).toBe(2);
    expect(puts.map((x) => x.wrote)).toEqual([false, true]);
  });

  test("a put refused by swap, the key now holds another post: bumped, both kept", async () => {
    rememberPds(DID, PDS);
    const key = blueskyRkey(legacyAt, `target:${A}`);
    const { repo, puts } = pds({ beforePut: (k) => void (k === key && !repo.has(k) && repo.set(k, { text: "someone else", createdAt: legacyAt })) });
    const refs: string[] = [];
    const ua = save(A, await new BlueskyPublisher().publish(ctxFor(A, refs), `bsky:${legacyAt}`));
    expect(puts.map((x) => [x.rkey, x.wrote])).toEqual([[key, false], [bumpRkey(key), true]]);
    expect(repo.get(key)!.text).toBe("someone else");
    expect(ua).toBe(`at://${DID}/app.bsky.feed.post/${bumpRkey(key)}`);
    expect(parseBlueskyRef(refs[0])!.rkey).toBe(bumpRkey(key));
  });

  test("a put refused by swap, the key now holds our own record (another worker's resend): adopted, one record", async () => {
    rememberPds(DID, PDS);
    const key = blueskyRkey(legacyAt, `target:${A}`);
    const { repo, puts } = pds({ beforePut: (k) => void (k === key && !repo.has(k) && repo.set(k, { $type: "app.bsky.feed.post", text: "same words", createdAt: legacyAt, by: "the other worker" })) });
    const ua = save(A, await new BlueskyPublisher().publish(ctxFor(A), `bsky:${legacyAt}`));
    expect(ua).toBe(`at://${DID}/app.bsky.feed.post/${key}`);
    expect(repo.size).toBe(1);
    expect(puts.map((x) => x.wrote)).toEqual([false]);
  });

  test("a crash between put and save still resolves to one record", async () => {
    rememberPds(DID, PDS);
    const { repo, puts } = pds({ loseFirstPut: true });
    const p = new BlueskyPublisher();
    await expect(p.publish(ctxFor(A), `bsky:${legacyAt}`)).rejects.toMatchObject({ code: "NETWORK" });
    expect(owners.size).toBe(0);
    const key = blueskyRkey(legacyAt, `target:${A}`);
    expect((await p.findExisting(ctxFor(A), { since: new Date(0), uploadRef: `bsky:${legacyAt}` }))?.platformPostId).toBe(`at://${DID}/app.bsky.feed.post/${key}`);
    const ua = save(A, await p.publish(ctxFor(A), `bsky:${legacyAt}`));
    expect(ua).toBe(`at://${DID}/app.bsky.feed.post/${key}`);
    expect(repo.size).toBe(1);
    expect(puts.filter((x) => x.wrote)).toHaveLength(1);
  });

  test("a PDS that ignores swapRecord: the read first still keeps the other post", async () => {
    rememberPds(DID, PDS);
    const { repo } = pds({ ignoreSwap: true });
    const key = blueskyRkey(legacyAt, `target:${A}`);
    repo.set(key, { text: "someone else", createdAt: legacyAt });
    const ua = save(A, await new BlueskyPublisher().publish(ctxFor(A), `bsky:${legacyAt}`));
    expect(repo.get(key)!.text).toBe("someone else");
    expect(ua).toBe(`at://${DID}/app.bsky.feed.post/${bumpRkey(key)}`);
  });

  test("a microsecond createdAt sits in the TID; a millisecond one gives the key it always did", () => {
    const S32 = "234567abcdefghijklmnopqrstuvwxyz";
    const decode = (x: string) => [...x].reduce((n, c) => n * BigInt(32) + BigInt(S32.indexOf(c)), BigInt(0));
    expect(decode(blueskyRkey("2026-12-09T10:00:00.123456Z", "s")) >> BigInt(10)).toBe(BigInt(Date.parse("2026-12-09T10:00:00.123Z")) * BigInt(1000) + BigInt(456));
    expect(decode(blueskyRkey("2026-12-09T10:00:00.123Z", "s")) >> BigInt(10)).toBe(BigInt(Date.parse("2026-12-09T10:00:00.123Z")) * BigInt(1000));
    expect(parseBlueskyRef("bsky:2026-12-09T10:00:00.123456Z")).toEqual({ kind: "text", createdAt: "2026-12-09T10:00:00.123456Z" });
    expect(parseBlueskyRef("bsky:2026-12-09T10:00:00.1234Z")).toBeNull();
  });
});
