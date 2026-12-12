import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { decideTrash } from "@/lib/storage/trash";

export const dynamic = "force-dynamic";

const Body = z.object({
  action: z.enum(["keep", "purge"]),
  ids: z.union([z.literal("all"), z.array(z.string().min(1).max(64)).min(1).max(100)]).default("all"),
  /** When the card listed the Trash; only files trashed by then are kept or deleted. */
  before: z.string().datetime({ offset: true }).optional(),
});

/**
 * R1477: the Trash card. keep = restore, purge = delete for good (bucket first, audited). Files that fail are listed
 * one by one; a retryable one stays in Trash, still counted, and the sweeper keeps trying it.
 */
export const POST = route(
  async (req, { user }) => {
    const b = Body.parse(await req.json());
    const ids = b.ids === "all" ? "all" : [...new Set(b.ids)];
    return json(await decideTrash(user.id, b.action, ids, { before: b.before ? new Date(b.before) : undefined, actor: realUserId(user) }));
  },
  { limit: [20, 60_000] },
);
