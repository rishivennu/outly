import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import sharp from "sharp";
import type { Platform } from "../domain";
import { assertPublicUrl } from "../net/assert-public";
import { blockedHostReason } from "../net/public-host";
import { cappedFetch, GuardedFetchError, pinnedFetch, type GuardedInit } from "../net/pinned-fetch";
import { blueskyPostUrl, blueskyText, blueskyTextIssue, detectFacets, jwtExpiry, parseAtUri } from "./bluesky-text";
import { notConfirmed, PublisherError, retryAfterMs, type AccountContext, type MediaContext, type MediaIssue, type PublishContext, type RemoteState, type SocialPublisher } from "./types";

// R1453: sharp is one instance per process. These are the limits lib/support/attachments.ts sets (one libvips thread,
// no libvips cache, for the 512 MB server). They are repeated here because a route's code now loads on its first
// request, so a photo publish can reach sharp before any attachment code has run.
sharp.concurrency(1);
sharp.cache(false);

export const BLUESKY = "bluesky" satisfies Platform;

/*
 * Bluesky over atproto XRPC with an app password (com.atproto.server.createSession), never the main password and
 * never stored: only the session tokens are. Every call goes to the account's PDS, read from its DID document
 * (https://atproto.com/specs/did: the service "with id ending #atproto_pds, and type matching
 * AtprotoPersonalDataServer"); a PDS behind an entryway passes refreshSession on to it.
 * Duplicate safety: the record's createdAt is chosen once, before anything is sent, and rides in the upload ref. The
 * record key is derived from it (blueskyRkey) and written with putRecord, so a resend lands on the same record; and
 * findExisting still matches the one record that carries that key or that createdAt.
 * R1426 review B1/B2: every call to a host a creator can influence (the service they typed, a did:web host, the PDS
 * a DID document lists) goes through pinnedFetch; the fixed hosts (plc.directory, the public AppView,
 * video.bsky.app) through cappedFetch. Both cap the answer and hold one deadline.
 */
export const BSKY_SERVICE = "https://bsky.social";
const APPVIEW = "https://public.api.bsky.app";
const VIDEO = "https://video.bsky.app";
const VIDEO_DID = "did:web:video.bsky.app";
const PLC = "https://plc.directory";
const POST = "app.bsky.feed.post";
/** app.bsky.embed.images: up to 4 images, each blob "maxSize": 2000000. */
export const BSKY_MAX_IMAGES = 4;
export const BSKY_IMAGE_MAX_BYTES = 2_000_000;
/** app.bsky.embed.video: "accept": ["video/mp4"], "maxSize": 300000000. */
export const BSKY_VIDEO_MAX_BYTES = 300_000_000;
/** No API doc states a length cap; Bluesky's own app enforces VIDEO_MAX_DURATION_MS = 10 minutes (social-app constants.ts). */
export const BSKY_VIDEO_MAX_SEC = 600;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
/** sharp decodes outside the JS heap on a small box: refuse a photo bigger than this before decoding it. */
const MAX_PIXELS = 50_000_000;
const READ_MS = 15_000;
/** S3: an upload gets a minute plus the time to send its bytes at 512 KB/s (2 MB photo ~64 s, 300 MB video ~10.5 min). */
export const uploadDeadlineMs = (bytes: number) => 60_000 + Math.ceil(bytes / (512 * 1024)) * 1000;
const JSON_HEADERS = { "content-type": "application/json" };

