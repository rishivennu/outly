import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { assertInboxWrite } from "@/lib/agent/community";
import { createKnowledge, listKnowledge } from "@/lib/agent/knowledge";
import { KNOWLEDGE_KINDS, type KnowledgeKind } from "@/lib/agent/types";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** R1410: brand knowledge the agent may quote in replies. Only entries the creator verified are ever used. */
export const GET = route(
  async (req, { user }) => {
    const kind = req.nextUrl.searchParams.get("kind");
    if (kind && !(KNOWLEDGE_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, "Unknown kind.", "VALIDATION");
    const items = await listKnowledge(user.id, { kind: (kind as KnowledgeKind | null) ?? undefined });
    return json({ items }, { headers: NO_STORE });
  },
  { limit: [60, 60_000] },
);

export const POST = route(
  async (req, { user }) => {
    await assertInboxWrite(user, { agentWorks: false });
    const item = await createKnowledge(user.id, realUserId(user), await req.json());
    return json({ item }, { status: 201, headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
