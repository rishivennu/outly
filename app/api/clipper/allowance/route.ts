import { json, route } from "@/lib/http";
import { serverClipsFor } from "@/lib/clipper/allowance";
import { renderer } from "@/lib/clipper/tools";
import { fetcher } from "@/lib/clipper/youtube";

export const dynamic = "force-dynamic";

/** R1366: the account's ready-to-post clip minutes this month, for the meter on the upload screen. R1511: `youtube` = a pasted link can be fetched here. */
export const GET = route(async (_req, { user }) => {
  const [r, f] = await Promise.all([renderer(), fetcher().catch(() => "none" as const)]);
  const serverClips = await serverClipsFor(user.id, r === "server");
  return json({ serverClips, youtube: f !== "none" }, { headers: { "cache-control": "private, no-store" } });
});