const REF = { text: "bsky:", images: "bskyimg:", video: "bskyvid:" } as const;
const ISO = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}(?:\d{3})?Z`;
const KEY = "[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}";
const REF_RE = new RegExp(`^(bsky|bskyimg):(${ISO})(?:#(${KEY}))?$|^bskyvid:(${ISO}):([^#]+)(?:#(${KEY}))?$`);
/** `rkey` is set only when the derived key was taken by another post and Outlly moved to a free one (blueskyRkey). */
export type BlueskyRef = ({ kind: "text" | "images" } | { kind: "video"; jobId: string }) & { createdAt: string; rkey?: string };

/** "bsky:<createdAt>" (text), "bskyimg:<createdAt>" (photos, uploaded at publish), "bskyvid:<createdAt>:<jobId>", each with an optional "#<rkey>". */
export function parseBlueskyRef(ref: string | null | undefined): BlueskyRef | null {
  const m = ref ? REF_RE.exec(ref) : null;
  if (!m) return null;
  if (m[4]) return { kind: "video", createdAt: m[4], jobId: m[5], ...(m[6] ? { rkey: m[6] } : {}) };
  return { kind: m[1] === "bsky" ? "text" : "images", createdAt: m[2], ...(m[3] ? { rkey: m[3] } : {}) };
}

export function formatBlueskyRef(r: BlueskyRef): string {
  const key = r.rkey ? `#${r.rkey}` : "";
  return r.kind === "video" ? `${REF.video}${r.createdAt}:${r.jobId}${key}` : `${r.kind === "images" ? REF.images : REF.text}${r.createdAt}${key}`;
}

/** ratelimit-reset is epoch seconds on Bluesky's PDS; a small number is read as seconds from now (the draft header). */
function rateLimitWait(h: Headers, now = Date.now()) {
  const std = retryAfterMs(h, now);
  if (std !== undefined) return std;
  const reset = h.get("ratelimit-reset")?.trim();
  if (!reset || !/^\d+$/.test(reset)) return undefined;
  const n = Number(reset);
  return n > 1e9 ? Math.max(0, n * 1000 - now) : n * 1000;
}

/**
 * Error names from the lexicons of the calls made here (com.atproto.server.createSession, refreshSession,
 * getServiceAuth; com.atproto.repo.putRecord, getRecord, uploadBlob; the XRPC spec's generic names). Only these reach
 * line 1 of a stored failure, the line a creator sees: any other name is the server's own words.
 */
const KNOWN_ERRORS = new Set([
  "InvalidRequest", "AuthenticationRequired", "AuthMissing", "ExpiredToken", "InvalidToken", "AccountTakedown", "AuthFactorTokenRequired",
  "RateLimitExceeded", "InvalidSwap", "RecordNotFound", "BadExpiration", "InternalServerError", "MethodNotImplemented", "UpstreamFailure", "NotEnoughResources", "UpstreamTimeout",
]);

/** XRPC errors are {error, message}. The detail is the response only: request bodies (a password) are never in it. */
export async function xrpcFailure(res: Response, what: string): Promise<PublisherError> {
  const body = await res.text().catch(() => "");
  let name = "";
  let said = "";
  try {
    const j = JSON.parse(body) as { error?: unknown; message?: unknown };
    name = typeof j.error === "string" ? j.error : "";
    said = typeof j.message === "string" ? j.message : "";
  } catch {}
  const technical = remoteTechnical(`${what}: HTTP ${res.status}${KNOWN_ERRORS.has(name) ? ` ${name}` : ""}`, body);
  const err = (code: PublisherError["code"], message: string, retryable?: boolean) => {
    const e = new PublisherError(code, message, technical, retryable);
    const wait = rateLimitWait(res.headers);
    if (wait !== undefined && e.retryable) e.retryAfterMs = wait;
    return e;
  };
  if (name === "AccountTakedown") return err("FORBIDDEN", "Bluesky has suspended this account.", false);
  if (name === "AuthFactorTokenRequired") return err("AUTH_EXPIRED", "Bluesky asked for a sign-in code. Use an app password instead.", false);
  if (res.status === 429 || name === "RateLimitExceeded") return err("RATE_LIMITED", "Bluesky asked us to slow down.");
  // refreshSession answers a revoked or used refresh token with 400 ExpiredToken or InvalidToken, so the name wins.
  if (res.status === 401 || ["ExpiredToken", "InvalidToken", "AuthenticationRequired", "AuthMissing"].includes(name))
    return err("AUTH_EXPIRED", "Bluesky signed Outlly out. Reconnect with a new app password.", false);
  if (res.status === 403) return err("FORBIDDEN", "Bluesky doesn't allow this for the account.", false);
  if (res.status >= 500) return err("PLATFORM_DOWN", "Bluesky isn't answering right now.");
  // The server's own words stay in `technical`: the server may be one the creator chose, so they are never the message.
  if (res.status === 400 || res.status === 413) return err("MEDIA_REJECTED", said ? "Bluesky refused it. The technical details say why." : "Bluesky refused it.", false);
  return err("UNKNOWN", "Unexpected answer from Bluesky.", false);
}

/** Control characters out, quotes made plain (so nothing reads it back as a JSON "message"), at most `max` chars. */
export function cleanRemote(s: string, max = 300) {
  const out = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g, " ").replace(/["\\`]/g, "'").replace(/\s+/g, " ").trim();
  return out.length > max ? out.slice(0, max) : out;
}

/**
 * S4: the stored detail of a failure. Line 1 is Outlly's own (what was asked, the status, an error name of letters
 * only): it is the line the post sheet shows as the platform's reason (lib/client/failed-posts.ts platformReason).
 * Line 2 is what the server said, cleaned. Never more than 300 characters in all.
 */
export function remoteTechnical(head: string, body: string) {
  const first = cleanRemote(head, 120);
  const said = cleanRemote(body, 300 - first.length - 14);
  return said ? `${first}\nserver said: ${said}` : first;
}

/** pinnedFetch and cappedFetch refusals as publisher errors, in Outlly's words. */
function guardFailure(e: unknown, what: string): unknown {
  if (!(e instanceof GuardedFetchError)) return e;
  const technical = cleanRemote(`${what}: ${e.technical}`);
  if (e.kind === "unsafe_host") return new UnsafeHostError(e.message, technical);
  if (e.kind === "too_large") return new PublisherError("UNKNOWN", "The Bluesky server sent back far more than expected, so Outlly stopped reading.", technical, false);
  return new PublisherError("NETWORK", e.kind === "timeout" ? "The Bluesky server took too long to answer." : "Couldn't reach the Bluesky server.", technical);
}

/** A host the creator can influence: the PDS, the service they typed, a did:web host. */
async function pds(url: string, init: GuardedInit, what: string, timeoutMs = READ_MS) {
  let res: Response;
  try {
    res = await pinnedFetch(url, init, { timeoutMs });
  } catch (e) {
    throw guardFailure(e, what);
  }
  if (!res.ok) throw await xrpcFailure(res, what);
  return res;
}

/** A fixed host Outlly picked (the public AppView, video.bsky.app, plc.directory). */
async function fixed(url: string, init: RequestInit, what: string, timeoutMs = READ_MS) {
  let res: Response;
  try {
    res = await cappedFetch(url, init, { timeoutMs });
  } catch (e) {
    throw guardFailure(e, what);
  }
  if (!res.ok) throw await xrpcFailure(res, what);
  return res;
}

/** A JSON body, or a plain failure when the server sent something else. */
async function readJson<T>(res: Response, what: string): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new PublisherError("UNKNOWN", "Unexpected answer from Bluesky.", `${what}: the answer wasn't JSON`, false);
  }
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** A server a person named (or their DID document did): https only, and never a private, loopback or link-local host. */
export class UnsafeHostError extends PublisherError {
  constructor(message: string, technical?: string) {
    super("NOT_CONNECTED", message, technical ?? `unsafe host: ${message}`, false);
  }
}

export async function publicHttpsOrigin(raw: string): Promise<string> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new UnsafeHostError("That server address isn't a valid URL.");
  }
  if (u.protocol !== "https:") throw new UnsafeHostError("The server address has to start with https://.");
  if (u.username || u.password) throw new UnsafeHostError("Take the user name and password out of the server address.");
  const why = blockedHostReason(u.hostname);
  if (why) throw new UnsafeHostError(`That server address points at ${why}.`);
  try {
    await assertPublicUrl(u.origin);
  } catch (e) {
    throw new UnsafeHostError((e as Error).message);
  }
  return u.origin;
}

