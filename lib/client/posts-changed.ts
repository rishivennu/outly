/**
 * R1557: "posts changed" for any open Calendar, in this tab and the others. Sent after a write that can schedule,
 * move, publish or delete a post (lib/client/api.ts), so a Calendar shows a batch booked in another tab, or a post
 * rescheduled from its sheet, without a reload. The message carries no post data, only that something changed
 * (and, for a delete, which post), so the Calendar asks the server again.
 */
export const POSTS_CHANGED = "outlly:posts-changed";
const CHANNEL = "outlly-posts";

export type PostsChange = { removed?: string };

/** Writes that can change what a Calendar shows: posts and their launches, batches, the queue, repeats, and Pip's and the agent's tools. */
const TOUCHES = /^\/api\/(?:posts|targets|queue|repeats?|recycle|campaign|calendar|agent|pip)(?:[/?]|$)/;
const DELETE_ONE = /^\/api\/posts\/([^/?#]+)\/?(?:\?|$)/;
/**
 * The Agent tab's progress poll (every 3 s while a run works): a run that books posts is caught by the Calendar's own refresh on focus.
 * R1603: the Calendar quick bar remembering its pick changes no post.
 */
const POLL_ONLY = /^\/api\/(?:agent\/runs\/[^/?#]+\/advance|calendar\/prefs)(?:[/?]|$)/;

/** What a write to `url` with `method` tells a Calendar, or null when it does not touch posts. */
export function changeOf(url: string, method: string): PostsChange | null {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || !TOUCHES.test(url) || POLL_ONLY.test(url)) return null;
  const one = m === "DELETE" ? DELETE_ONE.exec(url) : null;
  return one && one[1] !== "bulk" ? { removed: decodeURIComponent(one[1]) } : {};
}

let channel: BroadcastChannel | null | undefined;
const chan = () => {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
  } catch {
    channel = null;
  }
  return channel;
};

export function announcePostsChanged(change: PostsChange = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<PostsChange>(POSTS_CHANGED, { detail: change }));
  try {
    chan()?.postMessage(change);
  } catch {
    /* a closed channel: this tab still heard it */
  }
}

/** Calls `fn` for every change, from this tab or another. Returns the unsubscribe. */
export function onPostsChanged(fn: (c: PostsChange) => void) {
  if (typeof window === "undefined") return () => {};
  const local = (e: Event) => fn((e as CustomEvent<PostsChange>).detail ?? {});
  const remote = (e: MessageEvent) => fn(e.data && typeof e.data === "object" ? (e.data as PostsChange) : {});
  window.addEventListener(POSTS_CHANGED, local);
  const c = chan();
  c?.addEventListener("message", remote);
  return () => {
    window.removeEventListener(POSTS_CHANGED, local);
    c?.removeEventListener("message", remote);
  };
}
