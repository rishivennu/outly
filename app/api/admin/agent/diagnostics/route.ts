import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { agentDiagnostics } from "@/lib/admin/agent-diagnostics";
import { parseWindow } from "@/lib/agent/admin-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1595 Admin > Agent > Diagnostics: router v2 turns by correlation id. Redacted only; super and support (area "agent"). */
export const GET = adminRoute("agent", async (req, { admin }) => {
  const sp = req.nextUrl.searchParams;
  const out = await agentDiagnostics({ window: parseWindow(sp.get("window")), role: admin.role, correlationId: sp.get("cid"), ownerId: sp.get("owner") });
  return json(out, { headers: NO_STORE });
});