const pdsCache = new Map<string, { pds: string; until: number }>();
const PDS_TTL_MS = 10 * 60_000;
/** For tests: forget every resolved PDS. */
export const forgetPdsCache = () => pdsCache.clear();
export function rememberPds(did: string, pds: string) {
  pdsCache.set(did, { pds, until: Date.now() + PDS_TTL_MS });
  return pds;
}

export function pdsFromDidDoc(doc: unknown, did?: string): string | null {
  const d = (doc ?? {}) as { id?: unknown; service?: unknown };
  if (did && typeof d.id === "string" && d.id !== did) return null;
  const list = Array.isArray(d.service) ? (d.service as { id?: unknown; type?: unknown; serviceEndpoint?: unknown }[]) : [];
  const s = list.find((x) => typeof x?.id === "string" && x.id.endsWith("#atproto_pds") && x.type === "AtprotoPersonalDataServer");
  return typeof s?.serviceEndpoint === "string" ? s.serviceEndpoint : null;
}

/** The account's PDS from its DID document (did:plc through plc.directory, did:web from the host), cached 10 minutes. */
export async function resolvePds(did: string): Promise<string> {
  const hit = pdsCache.get(did);
  if (hit && hit.until > Date.now()) return hit.pds;
  let url: string;
  if (/^did:plc:[a-z2-7]{24}$/.test(did)) url = `${PLC}/${did}`;
  else if (/^did:web:[a-zA-Z0-9.-]+$/.test(did)) url = `${await publicHttpsOrigin(`https://${did.slice("did:web:".length)}`)}/.well-known/did.json`;
  else throw new PublisherError("NOT_CONNECTED", "Outlly can't use this kind of Bluesky account.", `unsupported DID: ${did}`, false);
  const what = `bluesky DID document ${did}`;
  let r: Response;
  try {
    r = url.startsWith(PLC) ? await cappedFetch(url, {}, { timeoutMs: READ_MS }) : await pinnedFetch(url, {}, { timeoutMs: READ_MS });
  } catch (e) {
    throw guardFailure(e, what);
  }
  if (!r.ok) {
    const technical = `${what}: HTTP ${r.status}`;
    throw r.status >= 500 ? new PublisherError("PLATFORM_DOWN", "Bluesky isn't answering right now.", technical) : new PublisherError("NOT_CONNECTED", "Bluesky couldn't find this account.", technical, false);
  }
  const listed = pdsFromDidDoc(await r.json().catch(() => null), did);
  if (!listed) throw new PublisherError("NOT_CONNECTED", "This Bluesky account has no server listed.", `no #atproto_pds service in the DID document of ${did}`, false);
  return rememberPds(did, await publicHttpsOrigin(listed));
}

export type BlueskySession = { did: string; handle: string; accessJwt: string; refreshJwt: string; pds: string; emailConfirmed?: boolean };
type SessionOut = { did: string; handle: string; accessJwt: string; refreshJwt: string; didDoc?: unknown; emailConfirmed?: boolean };

/** Sign in. `service` is an https origin already checked by publicHttpsOrigin, or BSKY_SERVICE. */
export async function createSession(service: string, identifier: string, password: string): Promise<BlueskySession> {
  const r = await pds(`${service}/xrpc/com.atproto.server.createSession`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ identifier, password }) }, "bluesky createSession");
  const j = await readJson<SessionOut>(r, "bluesky createSession");
  const listed = pdsFromDidDoc(j.didDoc, j.did);
  const home = rememberPds(j.did, listed ? await publicHttpsOrigin(listed) : await resolvePds(j.did));
  return { did: j.did, handle: j.handle, accessJwt: j.accessJwt, refreshJwt: j.refreshJwt, pds: home, emailConfirmed: j.emailConfirmed };
}

/** Both tokens come back new; the old refresh token stops working (rotation), so the caller must store both. */
export async function refreshSession(home: string, refreshJwt: string) {
  const r = await pds(`${home}/xrpc/com.atproto.server.refreshSession`, { method: "POST", headers: bearer(refreshJwt) }, "bluesky refreshSession");
  const j = await readJson<SessionOut>(r, "bluesky refreshSession");
  return { accessJwt: j.accessJwt, refreshJwt: j.refreshJwt };
}

