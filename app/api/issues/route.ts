import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { listIssues } from "@/lib/posts/issues";
import { stillAway, visibleIssues } from "@/lib/posts/issues-core";
import { patchUiPrefs, readUiPrefs } from "@/lib/ui-prefs";

export const dynamic = "force-dynamic";

/** R1619: the Needs attention list (lib/posts/issues.ts), scoped like Home and the calendar. R1624: without what this person put away. */
export const GET = route(
  async (_req, { user }) => {
    const [issues, prefs] = await Promise.all([listIssues(user), readUiPrefs(realUserId(user))]);
    // An account that was put away and is fine again is forgotten, so the same trouble shows the next time.
    const hush = stillAway(prefs.hush, issues, user.id);
    if (hush !== prefs.hush) await patchUiPrefs(realUserId(user), (was) => ({ ...was, hush: stillAway(was.hush, issues, user.id) })).catch(() => null);
    return json({ issues: visibleIssues(issues, hush, user.id) });
  },
  { limit: [120, 60_000] },
);
