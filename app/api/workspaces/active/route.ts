import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { env } from "@/lib/env";
import { ACCT_COOKIE } from "@/lib/profiles";
import { checkPerkOn, entitlements } from "@/lib/billing/entitlements";
import { workspacesFor } from "@/lib/workspaces";
import { WORKSPACE_KEY_MAX, WSP_COOKIE } from "@/lib/workspaces-core";

export const dynamic = "force-dynamic";

const body = z.object({ key: z.string().min(1).max(WORKSPACE_KEY_MAX).nullable() });

/**
 * R1373: switch the studio into one workspace, or back to all of them (key null). The pick is a cookie, like the
 * profile pick (1037): it survives reloads and tabs, and every request re-checks it against this owner's workspaces
 * and plan (lib/auth.ts), so a stale or forged value is ignored. Leaving a workspace is always allowed.
 */
export const POST = route(
  async (req, { user }) => {
    const { key } = body.parse(await req.json());
    const res = json({ ok: true, active: key });
    // The profile picked on Home belongs to the view being left; the new one opens on all of its profiles.
    res.cookies.set(ACCT_COOKIE, "", { path: "/", maxAge: 0 });
    if (key === null) {
      res.cookies.set(WSP_COOKIE, "", { path: "/", maxAge: 0 });
      return res;
    }
    const w = await workspacesFor(user);
    // 402 with the upgrade popup when the plan has no workspaces; the list itself is not a secret from its own team.
    if (!w.canSwitch) checkPerkOn(await entitlements(user.id), "workspaces");
    if (!w.list.some((x) => x.key === key)) throw new HttpError(404, "That workspace isn't here any more. Refresh and pick another.", "NOT_FOUND");
    res.cookies.set(WSP_COOKIE, key, { path: "/", maxAge: 60 * 60 * 24 * 180, sameSite: "lax", httpOnly: true, secure: env.APP_URL.startsWith("https") });
    return res;
  },
  { limit: [60, 60_000] },
);