/** Best effort sign-out (deleteSession takes the refresh token). Never throws. */
export async function deleteSession(home: string, refreshJwt: string): Promise<boolean> {
  try {
    const r = await pinnedFetch(`${home}/xrpc/com.atproto.server.deleteSession`, { method: "POST", headers: bearer(refreshJwt) }, { timeoutMs: 4000 });
    return r.ok;
  } catch {
    return false;
  }
}

/** A handle's DID through the public AppView, or null when it doesn't resolve (a mention then stays plain text). */
export async function resolveHandleDid(handle: string): Promise<string | null> {
  const r = await cappedFetch(`${APPVIEW}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`, {}, { timeoutMs: READ_MS }).catch(() => null);
  if (!r?.ok) return null;
  const did = ((await r.json().catch(() => ({}))) as { did?: unknown }).did;
  return typeof did === "string" && did.startsWith("did:") ? did : null;
}

async function serviceAuth(home: string, accessJwt: string, aud: string, lxm: string, expSec?: number) {
  const q = new URLSearchParams({ aud, lxm, ...(expSec ? { exp: String(expSec) } : {}) });
  const r = await pds(`${home}/xrpc/com.atproto.server.getServiceAuth?${q}`, { headers: bearer(accessJwt) }, "bluesky getServiceAuth");
  return (await readJson<{ token: string }>(r, "bluesky getServiceAuth")).token;
}

/** Display name and avatar from the public AppView, best effort: null when it doesn't answer. */
export async function blueskyProfile(did: string): Promise<{ displayName?: string; avatar?: string } | null> {
  try {
    const r = await cappedFetch(`${APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`, {}, { timeoutMs: 4000 });
    if (!r.ok) return null;
    const j = (await r.json()) as { displayName?: unknown; avatar?: unknown };
    return {
      ...(typeof j.displayName === "string" && j.displayName.trim() ? { displayName: j.displayName.trim().slice(0, 64) } : {}),
      ...(typeof j.avatar === "string" && j.avatar.startsWith("https://") ? { avatar: j.avatar } : {}),
    };
  } catch {
    return null;
  }
}

type Blob = { $type?: string; ref?: unknown; mimeType?: string; size?: number };
type JobStatus = { jobId: string; state: string; blob?: Blob; error?: string; message?: string };

/**
 * Photos over Bluesky's 2,000,000-byte blob cap (or not JPEG, PNG or WebP) are re-encoded here as JPEG: orientation
 * applied, long side 2000 then smaller, quality stepped down, metadata dropped, until one fits. A photo that still
 * doesn't fit, or can't be opened, is refused. A photo that already fits goes as it is.
 */
export async function fitImage(input: Buffer, mimeType: string, size?: { width?: number | null; height?: number | null }) {
  if (input.length <= BSKY_IMAGE_MAX_BYTES && IMAGE_TYPES.includes(mimeType)) return { data: input, mimeType, width: size?.width ?? undefined, height: size?.height ?? undefined };
  const steps: [number, number][] = [[2000, 85], [2000, 72], [1600, 72], [1200, 65], [1000, 60]];
  try {
    for (const [side, quality] of steps) {
      const out = await sharp(input, { limitInputPixels: MAX_PIXELS, sequentialRead: true })
        .rotate()
        .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      if (out.data.length <= BSKY_IMAGE_MAX_BYTES) return { data: out.data, mimeType: "image/jpeg", width: out.info.width, height: out.info.height };
    }
  } catch (e) {
    throw new PublisherError("MEDIA_REJECTED", "Outlly couldn't open this photo to make it fit Bluesky. Try another photo.", `bluesky image re-encode: ${(e as Error).message}`, false);
  }
  throw new PublisherError("MEDIA_REJECTED", "This photo is too large for Bluesky even after shrinking it. Use a smaller photo.", `still over ${BSKY_IMAGE_MAX_BYTES} bytes at the smallest step`, false);
}

const aspect = (w?: number | null, h?: number | null) => (w && h && w > 0 && h > 0 ? { aspectRatio: { width: Math.round(w), height: Math.round(h) } } : {});

/** Post numbers from the public AppView (app.bsky.feed.getPosts, 25 uris a call). Posts it doesn't return are left out. */
export async function blueskyPostNumbers(uris: string[]) {
  const out = new Map<string, { likes: number; reposts: number; replies: number; quotes: number }>();
  for (let i = 0; i < uris.length; i += 25) {
    const q = new URLSearchParams();
    for (const u of uris.slice(i, i + 25)) q.append("uris", u);
    const r = await fixed(`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${q}`, {}, "bluesky getPosts");
    const j = await readJson<{ posts?: { uri: string; likeCount?: number; repostCount?: number; replyCount?: number; quoteCount?: number }[] }>(r, "bluesky getPosts");
    for (const p of j.posts ?? []) out.set(p.uri, { likes: p.likeCount ?? 0, reposts: p.repostCount ?? 0, replies: p.replyCount ?? 0, quotes: p.quoteCount ?? 0 });
  }
  return out;
}

const TID_CHARS = "234567abcdefghijklmnopqrstuvwxyz";
export const TID_MAX_MS = 9007199254740;

