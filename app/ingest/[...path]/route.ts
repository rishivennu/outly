import type { NextRequest } from "next/server";
import { clientIp } from "@/lib/http";
import { ingestTarget, INGEST_BODY_MAX, INGEST_REQUEST_HEADERS, INGEST_RESPONSE_HEADERS } from "@/lib/analytics/ingest-proxy";

/*
 * R1520: the same-origin PostHog proxy (1149) used to be a next.config rewrite. A rewrite forwards every request
 * header, so the browser's studio_session and outly_admin cookies (path /) went to PostHog with each event. This
 * route forwards an allowlist of headers only, never Cookie or Authorization, and nothing PostHog sets comes back.
 */
export const dynamic = "force-dynamic";

async function proxy(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  const target = ingestTarget(path, req.nextUrl.search);
  if (!target) return new Response(null, { status: 404 });
  const headers = new Headers();
  for (const h of INGEST_REQUEST_HEADERS) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  // PostHog reads the visitor's address for its country column, as it did through the rewrite.
  const ip = clientIp(req);
  if (ip && ip !== "local") headers.set("x-forwarded-for", ip);
  let body: ArrayBuffer | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const declared = Number(req.headers.get("content-length") ?? "0");
    if (declared > INGEST_BODY_MAX) return new Response(null, { status: 413 });
    body = await req.arrayBuffer();
    if (body.byteLength > INGEST_BODY_MAX) return new Response(null, { status: 413 });
  }
  let r: Response;
  try {
    r = await fetch(target, { method: req.method, headers, body, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch {
    return new Response(null, { status: 502 });
  }
  const out = new Headers();
  for (const h of INGEST_RESPONSE_HEADERS) {
    const v = r.headers.get(h);
    if (v) out.set(h, v);
  }
  return new Response(req.method === "HEAD" ? null : r.body, { status: r.status, headers: out });
}

export const GET = proxy;
export const HEAD = proxy;
export const POST = proxy;
