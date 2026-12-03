import { json, route } from "@/lib/http";
import { serverClipsFor } from "@/lib/clipper/allowance";
import { renderer } from "@/lib/clipper/tools";

export const dynamic = "force-dynamic";

/** R1366: the account's ready-to-post clip minutes this month, for the meter on the upload screen. */
export const GET = route(async (_req, { user }) => {
  const serverClips = await serverClipsFor(user.id, (await renderer()) === "server");
  return json({ serverClips }, { headers: { "cache-control": "private, no-store" } });
});