/**
 * S2: the post's record key, a TID (https://atproto.com/specs/tid: 64 bits, top bit 0, then 53 bits of microseconds
 * since the epoch, then a 10-bit clock id, written as 13 base32-sortable characters). The time is the record's fixed
 * createdAt and the clock id comes from a hash of the destination, so the same send always gets the same key and two
 * destinations dated the same millisecond almost never share one.
 */
export function blueskyRkey(createdAt: string, seed: string): string {
  const ms = Date.parse(createdAt);
  // 53 bits of microseconds end at 2^53 / 1000 ms (the year 2255); past it the key would not be a TID.
  if (!Number.isFinite(ms) || ms < 0 || ms >= TID_MAX_MS) throw new PublisherError("UNKNOWN", "Missing upload", `bluesky rkey: bad createdAt ${createdAt.slice(0, 40)}`, false);
  const clock = createHash("sha256").update(seed).digest().readUInt16BE(0) & 0x3ff;
  const us = Number(/\.\d{3}(\d{3})Z$/.exec(createdAt)?.[1] ?? 0);
  let n = ((BigInt(ms) * BigInt(1000) + BigInt(us)) * BigInt(1024)) | BigInt(clock);
  let out = "";
  for (let i = 0; i < 13; i++) {
    out = TID_CHARS[Number(n & BigInt(31))] + out;
    n >>= BigInt(5);
  }
  return out;
}

/** The same time, the next clock id (mod 1024): the key to try when this one holds another post. */
export function bumpRkey(rkey: string): string {
  let n = [...rkey].reduce((acc, c) => acc * BigInt(32) + BigInt(TID_CHARS.indexOf(c)), BigInt(0));
  n = (n & ~BigInt(0x3ff)) | ((n + BigInt(1)) & BigInt(0x3ff));
  let out = "";
  for (let i = 0; i < 13; i++) {
    out = TID_CHARS[Number(n & BigInt(31))] + out;
    n >>= BigInt(5);
  }
  return out;
}

/** Moves past a key that holds someone else's post, at most this many times. */
export const RKEY_BUMPS = 3;

/** The destination when the worker names it; else the account and the words, which is what a duplicate would share. */
const rkeySeed = (ctx: PublishContext) => (ctx.targetId ? `target:${ctx.targetId}` : `account:${ctx.account.platformUserId}:${blueskyText(ctx.content)}`);

/**
 * Re-review 2: the record's createdAt, to the microsecond. The last three digits come from the destination (other bits
 * of the same hash as the clock id), so two destinations sending the same words in the same millisecond write records
 * that differ, and the PDS refuses the second put (InvalidSwap) instead of answering it as a no-op with the first
 * one's uri. atproto datetimes take any number of fractional digits (packages/syntax/src/datetime.ts, `\.[0-9]+`).
 */
export function blueskyCreatedAt(ctx: PublishContext, now = new Date()): string {
  const us = createHash("sha256").update(rkeySeed(ctx)).digest().readUInt16BE(4) % 1000;
  return now.toISOString().replace(/Z$/, `${String(us).padStart(3, "0")}Z`);
}

/** Bluesky dates a post by its createdAt, so an upload ref older than this gets a fresh one before the first publish. */
const STALE_REF_MS = 10 * 60_000;

export class BlueskyPublisher implements SocialPublisher {
  readonly platform = BLUESKY;

  async connect(): Promise<never> {
    throw new PublisherError("NOT_CONNECTED", "Bluesky connects with an app password, not a sign-in page.", "bluesky has no OAuth start", false);
  }

  async completeConnect(): Promise<never> {
    throw new PublisherError("NOT_CONNECTED", "Bluesky connects with an app password, not a sign-in page.", "bluesky has no OAuth callback", false);
  }

  async refreshToken(account: AccountContext) {
    if (!account.refreshToken) throw new PublisherError("AUTH_EXPIRED", "Bluesky signed Outlly out. Reconnect with a new app password.", "bluesky refresh: no refresh token stored", false);
    const s = await refreshSession(await resolvePds(account.platformUserId), account.refreshToken);
    return { accessToken: s.accessJwt, refreshToken: s.refreshJwt, expiresAt: jwtExpiry(s.accessJwt) };
  }

  validateMedia(m: Parameters<SocialPublisher["validateMedia"]>[0]): MediaIssue[] {
    if (m.mimeType.startsWith("image/")) return IMAGE_TYPES.includes(m.mimeType) ? [] : [{ level: "error", message: "Bluesky takes JPEG, PNG or WebP photos." }];
    const out: MediaIssue[] = [];
    if (m.mimeType !== "video/mp4") out.push({ level: "error", message: "Bluesky needs an MP4 video." });
    if (m.size > BSKY_VIDEO_MAX_BYTES) out.push({ level: "error", message: "Bluesky caps videos at 300 MB." });
    if (m.duration && m.duration > BSKY_VIDEO_MAX_SEC) out.push({ level: "error", message: `Bluesky allows videos up to 10 minutes. Yours is ${Math.round(m.duration)}s.` });
    return out;
  }

