import "server-only";
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import type { LookupAddress } from "node:dns";
import { isIP, type Socket } from "node:net";
import { resolver } from "./assert-public";
import { blockedHostReason } from "./public-host";

/*
 * R1426 review B1/B2: a fetch for hosts a creator can influence (a Bluesky server they typed, a did:web host, the PDS
 * their DID document lists). The address that is checked is the address that is connected to: the DNS answer is
 * checked inside the connection (the socket's own `lookup`), on every request, with the private-range rules of
 * lib/net/public-host.ts, and the socket's remote address is checked again once it connects. https and port 443
 * only, no redirects, one deadline for the whole exchange, and the answer is read through a byte cap that stops
 * reading and destroys the socket once it is passed. Fixed hosts use cappedFetch (plain fetch, same caps).
 */

export const JSON_MAX_BYTES = 256 * 1024;
export const ERROR_MAX_BYTES = 64 * 1024;

export type GuardKind = "unsafe_host" | "too_large" | "timeout" | "network";

/** `message` is plain words for a person; `technical` is for the server log and never holds a request body. */
export class GuardedFetchError extends Error {
  constructor(
    readonly kind: GuardKind,
    message: string,
    readonly technical: string,
  ) {
    super(message);
    this.name = "GuardedFetchError";
  }
}

export type GuardedInit = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array };
export type GuardedOptions = { timeoutMs: number; maxBytes?: number; maxErrorBytes?: number };

type Lookup = (hostname: string, options: { all?: boolean; family?: number }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => void;

/** What a transport hands back: status line, headers and the body as it streams. `destroy` drops the connection. */
export type RawResponse = { status: number; statusText: string; headers: Headers; body: AsyncIterable<Uint8Array>; destroy: () => void };
export type TransportRequest = { url: URL; method: string; headers: Record<string, string>; body?: string | Uint8Array; lookup: Lookup; signal: AbortSignal };

const unsafe = (host: string, why: string) => new GuardedFetchError("unsafe_host", `That server address points at ${why}.`, `refused ${host}: ${why}`);

/** The socket's lookup: resolve now, and refuse unless every answer is public. No cache, no earlier check relied on. */
export const guardedLookup: Lookup = (hostname, options, cb) => {
  resolver
    .lookup(hostname)
    .then((answers) => {
      if (!answers.length) return cb(new GuardedFetchError("network", "That server address doesn't resolve.", `no DNS answer for ${hostname}`), []);
      for (const a of answers) {
        const why = blockedHostReason(a.address);
        if (why) return cb(unsafe(hostname, why), []);
      }
      const list = answers.map((a) => ({ address: a.address, family: a.address.includes(":") ? 6 : 4 }));
      if (options?.all) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    })
    .catch((e: Error) => cb(new GuardedFetchError("network", "That server address doesn't resolve.", `DNS ${hostname}: ${e.message}`), []));
};

function toHeaders(h: IncomingHttpHeaders): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) out.append(k, one);
  }
  return out;
}

/** The production transport: node:https with the guarded lookup, a fresh connection (no agent), no redirects followed. */
function httpsTransport(req: TransportRequest): Promise<RawResponse> {
  const host = req.url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const r = httpsRequest(
      {
        protocol: "https:",
        hostname: host,
        // checkGuardedUrl lets only 443 through; any other port here is a test driving the transport at a local server.
        port: Number(req.url.port) || 443,
        // SNI carries names only (RFC 6066 3): none for an IP literal.
        ...(isIP(host) ? {} : { servername: host }),
        path: `${req.url.pathname}${req.url.search}`,
        method: req.method,
        headers: { ...req.headers, ...(req.body !== undefined ? { "content-length": String(Buffer.byteLength(req.body)) } : {}) },
        lookup: req.lookup as never,
        agent: false,
        signal: req.signal,
      },
      (res) =>
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? "",
          headers: toHeaders(res.headers),
          body: res,
          destroy: () => res.destroy(),
        }),
    );
    // Belt and braces: whatever resolved the name, never talk to a private address.
    r.on("socket", (s: Socket) =>
      s.once("connect", () => {
        const why = s.remoteAddress ? blockedHostReason(s.remoteAddress) : "an unknown address";
        if (why) r.destroy(unsafe(req.url.hostname, why));
      }),
    );
    r.on("error", reject);
    if (req.body !== undefined) r.write(req.body);
    r.end();
  });
}

/** Swappable so tests can stand in for the network. Production always uses node:https. */
export const pinnedTransport: { send: (req: TransportRequest) => Promise<RawResponse> } = { send: httpsTransport };

/** For tests: a transport over globalThis.fetch that still runs the guarded lookup first, as a connection would. */
export function fetchTransportForTests(): (req: TransportRequest) => Promise<RawResponse> {
  return async (req) => {
    await new Promise<void>((ok, fail) => req.lookup(req.url.hostname, { all: true }, (e) => (e ? fail(e) : ok())));
    const r = await globalThis.fetch(req.url.toString(), { method: req.method, headers: req.headers, body: req.body as BodyInit | undefined, redirect: "error", signal: req.signal });
    const body = r.body ?? (async function* () {})();
    return { status: r.status, statusText: r.statusText, headers: r.headers, body: body as AsyncIterable<Uint8Array>, destroy: () => void r.body?.cancel().catch(() => {}) };
  };
}

