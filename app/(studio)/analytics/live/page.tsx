import { getCurrentUser } from "@/lib/auth";
import { listProfiles } from "@/lib/profiles";
import { liveBoard } from "@/lib/live-counts/board";
import { modeOf, postParam } from "@/lib/live-counts/view-core";
import { LiveView } from "@/components/live-counts/LiveView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Outlly Live" };

/**
 * R1629 Outlly Live: the Live Counts page under Analytics. The server draws the board as the sync last stored it
 * (no platform is asked here); the page then listens for stored changes. ?mode= and ?post= open a look or one post.
 */
export default async function LivePage(props: { searchParams: Promise<{ mode?: string | string[]; post?: string | string[] }> }) {
  const q = await props.searchParams;
  const user = (await getCurrentUser())!;
  const [board, profiles] = await Promise.all([liveBoard(user), listProfiles(user.id, user.scope)]);
  const post = postParam(q.post);
  return (
    <LiveView
      key={user.scope ? [...user.scope].sort().join(",") : "all"}
      initial={board}
      profiles={profiles.filter((p) => !p.mock).map((p) => ({ id: p.id, platform: p.platform, username: p.username, displayName: p.displayName, avatar: p.avatar, status: p.status }))}
      renderedAt={Date.now()}
      mode0={post ? "content" : modeOf(q.mode)}
      post0={post}
    />
  );
}
