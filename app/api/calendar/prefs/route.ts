import { z } from "zod";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { PLATFORMS } from "@/lib/domain";
import { patchUiPrefs, readUiPrefs } from "@/lib/ui-prefs";
import { CAL_PICKS_MAX } from "@/lib/nav-config";
import { ACCOUNT_ID, ACCOUNTS_MAX } from "@/lib/calendar/filters";

export const dynamic = "force-dynamic";

const Body = z.object({ platform: z.enum(PLATFORMS).nullable(), accounts: z.array(z.string().regex(ACCOUNT_ID)).max(ACCOUNTS_MAX) }).strict();

/** R1603: the Calendar page's last pick for this workspace, remembered on the person's account (User.uiPrefs). */
export const GET = route(async (_req, { user }) => {
  const p = (await readUiPrefs(realUserId(user))).calPick?.find((x) => x.owner === user.id) ?? null;
  return json({ pick: p ? { platform: p.platform, accounts: p.accounts } : null }, { headers: { "cache-control": "no-store" } });
});

export const PUT = route(
  async (req, { user }) => {
    const { platform, accounts } = Body.parse(await req.json());
    // R1624: the profiles may be on any platforms, so they are kept without one.
    const pick = { owner: user.id, platform, accounts: [...new Set(accounts)] };
    await patchUiPrefs(realUserId(user), (p) => ({ ...p, calPick: [...(p.calPick ?? []).filter((x) => x.owner !== user.id), pick].slice(-CAL_PICKS_MAX) }));
    return json({ pick: { platform: pick.platform, accounts: pick.accounts } });
  },
  { limit: [60, 60_000] },
);
