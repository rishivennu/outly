import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { clientIp, HttpError, unwrapCtx, type NextCtx } from "./http";
import { isLimited, limitShared } from "./rate-limit";
import { apiKeyUser, type SessionUser } from "./auth";
import { assertApiPlan, bearerKey, verifyApiKey } from "./api-keys";
import { runAsApiPrincipal } from "./api-principal";
import { memberBlock } from "./team/roles";
import { loadKeys } from "./social/keys";
import { getConfig } from "./settings";
import { joinedBeforeMaintenance } from "./maintenance";
import { errorCode } from "./api-v1-core";
import { MAX_BODY_BYTES } from "./mcp/protocol";
import { readApiBody } from "./api-v1-body";

/*
 * R1424: the public API wrapper (app/api/v1). Unlike route() it takes "Authorization: Bearer <key>" only: a session
 * cookie is never read, so a page on another site can't use a signed-in browser to call it, and there is no CSRF to
 * check. The handler runs as the key's person (lib/api-principal.ts), so ownedPost, requestScope and media reach give
 * exactly the answers the studio gives that person.
 */
export const V1_LIMIT: [number, number] = [120, 60_000];
/** Failed sign-ins per address before they are slowed down (keys can't be guessed, this only keeps the noise down). */
const BAD_KEY_LIMIT: [number, number] = [30, 60_000];

const NO_STORE = { "cache-control": "no-store" };

export function apiJson(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { ...NO_STORE, ...headers } });
}

export function apiError(status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return apiJson({ error: { code, message, ...extra } }, status, headers);
}

type V1Ctx<C> = C & { user: SessionUser; keyId: string };
type V1Handler<C> = (req: NextRequest, ctx: V1Ctx<C>) => Promise<Response>;
type V1Opts<C> = {
  /** Per key, for this endpoint; per studio (every key of one owner together) with `per: "studio"`. */
  limit?: [number, number];
  per?: "key" | "studio";
  name: string;
  /** The studio route this does the same work as, so a team member's role is checked by the same rules (lib/team/roles). */
  as?: (ctx: C) => { method: string; path: string };
};

/** A body that says up front it is over the cap is refused before a byte of it is read. */
export function declaredTooLarge(req: Request, max = MAX_BODY_BYTES): boolean {
  const n = Number(req.headers.get("content-length"));
  return Number.isFinite(n) && n > max;
}

/** The body's bytes, read no further than the cap whatever Content-Length said; null when it is longer. */
export async function readBytesCapped(req: Request, max: number): Promise<Buffer | null> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** The body as text, capped like readBytesCapped (R1428 MAX_BODY_BYTES by default). */
export async function readCapped(req: Request, max = MAX_BODY_BYTES): Promise<string | null> {
  const b = await readBytesCapped(req, max);
  return b === null ? null : new TextDecoder().decode(b);
}

/** R1433: a JSON body under /api/v1, through the shared 256 KB reader (lib/api-v1-body.ts). Uploads send bytes, not JSON. */
export const readApiJson = async (req: Request): Promise<unknown> => JSON.parse((await readApiBody(req)) || "{}");

const slowDown = (retryAfter: number) => apiError(429, "rate_limited", "Too many requests. Wait a moment and try again.", {}, { "Retry-After": String(retryAfter) });

export function apiRoute<C = { params: Record<string, string> }>(handler: V1Handler<C>, opts: V1Opts<C>) {
  return async (req: NextRequest, next: NextCtx<C>) => {
    const ctx = await unwrapCtx<C>(next);
    try {
      // clientIp is the app's own: cf-connecting-ip on Render (behind Cloudflare), x-real-ip on Vercel. An address
      // already over the bad-key limit is answered before any lookup, so a flood of made-up keys costs no queries.
      const bad = `v1bad:${clientIp(req)}`;
      if (isLimited(bad, ...BAD_KEY_LIMIT)) return slowDown(Math.ceil(BAD_KEY_LIMIT[1] / 1000));
      const presented = bearerKey(req.headers.get("authorization"));
      const key = presented ? await verifyApiKey(presented) : null;
      const user = key ? await apiKeyUser(key.userId, key.ownerId) : null;
      if (!key || !user) {
        const over = await limitShared(bad, ...BAD_KEY_LIMIT);
        if (!over.ok) return slowDown(over.retryAfter);
        return apiError(401, "unauthorized", presented ? "That API key isn't valid or was revoked. Make a new one in Settings." : "Send your API key as: Authorization: Bearer <key>.");
      }
      const [limit, windowMs] = opts.limit ?? V1_LIMIT;
      const all = await limitShared(`v1:${key.id}`, V1_LIMIT[0], V1_LIMIT[1]);
      if (!all.ok) return slowDown(all.retryAfter);
      const one = await limitShared(`v1:${opts.per === "studio" ? `studio:${user.id}` : key.id}:${opts.name}`, limit, windowMs);
      if (!one.ok) return slowDown(one.retryAfter);
      const site = await getConfig("site");
      if (site.maintenance && !joinedBeforeMaintenance({ createdAt: user.joinedAt }, site.since))
        return apiError(503, "maintenance", "Outlly is in a short maintenance window. Try again in a few minutes.", {}, { "Retry-After": "300" });
      await assertApiPlan(user.id);
      if (opts.as) {
        const a = opts.as(ctx);
        const blocked = memberBlock(user.role, a.method, a.path);
        if (blocked) return apiError(403, "role", blocked);
      }
      await loadKeys();
      return await runAsApiPrincipal(user, () => handler(req, { ...ctx, user, keyId: key.id }));
    } catch (e) {
      if (e instanceof HttpError) {
        const { feature, upgrade, ...rest } = e.extra ?? {};
        void feature;
        void upgrade;
        return apiError(e.status, errorCode(e.status, e.code), e.message, rest);
      }
      if (e instanceof ZodError) {
        const issues = e.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
        return apiError(400, "validation", issues[0] ? `${issues[0].path ? `${issues[0].path}: ` : ""}${issues[0].message}` : "The request didn't pass validation.", { issues });
      }
      if (e instanceof SyntaxError) return apiError(400, "bad_json", "The body isn't valid JSON.");
      console.error("[api/v1]", e);
      return apiError(500, "internal", "Something went wrong on our side. Try again in a minute.");
    }
  };
}
