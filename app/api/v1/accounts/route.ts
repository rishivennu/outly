import { apiJson, apiRoute } from "@/lib/api-v1";
import { composerChoices } from "@/lib/profiles";
import { accountView } from "@/lib/services";

export const dynamic = "force-dynamic";

/** The connected accounts this key may post to (a team member: the ones shared with them). */
export const GET = apiRoute(
  async (_req, { user }) => {
    const rows = (await composerChoices(user)).filter((a) => a.status !== "disconnected");
    return apiJson({
      data: rows.map((a) => {
        const v = accountView(a);
        return { id: v.id, platform: v.platform, username: v.username, displayName: v.displayName, avatar: v.avatar, status: v.status, practice: v.mock, connectedAt: v.connectedAt };
      }),
    });
  },
  { name: "accounts" },
);