  /** Text and photo posts move nothing here (photos go up right before the post, so Bluesky never drops them unused). */
  async upload(ctx: PublishContext): Promise<string> {
    const format = ctx.format ?? "video";
    const issue = blueskyTextIssue(blueskyText(ctx.content));
    if (issue) throw new PublisherError("MEDIA_REJECTED", issue, issue, false);
    const createdAt = blueskyCreatedAt(ctx);
    if (format === "story") throw new PublisherError("MEDIA_REJECTED", "Bluesky has no stories.", "bluesky: story format", false);
    if (format === "text" || !ctx.media) return `${REF.text}${createdAt}`;
    if (format === "photo" || format === "carousel") {
      const items = slides(ctx);
      if (items.length > BSKY_MAX_IMAGES) throw new PublisherError("MEDIA_REJECTED", `Bluesky takes up to ${BSKY_MAX_IMAGES} photos in a post.`, `bluesky: ${items.length} slides`, false);
      const bad = items.flatMap((i) => this.validateMedia(i)).find((i) => i.level === "error");
      if (bad || items.some((i) => !i.mimeType.startsWith("image/"))) throw new PublisherError("MEDIA_REJECTED", bad?.message ?? "Bluesky posts can carry photos or one video, not both.", "bluesky: slide types", false);
      return `${REF.images}${createdAt}`;
    }
    return this.uploadVideo(ctx, ctx.media, createdAt);
  }

  /** https://docs.bsky.app/docs/about-bluesky-content/video, the recommended method: service token, uploadVideo, poll the job. */
  private async uploadVideo(ctx: PublishContext, media: MediaContext, createdAt: string) {
    const bad = this.validateMedia(media).find((i) => i.level === "error");
    if (bad) throw new PublisherError("MEDIA_REJECTED", bad.message, bad.message, false);
    const { platformUserId: did, accessToken } = ctx.account;
    const home = await resolvePds(did);
    await this.checkVideoAllowance(home, accessToken);
    const token = await serviceAuth(home, accessToken, `did:web:${new URL(home).host}`, "com.atproto.repo.uploadBlob", Math.floor(Date.now() / 1000) + 30 * 60);
    const u = new URL(`${VIDEO}/xrpc/app.bsky.video.uploadVideo`);
    u.searchParams.set("did", did);
    u.searchParams.set("name", `${media.id}.mp4`);
    const { stream, size } = await media.open();
    const init = {
      method: "POST",
      headers: { ...bearer(token), "content-type": "video/mp4", "content-length": String(size) },
      body: Readable.toWeb(stream as Readable) as unknown as BodyInit,
      duplex: "half",
    } as RequestInit;
    const r = await fixed(u.toString(), init, "bluesky uploadVideo", uploadDeadlineMs(size));
    // The lexicon wraps it ({jobStatus}); the docs' example reads the job straight off the body. Take either.
    const j = await readJson<{ jobStatus?: JobStatus } & Partial<JobStatus>>(r, "bluesky uploadVideo");
    const job = j.jobStatus ?? (j as JobStatus);
    if (job.state === "JOB_STATE_FAILED") throw new PublisherError("MEDIA_REJECTED", job.message || job.error || "Bluesky couldn't take the video.", JSON.stringify(job).slice(0, 2000), false);
    if (!job.jobId) throw new PublisherError("UNKNOWN", "Bluesky didn't say where the video went.", "bluesky uploadVideo: no jobId", false);
    return `${REF.video}${createdAt}:${job.jobId}`;
  }

  /** getUploadLimits: a daily cap reached (or email not verified) refuses now, with Bluesky's words. A failed check is skipped. */
  private async checkVideoAllowance(home: string, accessJwt: string) {
    const token = await serviceAuth(home, accessJwt, VIDEO_DID, "app.bsky.video.getUploadLimits");
    const r = await cappedFetch(`${VIDEO}/xrpc/app.bsky.video.getUploadLimits`, { headers: bearer(token) }, { timeoutMs: READ_MS }).catch(() => null);
    if (!r?.ok) return;
    const j = (await r.json().catch(() => ({}))) as { canUpload?: boolean; message?: string; error?: string };
    if (j.canUpload === false)
      throw new PublisherError("RATE_LIMITED", j.message || "Bluesky won't take more videos from this account today. Try again tomorrow.", `bluesky getUploadLimits: ${JSON.stringify(j).slice(0, 500)}`, false);
  }

  private async jobStatus(jobId: string): Promise<JobStatus> {
    const r = await fixed(`${VIDEO}/xrpc/app.bsky.video.getJobStatus?jobId=${encodeURIComponent(jobId)}`, {}, "bluesky getJobStatus");
    return (await readJson<{ jobStatus: JobStatus }>(r, "bluesky getJobStatus")).jobStatus;
  }

  async publish(ctx: PublishContext, uploadRef: string): Promise<RemoteState> {
    const ref = parseBlueskyRef(uploadRef);
    if (!ref) throw new PublisherError("UNKNOWN", "Missing upload", `bluesky: unreadable upload ref ${uploadRef.slice(0, 80)}`, false);
    if (ref.kind === "video") return this.videoPost(ctx, ref, uploadRef);
    let use: BlueskyRef = ref;
    // "Send it again" days later reuses the ref. Never asked before, so no record can carry the old date: the new
    // one is saved first, so a lost answer is still looked up by the date the record really has.
    if (!ctx.publishRequestedAt && ctx.checkpoint && Date.now() - Date.parse(ref.createdAt) > STALE_REF_MS) {
      use = { kind: ref.kind, createdAt: blueskyCreatedAt(ctx) };
      await ctx.checkpoint(formatBlueskyRef(use));
    }
    const embed = ref.kind === "images" ? await this.images(ctx) : undefined;
    return this.createPost(ctx, use, embed);
  }