/**
 * Read a body until it ends or passes `max` bytes. `truncate` keeps the first `max` bytes (an error body: the
 * call failed anyway); otherwise passing the cap is an error. Either way the connection is dropped at the cap.
 */
export async function readCapped(body: AsyncIterable<Uint8Array>, max: number, destroy: () => void, what: string, truncate = false): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of body) {
    const b = Buffer.from(chunk);
    if (n + b.length > max) {
      destroy();
      if (truncate) {
        parts.push(b.subarray(0, max - n));
        return Buffer.concat(parts);
      }
      throw new GuardedFetchError("too_large", "The server sent back far more than expected, so Outlly stopped reading.", `${what}: answer over ${max} bytes`);
    }
    parts.push(b);
    n += b.length;
  }
  return Buffer.concat(parts);
}

const NULL_BODY = new Set([101, 204, 205, 304]);

/** One deadline for connect, send and the whole answer; caps on the answer; a buffered Response back. */
async function exchange(what: string, open: (signal: AbortSignal) => Promise<RawResponse>, opts: GuardedOptions): Promise<Response> {
  const ctl = new AbortController();
  let raw: RawResponse | null = null;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
    raw?.destroy();
  }, opts.timeoutMs);
  const late = () => new GuardedFetchError("timeout", "The server took too long to answer.", `${what}: no full answer within ${opts.timeoutMs} ms`);
  try {
    raw = await open(ctl.signal);
    const failed = raw.status >= 400;
    const max = failed ? (opts.maxErrorBytes ?? ERROR_MAX_BYTES) : (opts.maxBytes ?? JSON_MAX_BYTES);
    const done = readCapped(raw.body, max, raw.destroy, what, failed);
    done.catch(() => {}); // after a timeout the read fails too; the deadline already answered
    const expired = new Promise<never>((_, fail) => ctl.signal.addEventListener("abort", () => fail(late()), { once: true }));
    const buf = await Promise.race([done, expired]);
    if (timedOut) throw late();
    if (raw.status < 200 || raw.status > 599) throw new GuardedFetchError("network", "The server's answer couldn't be read.", `${what}: HTTP ${raw.status}`);
    return new Response(NULL_BODY.has(raw.status) ? null : new Uint8Array(buf), { status: raw.status, statusText: raw.statusText, headers: raw.headers });
  } catch (e) {
    if (e instanceof GuardedFetchError) throw e;
    if (timedOut) throw late();
    const err = e as Error & { code?: string };
    // A runtime's own error text can repeat the URL, and a Telegram URL carries the bot token.
    throw new GuardedFetchError("network", "Couldn't reach the server.", redactUrlSecrets(`${what}: ${err.code ?? err.name}: ${err.message}`).slice(0, 300));
  } finally {
    clearTimeout(timer);
  }
}

export const redactUrlSecrets = (s: string) => s.replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot<token>");

/** Refuses before any connection: not https, a port other than 443, user info in the URL, or a private literal host. */
export function checkGuardedUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new GuardedFetchError("unsafe_host", "That server address isn't a valid URL.", "unparseable URL");
  }
  if (u.protocol !== "https:") throw new GuardedFetchError("unsafe_host", "The server address has to start with https://.", `protocol ${u.protocol}`);
  if (u.port && u.port !== "443") throw new GuardedFetchError("unsafe_host", "Outlly only talks to servers on the standard https port.", `port ${u.port}`);
  if (u.username || u.password) throw new GuardedFetchError("unsafe_host", "Take the user name and password out of the server address.", "userinfo in URL");
  const why = blockedHostReason(u.hostname);
  if (why) throw unsafe(u.hostname, why);
  return u;
}

export async function pinnedFetch(url: string, init: GuardedInit, opts: GuardedOptions): Promise<Response> {
  const u = checkGuardedUrl(url);
  const what = `${init.method ?? "GET"} ${u.host}${u.pathname}`;
  return exchange(what, (signal) => pinnedTransport.send({ url: u, method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body, lookup: guardedLookup, signal }), opts);
}

/** A fixed, Outlly-chosen host (plc.directory, the public AppView, video.bsky.app, api.telegram.org): plain fetch, same caps. */
export async function cappedFetch(url: string, init: RequestInit, opts: GuardedOptions): Promise<Response> {
  const u = new URL(url);
  const what = redactUrlSecrets(`${init.method ?? "GET"} ${u.host}${u.pathname.replace(/\/bot[^/]+/, "/bot<token>")}`);
  return exchange(
    what,
    async (signal) => {
      const r = await fetch(url, { cache: "no-store", ...init, redirect: "error", signal });
      const body = r.body ?? (async function* () {})();
      return { status: r.status, statusText: r.statusText, headers: r.headers, body: body as AsyncIterable<Uint8Array>, destroy: () => void r.body?.cancel().catch(() => {}) };
    },
    opts,
  );
}
