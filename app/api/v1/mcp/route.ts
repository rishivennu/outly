import type { NextRequest } from "next/server";
import { apiJson, apiRoute } from "@/lib/api-v1";
import type { NextCtx } from "@/lib/http";
import { peekId } from "@/lib/mcp/protocol";
import { asRpcError, declaredTooLarge, handleMcp, originOk, originRefused, readCapped, tooLarge } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * R1428: the Outlly MCP server (Streamable HTTP, stateless, plain JSON answers). The same API key, plan gate and
 * limits as the rest of /api/v1; the protocol lives in lib/mcp.
 */
export async function POST(req: NextRequest, next: NextCtx<{ params: Record<string, string> }>) {
  if (!originOk(req)) return originRefused();
  if (declaredTooLarge(req)) return tooLarge();
  // The body is only read once the key has passed, and never past the cap.
  const seen: { raw?: string } = {};
  const res = await apiRoute(
    async (r, ctx) => {
      const raw = await readCapped(r);
      if (raw === null) return tooLarge();
      seen.raw = raw;
      return handleMcp(r, raw, ctx);
    },
    { name: "mcp" },
  )(req, next);
  return res.ok ? res : asRpcError(res, seen.raw === undefined ? undefined : peekId(seen.raw), !!req.headers.get("authorization"));
}

const notHere = () => apiJson({ error: { code: "method_not_allowed", message: "The Outlly MCP endpoint takes POST only. It has no event stream and no sessions." } }, 405, { Allow: "POST" });

export const GET = notHere;
export const DELETE = notHere;