  async getStatus(ctx: PublishContext, uploadRef: string): Promise<RemoteState> {
    const ref = parseBlueskyRef(uploadRef);
    if (ref?.kind === "video") return this.videoPost(ctx, ref, uploadRef);
    // Text and photo posts never wait on Bluesky, so a status check only follows a publish whose answer was lost.
    // Look for the record; never send it a second time from here.
    const hit = await this.findExisting(ctx, { since: new Date(Date.now() - 24 * 3600_000), uploadRef });
    return hit ? { state: "published", platformPostId: hit.platformPostId, url: hit.url } : notConfirmed("Bluesky");
  }

  private async videoPost(ctx: PublishContext, ref: Extract<BlueskyRef, { kind: "video" }>, uploadRef: string): Promise<RemoteState> {
    const job = await this.jobStatus(ref.jobId);
    if (job.state === "JOB_STATE_FAILED") return { state: "failed", code: "MEDIA_REJECTED", message: job.message || job.error || "Bluesky couldn't process the video." };
    if (!job.blob) return { state: "processing", ref: uploadRef };
    // The video is ready. A status check can land here again after a post whose answer was lost: createPost reads
    // the key first and takes our own record when it is already there.
    const alt = ctx.media?.altText?.trim();
    return this.createPost(ctx, ref, { $type: "app.bsky.embed.video", video: job.blob, ...(alt ? { alt: alt.slice(0, 1000) } : {}), ...aspect(ctx.media?.width, ctx.media?.height) });
  }

  private async images(ctx: PublishContext) {
    const home = await resolvePds(ctx.account.platformUserId);
    const images: Record<string, unknown>[] = [];
    for (const s of slides(ctx)) {
      const fit = await fitImage(await s.readAll(), s.mimeType, s);
      const what = `bluesky uploadBlob ${images.length + 1}`;
      const r = await pds(`${home}/xrpc/com.atproto.repo.uploadBlob`, { method: "POST", headers: { ...bearer(ctx.account.accessToken), "content-type": fit.mimeType }, body: new Uint8Array(fit.data) }, what, uploadDeadlineMs(fit.data.length));
      const blob = (await readJson<{ blob: Blob }>(r, what)).blob;
      images.push({ image: blob, alt: s.altText?.trim().slice(0, 1000) ?? "", ...aspect(fit.width, fit.height) });
    }
    return { $type: "app.bsky.embed.images", images };
  }

  private async createPost(ctx: PublishContext, ref: BlueskyRef, embed?: Record<string, unknown>): Promise<RemoteState> {
    const text = blueskyText(ctx.content);
    const issue = blueskyTextIssue(text);
    if (issue) throw new PublisherError("MEDIA_REJECTED", issue, issue, false);
    const { createdAt } = ref;
    const home = await resolvePds(ctx.account.platformUserId);
    // S2: the key is read first, so a resend of our own record costs one read and writes nothing. Our words and
    // date under it, and no other destination holds that post: this send arriving again, take it. Free: write it
    // with swapRecord null, which the PDS refuses with InvalidSwap when the key was taken since the read (another
    // worker, same key), and then the key is read again. Anything else: next clock id, kept in the ref.
    const implied = ref.rkey ?? blueskyRkey(createdAt, rkeySeed(ctx));
    let record: Record<string, unknown> | undefined;
    const mine = async (uri: string) => !(await ctx.heldElsewhere?.(uri));
    const published = (uri: string): RemoteState => ({ state: "published", platformPostId: uri, url: this.url(ctx.account, uri) });
    let rkey = implied;
    let refused: string | null = null;
    for (let bumps = 0; ; ) {
      const have = await this.record(home, ctx.account, rkey);
      if (have && isOurs(have.value, text, createdAt) && (await mine(have.uri))) return published(have.uri);
      // A key refused and then read empty (deleted in between) is still not ours to fight over.
      if (!have && refused !== rkey) {
        if (rkey !== implied) await ctx.checkpoint?.(formatBlueskyRef({ ...ref, rkey }));
        if (!record) {
          const facets = await detectFacets(text, resolveHandleDid);
          record = { $type: POST, text, createdAt, ...(facets.length ? { facets } : {}), ...(embed ? { embed } : {}) };
        }
        const uri = await this.put(home, ctx.account, rkey, record);
        if (uri === null) {
          refused = rkey;
          continue;
        }
        // A PDS answers an identical record already there as a success without writing; if another destination
        // holds that uri it is theirs. (A PDS that ignored swapRecord and replaced a post lands here too.)
        if (await mine(uri)) return published(uri);
      }
      if (bumps === RKEY_BUMPS)
        throw new PublisherError("UNKNOWN", "Bluesky already holds other posts where this one would go, so Outlly didn't send it rather than replace them.", `bluesky putRecord: keys ${implied} to ${rkey} all taken`, false);
      bumps++;
      rkey = bumpRkey(rkey);
    }
  }

