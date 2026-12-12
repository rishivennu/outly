import { HttpError, json, route } from "@/lib/http";
import { ownedPost, postView } from "@/lib/services";
import { retryThread } from "@/lib/posts/thread-chain";
import { featureOn } from "@/lib/release3";

export const dynamic = "force-dynamic";

/** R1446: "Try the rest again" on a Threads thread that stopped. The parts already live are never sent again. */
export const POST = route(
  async (_req, { user, params }) => {
    const post = await ownedPost(user.id, params.id);
    const t = post.targets.find((x) => x.platform === "threads");
    if (!t) throw new HttpError(404, "This post has no Threads thread.");
    if (!(await featureOn("threadChains"))) throw new HttpError(409, "Threads threads are paused in Outlly right now. Try again later.", "SWITCHED_OFF");
    if (t.platformStatus !== "published") throw new HttpError(409, "The post isn't live on Threads yet, so the thread hasn't started.");
    const ok = await retryThread(t.id);
    if (ok === "wait") throw new HttpError(409, "The first reply is still going up. Try the rest again in a minute.", "WAIT");
    if (!ok) throw new HttpError(409, "Nothing in this thread is waiting to go up.");
    return json({ post: await postView(await ownedPost(user.id, params.id)) });
  },
  { limit: [10, 60_000] },
);
