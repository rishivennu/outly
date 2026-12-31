/* R1629 Outlly Live: what the server sends the page. Client-safe. */
import type { Platform } from "../domain";
import { addSum, noSum, SUM_KEYS, GAIN_KEYS, type Engaged, type GainKey, type LiveNum, type LiveState, type PostKey, type StepMetric, type Sum, type SumKey } from "./core";

export type LiveAccount = {
  id: string;
  platform: Platform;
  /** The name people know it by: a channel's name, an @handle elsewhere. */
  name: string;
  username: string;
  avatar: string | null;
  /** Whether its numbers can update, with the platform's reason (a short code) and when it is asked again. */
  state: LiveState;
  code: string | null;
  until: number | null;
  /** The last sync that worked. */
  readAt: number | null;
  followers: LiveNum;
  /** The follower count some days ago, from the daily history; null = no history yet. */
  followersWas: { v: number; days: number } | null;
  posts: number;
  sums: Record<SumKey, Sum>;
  engaged: Engaged;
  /** Gained in the last 24 hours, and in the 24 before; `before` null = its history is too short to compare. */
  day: Record<GainKey, number>;
  before: Record<GainKey, number> | null;
};

export type LivePost = {
  id: string;
  postId: string;
  accountId: string;
  platform: Platform;
  /** Reel, Short, video, photo... */
  noun: string;
  title: string;
  thumb: string | null;
  /** True for an upright picture (a 9:16 tile). */
  tall: boolean;
  url: string | null;
  publishedAt: number | null;
  n: Record<PostKey, LiveNum>;
  /** Views gained in the last 24 hours. */
  day: number;
};

export type Reached = { key: string; targetId: string | null; accountId: string; metric: StepMetric; step: number; at: number; /** from going out to the read that saw it, so "within" */ after: number | null };

export type Board = {
  rev: string;
  at: number;
  accounts: LiveAccount[];
  posts: LivePost[];
  /** Posts beyond the ones listed here (they are in every total). */
  more: number;
  reached: Reached[];
};
export type BoardPatch = { rev: string; at: number; accounts: LiveAccount[]; posts: LivePost[]; gone: string[]; more: number; reached: Reached[] | null };

export function applyPatch(b: Board, p: BoardPatch): Board {
  const gone = new Set(p.gone);
  const merge = <T extends { id: string }>(had: T[], now: T[]) => {
    const byId = new Map(now.map((x) => [x.id, x]));
    const kept = had.filter((x) => !gone.has(x.id)).map((x) => byId.get(x.id) ?? x);
    const ids = new Set(kept.map((x) => x.id));
    return [...now.filter((x) => !ids.has(x.id)), ...kept];
  };
  return { rev: p.rev, at: p.at, accounts: merge(b.accounts, p.accounts), posts: merge(b.posts, p.posts), more: p.more, reached: p.reached ?? b.reached };
}

export type Totals = {
  sums: Record<SumKey, Sum>;
  engaged: Engaged;
  day: Record<GainKey, number>;
  before: Record<GainKey, number> | null;
  followers: Sum;
  followersWas: number | null;
  posts: number;
  readAt: number | null;
};

const sumNum = (s: Sum, x: LiveNum) => addSum(s, { v: x.v ?? 0, n: x.v === null ? 0 : 1, of: 1, at: x.at, miss: x.v === null ? { [x.s]: 1 } : {}, late: x.v !== null && (x.s === "delayed" || x.s === "reconnect") ? 1 : 0 });

/** The picked accounts together. An account that never counts followers (LinkedIn, Bluesky) is not a gap in the total. */
export function totalsOf(accounts: LiveAccount[]): Totals {
  const gains = () => Object.fromEntries(GAIN_KEYS.map((k) => [k, 0])) as Record<GainKey, number>;
  const t: Totals = { sums: Object.fromEntries(SUM_KEYS.map((k) => [k, noSum()])) as Record<SumKey, Sum>, engaged: { acts: 0, views: 0 }, day: gains(), before: null, followers: noSum(), followersWas: null, posts: 0, readAt: null };
  let compare = accounts.length > 0;
  let was = 0;
  let known = 0;
  for (const a of accounts) {
    for (const k of SUM_KEYS) t.sums[k] = addSum(t.sums[k], a.sums[k]);
    t.engaged = { acts: t.engaged.acts + a.engaged.acts, views: t.engaged.views + a.engaged.views };
    for (const k of GAIN_KEYS) t.day[k] += a.day[k];
    if (a.posts && !a.before) compare = false;
    t.followers = sumNum(t.followers, a.followers);
    if (a.followers.v !== null) {
      known++;
      if (a.followersWas) was += a.followersWas.v;
      else known = NaN;
    }
    t.posts += a.posts;
    if (a.readAt !== null) t.readAt = Math.max(t.readAt ?? 0, a.readAt);
  }
  if (compare) {
    const before = gains();
    for (const a of accounts) if (a.before) for (const k of GAIN_KEYS) before[k] += a.before[k];
    t.before = before;
  }
  t.followersWas = known > 0 ? was : null;
  return t;
}

export type PostDetail = {
  post: LivePost;
  caption: string | null;
  /** [time, total views], oldest first, ending with the number on the screen. */
  line: [number, number][];
  hour: { n: number; since: number } | null;
  last24: { n: number; since: number } | null;
  /** Median views of the account's other posts: in total, and at this post's age. Null = too few to say. */
  usual: { total: number | null; byNow: number | null };
  milestones: Reached[];
  readAt: number | null;
};

export type LiveComment = { id: string; name: string; text: string; at: number };
export type LiveComments = { state: "ok" | "na" | "reconnect" | "delayed"; items: LiveComment[] };