  /**
   * putRecord that never replaces: swapRecord null means "the record must not exist" (lexicon
   * com.atproto.repo.putRecord, errors [InvalidSwap]). The PDS turns BadRecordSwapError into
   * InvalidRequestError(message, "InvalidSwap"), HTTP 400 (packages/pds/src/api/com/atproto/repo/putRecord.ts,
   * packages/pds/src/actor-store/repo/transactor.ts). Null here means refused that way; the uri otherwise.
   */
  private async put(home: string, account: AccountContext, rkey: string, record: Record<string, unknown>): Promise<string | null> {
    const what = "bluesky putRecord";
    let res: Response;
    try {
      res = await pinnedFetch(
        `${home}/xrpc/com.atproto.repo.putRecord`,
        { method: "POST", headers: { ...bearer(account.accessToken), ...JSON_HEADERS }, body: JSON.stringify({ repo: account.platformUserId, collection: POST, rkey, record, swapRecord: null }) },
        { timeoutMs: READ_MS },
      );
    } catch (e) {
      throw guardFailure(e, what);
    }
    if (res.status === 400 && ((await res.clone().json().catch(() => ({}))) as { error?: unknown }).error === "InvalidSwap") return null;
    if (!res.ok) throw await xrpcFailure(res, what);
    const { uri } = await readJson<{ uri: string }>(res, what);
    return uri;
  }

  /**
   * com.atproto.repo.getRecord for one post key, null when there is none. The lexicon's one error is RecordNotFound;
   * the PDS throws InvalidRequestError("Could not locate record: <uri>", "RecordNotFound"), an HTTP 400
   * (bluesky-social/atproto packages/pds/src/api/com/atproto/repo/getRecord.ts). Older servers sent only the words.
   */
  private async record(home: string, account: AccountContext, rkey: string): Promise<{ uri: string; value: Record<string, unknown> } | null> {
    const q = new URLSearchParams({ repo: account.platformUserId, collection: POST, rkey });
    const what = "bluesky getRecord";
    let res: Response;
    try {
      res = await pinnedFetch(`${home}/xrpc/com.atproto.repo.getRecord?${q}`, { headers: bearer(account.accessToken) }, { timeoutMs: READ_MS });
    } catch (e) {
      throw guardFailure(e, what);
    }
    if (res.status === 400 || res.status === 404) {
      const j = (await res.clone().json().catch(() => ({}))) as { error?: unknown; message?: unknown };
      if (j.error === "RecordNotFound" || (j.error === "InvalidRequest" && typeof j.message === "string" && j.message.startsWith("Could not locate record"))) return null;
    }
    if (!res.ok) throw await xrpcFailure(res, what);
    const j = await readJson<{ uri?: unknown; value?: unknown }>(res, what);
    if (typeof j.uri !== "string" || !j.value || typeof j.value !== "object") throw new PublisherError("UNKNOWN", "Unexpected answer from Bluesky.", `${what}: no uri or value`, false);
    return { uri: j.uri, value: j.value as Record<string, unknown> };
  }

  private url(account: AccountContext, uri: string) {
    const rkey = parseAtUri(uri)?.rkey;
    return rkey ? blueskyPostUrl(account.username?.replace(/^@/, "") || account.platformUserId, rkey) : undefined;
  }

  /**
   * Our record, read by its key with getRecord (exact, however many posts came after it). The ref carries the key
   * when it was moved; otherwise the derived key and the next ones are walked until a free one, the way createPost
   * would have. A record counts only with our createdAt and our words, so a post that merely shares the key is not ours.
   */
  async findExisting(ctx: PublishContext, hint: { since: Date; uploadRef?: string | null }) {
    const ref = parseBlueskyRef(hint.uploadRef);
    if (!ref) return null;
    const home = await resolvePds(ctx.account.platformUserId);
    const text = blueskyText(ctx.content);
    let rkey = ref.rkey ?? blueskyRkey(ref.createdAt, rkeySeed(ctx));
    for (let bumps = 0; bumps <= (ref.rkey ? 0 : RKEY_BUMPS); bumps++) {
      const have = await this.record(home, ctx.account, rkey);
      if (!have) return null;
      if (isOurs(have.value, text, ref.createdAt) && !(await ctx.heldElsewhere?.(have.uri))) return { platformPostId: have.uri, url: this.url(ctx.account, have.uri) };
      rkey = bumpRkey(rkey);
    }
    return null;
  }

  /** deleteRecord: "Delete a repository record, or ensure it doesn't exist", so one already gone is fine too. */
  async delete(account: AccountContext, platformPostId: string) {
    const at = parseAtUri(platformPostId);
    if (!at || at.collection !== POST) throw new PublisherError("UNKNOWN", "This isn't a Bluesky post id.", `bluesky delete: ${platformPostId.slice(0, 120)}`, false);
    const home = await resolvePds(account.platformUserId);
    await pds(
      `${home}/xrpc/com.atproto.repo.deleteRecord`,
      { method: "POST", headers: { ...bearer(account.accessToken), ...JSON_HEADERS }, body: JSON.stringify({ repo: account.platformUserId, collection: POST, rkey: at.rkey }) },
      "bluesky deleteRecord",
    );
  }
}

const isOurs = (v: Record<string, unknown>, text: string, createdAt: string) => v.createdAt === createdAt && v.text === text;

/** The photos of a photo or carousel post, read defensively: a text post has none, and media may be null. */
function slides(ctx: PublishContext): MediaContext[] {
  const all = ctx.format === "photo" ? [ctx.media] : ctx.items?.length ? ctx.items : [ctx.media];
  return all.filter((m): m is MediaContext => !!m);
}
