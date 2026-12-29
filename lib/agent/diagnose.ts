import "server-only";
import { db } from "../db";
import { accountSyncStatus } from "../analytics/read-core";
import type { Platform } from "../domain";
import { hasIntelligence } from "../intelligence/entitlements";
import { parseFeatures } from "../intelligence/features-core";
import { DIAGNOSE_DAYS, diagnose, diagnosisSuggestions, diagnosisText, type DiagTarget, type DiagnoseAsk, type FollowUp, type MetricRow, type Traits } from "./diagnose-core";
import { agentMayUse } from "./policy-core";
import { findPosts, lineOf, targetsInScope, type FoundPost, type PostQuery, type Who } from "./posts";
import type { PostLine } from "./views";

/**
 * R1574: the reads behind "why aren't my videos performing well?". Only the owner's published posts on accounts this
 * turn may use (the member's accounts, the agent settings, the chat's picked accounts), only real destinations
 * (practice and removed ones never count). The words are rules (./diagnose-core.ts): no model is called, so the
 * answer costs nothing and says only what the numbers hold. A repeat of the same question within a few minutes is
 * answered from memory.
 */

export type DiagnoseOut = { text: string; suggestions: FollowUp[]; lines: PostLine[]; compared: number; looked: number };

const DAY = 86_400_000;
const CHUNK = 500;
/** The newest destinations read for one answer. */
const MAX_TARGETS = 300;
const TTL_MS = 5 * 60_000;
const MAX_CACHED = 200;
const cache = new Map<string, { at: number; out: DiagnoseOut }>();

const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

function traitsOf(raw: string | null | undefined): Traits | null {
  const f = parseFeatures(raw);
  if (!f) return null;
  return { hookType: f.hookType, hasHook: f.hasHook, hasQuestion: f.hasQuestion, hasCta: f.hasCta, hasCover: f.hasCover, captionLen: f.captionLen, hashtagCount: f.hashtagCount, durationSec: f.format === "video" ? f.durationSec : null, weekday: f.weekday, hour: f.hour, gapDays: f.gapDays };
}

/** R1619: an account still there whose numbers stopped (needs reconnecting, or its sync says AUTH_EXPIRED). */
const expiredAccount = (a: { status: string; syncState: { lastSyncAt: Date | null; lastError: string | null; lastErrorAt: Date | null; cooldownUntil: Date | null } | null } | null, now: Date) =>
  !!a && accountSyncStatus({ status: a.status, sync: a.syncState }, now.getTime()) === "expired";

/** Platforms with numbers on accounts this turn may use, for "Same for YouTube". */
async function measuredPlatforms(who: Who): Promise<string[]> {
  const rows = await db.postTarget.findMany({
    where: { post: { userId: who.ownerId, status: "published" }, platformStatus: "published", practice: false, removedAt: null, metrics: { some: {} } },
    distinct: ["platform", "socialAccountId"],
    select: { platform: true, socialAccountId: true },
    take: 200,
  });
  const ok = rows.filter((r) => agentMayUse(who.scope, who.settings.permissions, { id: r.socialAccountId, platform: r.platform }) && (!who.pick?.length || (!!r.socialAccountId && who.pick.includes(r.socialAccountId))));
  return [...new Set(ok.map((r) => r.platform))].sort();
}

export async function diagnoseFor(who: Who, ask: DiagnoseAsk): Promise<DiagnoseOut> {
  const key = JSON.stringify([who.ownerId, who.scope, who.pick ?? null, who.settings.permissions, ask]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.out;

  const q: PostQuery = { statuses: ["published"], from: new Date(who.now.getTime() - DIAGNOSE_DAYS * DAY), platforms: (ask.platforms as Platform[] | null) ?? null, format: ask.format, accountIds: who.pick?.length ? who.pick : null, order: "desc" };
  const [found, personal, platforms] = await Promise.all([findPosts(who, q), hasIntelligence(who.ownerId, "personalized_recommendations_enabled").catch(() => false), measuredPlatforms(who)]);
  const when = (p: FoundPost) => (p.publishedAt ?? p.scheduledAt)?.getTime() ?? 0;
  const posts = [...found.posts].sort((a, b) => when(b) - when(a));
  const picked: { post: FoundPost; targetId: string; platform: string }[] = [];
  for (const p of posts) for (const t of targetsInScope(who, p, q)) if (t.platformStatus === "published") picked.push({ post: p, targetId: t.id, platform: t.platform });
  const take = picked.slice(0, MAX_TARGETS);
  const ids = take.map((t) => t.targetId);

  const [extra, metrics, features] = await Promise.all([
    Promise.all(chunks(ids).map((c) => db.postTarget.findMany({ where: { id: { in: c } }, select: { id: true, practice: true, publishedAt: true, removedAt: true, metricsCheckedAt: true, socialAccount: { select: { status: true, syncState: { select: { lastSyncAt: true, lastError: true, lastErrorAt: true, cooldownUntil: true } } } } } }))).then((x) => x.flat()),
    Promise.all(chunks(ids).map((c) => db.targetMetric.findMany({ where: { targetId: { in: c } }, select: { targetId: true, capturedAt: true, views: true, likes: true, comments: true, shares: true, saves: true } }))).then((x) => x.flat()),
    personal ? Promise.all(chunks(ids).map((c) => db.contentFeature.findMany({ where: { ownerId: who.ownerId, targetId: { in: c } }, select: { targetId: true, features: true } }))).then((x) => x.flat()) : Promise.resolve([]),
  ]);
  const info = new Map(extra.map((e) => [e.id, e]));
  const rows = new Map<string, MetricRow[]>();
  for (const m of metrics) rows.set(m.targetId, [...(rows.get(m.targetId) ?? []), m]);
  const traits = new Map(features.map((f) => [f.targetId, traitsOf(f.features)]));

  const targets: DiagTarget[] = [];
  for (const t of take) {
    const x = info.get(t.targetId);
    const at = x?.publishedAt ?? t.post.publishedAt ?? t.post.scheduledAt;
    if (!x || x.practice || x.removedAt || !at) continue;
    targets.push({ targetId: t.targetId, postId: t.post.id, title: lineOf(t.post).title, platform: t.platform, format: t.post.format ?? null, publishedAt: at, checkedAt: x.metricsCheckedAt, rows: rows.get(t.targetId) ?? [], traits: traits.get(t.targetId) ?? null, ...(expiredAccount(x.socialAccount, who.now) ? { expired: true } : {}) });
  }
  const d = diagnose(targets, ask, { now: who.now, personal, notAllowed: found.notAllowed, truncated: found.truncated || picked.length > take.length });
  const byId = new Map(posts.map((p) => [p.id, p]));
  const shown = [...d.best, ...d.worst];
  const lines = [...new Set(shown.map((s) => s.postId))].flatMap((id) => (byId.get(id) ? [lineOf(byId.get(id)!)] : []));
  const out: DiagnoseOut = { text: diagnosisText(d), suggestions: diagnosisSuggestions(d, platforms), lines, compared: shown.length, looked: d.looked };

  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), out });
  return out;
}

/** For tests and for a sync that has just written new numbers. */
export const forgetDiagnoses = () => cache.clear();
