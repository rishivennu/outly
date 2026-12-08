import { fmtHandle } from "@/lib/handle";
import "server-only";
import { httpFailure, type PublisherError } from "../social/types";
import type { AccountContext } from "../social/types";
import type { LivePost, PlatformDashboard } from "./types";

const API = "https://api.x.com/2";

/** R1407: the dashboard note per refusal. X has no tiers for new apps any more (pay-per-use), so no "paid tier" claim. */
export function xPostsNote(code: string | undefined): string {
  if (code === "OUT_OF_CREDITS") return "X paused Outlly: the X app behind your connection ran out of API credit, so your recent posts can't load. We've been alerted; they come back once it's topped up.";
  if (code === "FORBIDDEN") return "X didn't let the X app behind your connection read your recent posts.";
  return "X didn't return your recent posts just now. Try Refresh in a minute.";
}

/** Best effort: a failed write here never breaks the dashboard. */
async function credits(out: boolean, detail?: string) {
  await import("../social/credits").then((m) => m.noteCredits("x", out, detail)).catch(() => {});
}

async function x<T>(path: string, token: string, what: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, what);
  return (await r.json()) as T;
}

type Tweet = { id: string; text: string; created_at: string; public_metrics?: { like_count: number; reply_count: number; retweet_count: number; quote_count: number; impression_count?: number }; attachments?: { media_keys?: string[] } };

export async function xDashboard(acct: AccountContext, rangeDays = 28): Promise<Omit<PlatformDashboard, "suggestions">> {
  const notes: PlatformDashboard["notes"] = [];
  const me = await x<{ data: { id: string; name: string; username: string; profile_image_url?: string; description?: string; public_metrics?: { followers_count: number; following_count: number; tweet_count: number } } }>(
    "/users/me?user.fields=public_metrics,profile_image_url,description",
    acct.accessToken,
    "x profile",
  );
  const u = me.data;
  let tweets: { data?: Tweet[]; includes?: { media?: { media_key: string; preview_image_url?: string; url?: string; type: string }[] } } | null = null;
  try {
    tweets = await x(`/users/${u.id}/tweets?max_results=20&exclude=retweets,replies&tweet.fields=public_metrics,created_at,attachments&expansions=attachments.media_keys&media.fields=preview_image_url,url,type`, acct.accessToken, "x posts");
    // A posts read is billed: it going through proves the credit is back.
    await credits(false);
  } catch (e) {
    const pe = e as Partial<PublisherError>;
    notes.push({ level: "warning", text: xPostsNote(pe.code), detail: pe.technical });
    if (pe.code === "OUT_OF_CREDITS") await credits(true, pe.technical);
  }
  const media = new Map((tweets?.includes?.media ?? []).map((m) => [m.media_key, m]));
  const posts: LivePost[] = (tweets?.data ?? []).map((t) => {
    const m = t.attachments?.media_keys?.map((k) => media.get(k)).find(Boolean);
    const pm = t.public_metrics;
    return {
      id: t.id,
      title: t.text.split("\n")[0].slice(0, 120),
      thumb: m?.preview_image_url ?? m?.url ?? null,
      url: `https://x.com/${u.username}/status/${t.id}`,
      publishedAt: t.created_at,
      format: m?.type === "video" ? "Videos" : m ? "Images" : "Text posts",
      views: pm?.impression_count ?? null,
      likes: pm?.like_count ?? null,
      comments: pm?.reply_count ?? null,
      shares: pm ? pm.retweet_count + pm.quote_count : null,
      captionLength: t.text.length,
      hashtags: (t.text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length,
    };
  });
  // Only a sum of numbers X actually sent: posts without metrics (tier, or stripped) make it null, never 0.
  const sum = (k: "views" | "likes" | "comments" | "shares") => (posts.some((p) => p[k] !== null) ? posts.reduce((a, p) => a + (p[k] ?? 0), 0) : null);
  return {
    platform: "x",
    status: "ok",
    fetchedAt: new Date().toISOString(),
    rangeDays,
    profile: { name: u.name, handle: fmtHandle(u.username), avatar: u.profile_image_url ?? null, url: `https://x.com/${u.username}`, bio: u.description ?? null },
    headline: [
      { key: "followers", label: "Followers", value: u.public_metrics?.followers_count ?? null },
      { key: "posts", label: "Posts", value: u.public_metrics?.tweet_count ?? null },
      { key: "views", label: "Impressions", value: sum("views"), hint: posts.length ? `Last ${posts.length} posts` : undefined },
      { key: "likes", label: "Likes", value: sum("likes"), hint: posts.length ? `Last ${posts.length} posts` : undefined },
      { key: "replies", label: "Replies", value: sum("comments") },
      { key: "reposts", label: "Reposts + quotes", value: sum("shares") },
    ],
    totals: { followers: u.public_metrics?.followers_count ?? null, posts: u.public_metrics?.tweet_count ?? null, views: sum("views"), viewsScope: "recent_posts" },
    series: [],
    posts,
    notes,
  };
}
