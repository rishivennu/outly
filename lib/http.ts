import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { getCurrentUser, SESSION_COOKIE, type SessionUser } from "./auth";
import { limitShared } from "./rate-limit";
import { env } from "./env";
import { getConfig } from "./settings";
import { getAdmin } from "./admin/auth";
import { loadKeys } from "./social/keys";
import { memberBlock } from "./team/roles";
import { VIEW_AS_COOKIE, VIEW_AS_HEADER, VIEW_AS_WORDS, viewAsBlock } from "./view-as-words";
import { ViewAsWriteError, viewingSeen } from "./view-as-guard";
import { joinedBeforeMaintenance } from "./maintenance";
import { nativeClient } from "./native-client";
import { capRequest, DEFAULT_MAX_BODY } from "./body-cap";
import { edgeSafe } from "./edge-status";
import { forgetHome } from "./home-cache";

export class HttpError extends Error {
  /** `extra` is merged into the JSON body, e.g. { feature: "posts" } so the client knows which upgrade to offer. */
  constructor(public status: number, message: string, public code?: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

export function json<T>(data: T, init?: ResponseInit) {
  return NextResponse.json(data, init);
}

/** The client asked for a live answer (lib/client/api.ts streamApi sends this Accept). */
export const wantsStream = (req: Request) => (req.headers.get("accept") ?? "").includes("application/x-ndjson");

/**
 * Newline-delimited JSON events (1053): an AI answer shows its first part while the rest is written.
 * `run` sends parts as they finish; whatever it returns goes last as {t:"done", data}. A failure after the
 * stream has started can no longer change the status code, so it arrives as {t:"error"} instead.
 */
export function ndjson(run: (send: (ev: Record<string, unknown>) => void) => Promise<unknown>) {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      let open = true;
      const send = (ev: Record<string, unknown>) => {
        if (!open) return;
        try {
          c.enqueue(enc.encode(`${JSON.stringify(ev)}\n`));
        } catch {
          open = false; // the client went away
        }
      };
      try {
        send({ t: "done", data: await run(send) });
      } catch (e) {
        if (!(e instanceof HttpError)) console.error("[stream]", e);
        send({ t: "error", error: e instanceof HttpError ? e.message : "Something got in the way.", code: e instanceof HttpError ? e.code : "INTERNAL" });
      }
      open = false;
      try {
        c.close();
      } catch {
        /* already closed */
      }
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

/**
 * CSRF: session cookie is SameSite=Lax, and every state-changing request must
 * carry an Origin (or Referer) that matches APP_URL / Host. Browsers set Origin
 * on cross-site POSTs, so a forged form post from another site is rejected.
 */
export function assertSameOrigin(req: NextRequest) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  // The Outlly app (Flutter) is not a browser and sends no Origin. A page on another site can't add a custom
  // header without a CORS preflight, which this API never grants, so the header is the CSRF proof there.
  // A request that does carry an Origin is still checked below, header or not.
  if (!origin && nativeClient(req)) return;
  if (!origin) throw new HttpError(403, "Missing origin", "CSRF");
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    throw new HttpError(403, "Bad origin", "CSRF");
  }
  // Only the real Host (set by the platform) and APP_URL. X-Forwarded-Host is client-supplied on many
  // setups, and trusting it let "Origin: evil + X-Forwarded-Host: evil" approve itself.
  const host = req.headers.get("host");
  const allowed = new Set([new URL(env.APP_URL).host, host].filter(Boolean) as string[]);
  if (!allowed.has(o.host)) throw new HttpError(403, "Cross-site request blocked", "CSRF");
}

/**
 * The caller's IP for rate limits. The FIRST X-Forwarded-For entry is whatever the client typed, so
 * rotating it used to dodge every limit. Trust the platform (req.ip on Vercel), else the LAST hop,
 * which our own proxy (scripts/lb.mjs) appends from the real socket. Vercel overwrites XFF with one IP.
 * Next 15 removed req.ip; on Vercel the same value is the platform-set x-real-ip header (what
 * @vercel/functions ipAddress() reads). Only trusted on Vercel: elsewhere a client could type it.
 */
export function clientIp(req: NextRequest) {
  const hops = req.headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  // R1312 Render sits behind Cloudflare: the edge sets cf-connecting-ip to the real visitor (a client cannot override it
  // through the proxy) and appends itself to XFF, so the last hop there would be a Cloudflare address shared by thousands.
  const platform = process.env.VERCEL
    ? req.headers.get("x-real-ip")?.trim()
    : process.env.RENDER
      ? req.headers.get("cf-connecting-ip")?.trim() // R1520: not true-client-ip; Cloudflare only sets it on Enterprise, so it was the visitor's to type
      : undefined;
  return platform || hops[hops.length - 1] || "local";
}
const clientKey = clientIp;

/**
 * Rate limits (11-02). They used to be per IP only, so a team behind one office network or carrier NAT shared
 * one budget (a 100-user test on one address got 38% "slow down"). Now:
 *  - public routes (sign-in, sign-up...) and requests without a session cookie: per IP, as before;
 *  - signed-in routes: per user at the route's limit, with a per-IP ceiling IP_CEILING_X times higher so one
 *    address still can't flood a route;
 *  - a session cookie that turns out to be invalid is charged to the plain per-IP budget, so a made-up cookie
 *    buys nothing.
 */
export const IP_CEILING_X = 10;
export function ipBudget(limit: number, opts: { auth?: boolean }, hasSession: boolean) {
  return opts.auth !== false && hasSession ? { prefix: "ipc:", limit: limit * IP_CEILING_X } : { prefix: "", limit };
}
const userKey = (userId: string, path: string, method: string) => `u:${userId}:${path}:${method}`;
const slowDown = (retryAfter: number) =>
  json({ error: "You're moving fast. Give it a moment.", code: "RATE_LIMITED" }, { status: 429, headers: { "Retry-After": String(retryAfter) } });

/** Public endpoints that stay open during maintenance so members can sign back in. */
const MAINTENANCE_OPEN = ["/api/maintenance", "/api/auth/login", "/api/auth/code", "/api/auth/2fa", "/api/auth/logout", "/api/support/chat", "/api/health", "/api/email/unsubscribe", "/api/invoices/verify"];

type Handler<C> = (req: NextRequest, ctx: C & { user: SessionUser }) => Promise<Response>;
/** Next 15 hands route handlers `params` as a Promise. Handlers keep receiving the resolved object. */
export type NextCtx<C> = C extends { params: infer P } ? Omit<C, "params"> & { params: Promise<P> } : C;
/** Resolves Next 15's Promise params once; a plain object (tests, direct calls) passes through. */
export async function unwrapCtx<C>(next: NextCtx<C> | C): Promise<C> {
  const raw = next as { params?: unknown } | undefined;
  const p = raw?.params as { then?: unknown } | undefined;
  return (p && typeof p.then === "function" ? { ...raw, params: await (p as Promise<unknown>) } : raw) as C;
}

/** Wraps a route: CSRF + auth + rate limit + uniform, human-safe error responses. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function route<C = { params: Record<string, string> }>(
  handler: Handler<C>,
  opts: { auth?: boolean; limit?: [number, number]; /** R1520: body cap in bytes (default 4 MB); Infinity for a route that streams and caps its own. */ maxBody?: number } = {},
) {
  const handle = async (raw: NextRequest, next: NextCtx<C>): Promise<Response> => {
    const ctx = await unwrapCtx<C>(next);
    let req = raw;
    let over = () => false;
    try {
      const capped = capRequest(raw, opts.maxBody ?? DEFAULT_MAX_BODY);
      if (capped.too) return json({ error: "That request is too large.", code: "TOO_LARGE" }, { status: 413 });
      ({ req, over } = capped);
      assertSameOrigin(req);
      const [limit, windowMs] = opts.limit ?? [120, 60_000];
      const path = req.nextUrl.pathname;
      // R1459: viewing as a creator is read only, signed in or not (middleware refuses the same; this holds if it is skipped).
      if (req.cookies.get(VIEW_AS_COOKIE)?.value && viewAsBlock(req.method, path)) return json({ error: VIEW_AS_WORDS, code: "VIEW_AS" }, { status: 403 });
      viewingSeen(req.headers.get(VIEW_AS_HEADER));
      const ipKey = `${clientKey(req)}:${path}:${req.method}`;
      const hasSession = !!req.cookies.get(SESSION_COOKIE)?.value;
      const ip = ipBudget(limit, opts, hasSession);
      const rl = await limitShared(ip.prefix + ipKey, ip.limit, windowMs);
      if (!rl.ok) return slowDown(rl.retryAfter);
      // Maintenance (10-13): members who joined before it began keep working, admins too. Strangers get a
      // 503, except the few public endpoints a member needs to get back in (sign in/out, status, support chat).
      const site = await getConfig("site");
      let user = null as SessionUser | null;
      if (site.maintenance && !MAINTENANCE_OPEN.some((p) => req.nextUrl.pathname.startsWith(p)) && !(await getAdmin())) {
        user = await getCurrentUser();
        if (!joinedBeforeMaintenance(user && { createdAt: user.joinedAt }, site.since))
          return json({ error: "Outlly is in a short maintenance window. Members can keep working; new visitors can come back soon.", code: "MAINTENANCE" }, { status: 503, headers: { "Retry-After": "300" } });
      }
      await loadKeys(); // platform app keys saved in the admin console (cached)
      if (opts.auth !== false) {
        user ??= await getCurrentUser();
        if (!user) {
          if (hasSession) {
            const bad = await limitShared(ipKey, limit, windowMs);
            if (!bad.ok) return slowDown(bad.retryAfter);
          }
          return json({ error: "Please sign in again.", code: "UNAUTHENTICATED" }, { status: 401 });
        }
        const ul = await limitShared(userKey(user.id, path, req.method), limit, windowMs);
        if (!ul.ok) return slowDown(ul.retryAfter);
        // R1459: viewing as a creator is read only. Middleware already refuses these; this holds if a path slips past it.
        if (user.viewAs && !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) return json({ error: VIEW_AS_WORDS, code: "VIEW_AS" }, { status: 403 });
        const blocked = memberBlock(user.role, req.method, req.nextUrl.pathname);
        if (blocked) return json({ error: blocked, code: "ROLE" }, { status: 403 });
      }
      const res = await handler(req, { ...ctx, user: user as SessionUser });
      // R1555: whatever this person just changed shows on their next Home, not after the cards' short cache runs out.
      if (user && !READ_METHODS.has(req.method.toUpperCase())) forgetHome(user.id);
      return res;
    } catch (e) {
      if (over()) return json({ error: "That request is too large.", code: "TOO_LARGE" }, { status: 413 });
      if (e instanceof HttpError) return json({ ...e.extra, error: e.message, code: e.code }, { status: e.status });
      if (e instanceof ViewAsWriteError) return json({ error: VIEW_AS_WORDS, code: "VIEW_AS" }, { status: 403 });
      if (e instanceof ZodError)
        return json({ error: e.issues[0]?.message ?? "Invalid input", issues: e.issues, code: "VALIDATION" }, { status: 400 });
      // req.json() on a broken body: the caller's mistake, not ours (and not worth an error log).
      if (e instanceof SyntaxError) return json({ error: "That request couldn't be read. Refresh and try again.", code: "BAD_JSON" }, { status: 400 });
      console.error("[route]", `${req.method} ${req.nextUrl.pathname}`, e); // R1460: the path is the row's page in Admin, Errors
      return json({ error: "Something got in the way.", code: "INTERNAL" }, { status: 500 });
    }
  };
  // R1537: a 502 or 504 goes out as a 500 so Cloudflare lets its reason through (lib/edge-status.ts). The Android
  // app doesn't read X-Outlly-Status yet and its caption translation treats 502 as "try the next part", so it keeps
  // the status it gets today.
  return async (raw: NextRequest, next: NextCtx<C>) => {
    const res = await handle(raw, next);
    return nativeClient(raw) ? res : edgeSafe(res);
  };
}
