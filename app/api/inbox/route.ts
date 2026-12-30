import { json, route } from "@/lib/http";
import { isPlatform } from "@/lib/domain";
import { pickInScope, readPick } from "@/lib/accounts-bar-core";
import { inbox } from "@/lib/inbox";

export const dynamic = "force-dynamic";

export const GET = route(
  async (req, { user }) => {
    const sp = req.nextUrl.searchParams;
    const raw = sp.get("platform");
    const platform = raw && isPlatform(raw) ? raw : undefined;
    // R1624: ?account=a,b reads only those accounts, inside what this person may see.
    const asked = readPick(sp.get("account"));
    return json(await inbox(user.id, platform, user.scope, asked.length ? pickInScope(asked, user.scope) : null));
  },
  { limit: [60, 60_000] },
);
