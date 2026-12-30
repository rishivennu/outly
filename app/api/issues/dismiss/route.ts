import { z } from "zod";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { HUSH_MAX } from "@/lib/nav-config";
import { listIssues } from "@/lib/posts/issues";
import { putAway, visibleIssues } from "@/lib/posts/issues-core";
import { patchUiPrefs } from "@/lib/ui-prefs";

export const dynamic = "force-dynamic";

const Body = z.object({ keys: z.array(z.string().regex(/^[at]:[A-Za-z0-9_-]{1,64}$/)).min(1).max(50), undo: z.boolean().optional() }).strict();

/**
 * R1624: put items of Home's Needs attention list away, or bring them back (`undo`). Remembered on the person's own
 * account for this workspace, so it holds on every device. Nothing about the account or the post changes, and an item
 * that gets into new trouble shows again (issueMark).
 */
export const POST = route(
  async (req, { user }) => {
    const { keys, undo } = Body.parse(await req.json());
    const issues = await listIssues(user);
    const p = await patchUiPrefs(realUserId(user), (was) => ({ ...was, hush: putAway(was.hush, issues, keys, user.id, undo).slice(-HUSH_MAX) }));
    return json({ issues: visibleIssues(issues, p.hush, user.id) });
  },
  { limit: [60, 60_000] },
);
