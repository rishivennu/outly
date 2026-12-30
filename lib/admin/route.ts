import "server-only";
import type { NextRequest } from "next/server";
import { ZodError } from "zod";
import { assertSameOrigin, clientIp, HttpError, json, unwrapCtx, type NextCtx } from "../http";
import { rateLimit } from "../rate-limit";
import { getAdmin, type AdminSession } from "./auth";
import { can, type AdminArea } from "./perms";
import { edgeSafe } from "../edge-status";

type Handler<C> = (req: NextRequest, ctx: C & { admin: AdminSession }) => Promise<Response>;

/** Admin API wrapper: same-origin + admin session + role check + rate limit. */
export function adminRoute<C = { params: Record<string, string> }>(area: AdminArea, handler: Handler<C>, limit: [number, number] = [90, 60_000]) {
  return async (req: NextRequest, next: NextCtx<C>) => {
    const ctx = await unwrapCtx<C>(next);
    try {
      assertSameOrigin(req);
      const ip = clientIp(req);
      const rl = rateLimit(`admin:${ip}:${req.nextUrl.pathname}:${req.method}`, limit[0], limit[1]);
      if (!rl.ok) return json({ error: "Too many requests. Wait a moment.", code: "RATE_LIMITED" }, { status: 429 });
      const admin = await getAdmin();
      if (!admin) return json({ error: "Your admin session ended. Sign in again.", code: "UNAUTHENTICATED" }, { status: 401 });
      if (!can(admin.role, area)) return json({ error: "Your role can't do that. Ask a super admin.", code: "FORBIDDEN" }, { status: 403 });
      // R1537: a 502 / 504 goes out as a 500 so Cloudflare doesn't hide its reason (lib/edge-status.ts).
      return edgeSafe(await handler(req, { ...ctx, admin }));
    } catch (e) {
      if (e instanceof HttpError) return edgeSafe(json({ ...e.extra, error: e.message, code: e.code }, { status: e.status }));
      if (e instanceof ZodError) return json({ error: e.issues[0]?.message ?? "Invalid input", code: "VALIDATION" }, { status: 400 });
      if (e instanceof SyntaxError) return json({ error: "That request couldn't be read. Refresh and try again.", code: "BAD_JSON" }, { status: 400 });
      console.error("[admin]", e);
      return json({ error: "Something went wrong on our side. Nothing was changed.", code: "INTERNAL" }, { status: 500 });
    }
  };
}

/** Tells the admins: the bell, and (R1623) a push to each admin's own devices when the kind and their choices call for one. */
export async function adminEvent(kind: string, title: string, body?: string, href?: string, opts: { groupKey?: string; push?: boolean; refresh?: boolean } = {}) {
  const { raiseAdminEvent } = await import("./notify");
  return raiseAdminEvent(kind, title, body, href, opts);
}
