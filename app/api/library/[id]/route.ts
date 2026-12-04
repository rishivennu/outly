import { z } from "zod";
import { json, route } from "@/lib/http";
import { fileUnder } from "@/lib/media/library";
import { WORKSPACE_KEY_MAX } from "@/lib/workspaces-core";

export const dynamic = "force-dynamic";

const body = z.object({ workspace: z.string().min(1).max(WORKSPACE_KEY_MAX).nullable() });

/**
 * R1373: file one library file under a workspace, or share it with every workspace (workspace: null). Needs "Shared
 * media library" on the plan. Moving a file to Trash stays DELETE /api/media/:id, with its own in-use check.
 */
export const PATCH = route(
  async (req, { user, params }) => {
    const { workspace } = body.parse(await req.json());
    return json(await fileUnder(user, params.id, workspace));
  },
  { limit: [120, 60_000] },
);
