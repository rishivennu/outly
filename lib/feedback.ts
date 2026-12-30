import "server-only";
import { db } from "./db";
import { adminEvent } from "./admin/route";
import { HttpError } from "./http";
import { entitlements } from "./billing/entitlements";
import { readUiPrefs, patchUiPrefs } from "./ui-prefs";
import { FEEDBACK_KIND, FEEDBACK_RATINGS, FEEDBACK_TAGS, parseTags, shouldAsk, type FeedbackInput, type FeedbackState } from "./feedback-core";

/** Who is asking: the signed-in person as lib/auth gives them (owner, team member or an admin viewing as). */
export type FeedbackUser = { id: string; actor: { id: string } | null; viewAs?: unknown; joinedAt: Date | string };

const ownerOnly = (u: FeedbackUser) => {
  if (u.viewAs) throw new HttpError(403, "Viewing as someone is read only.", "VIEW_AS");
  if (u.actor) throw new HttpError(403, "Only the account owner can send this feedback.", "FORBIDDEN");
};

/** R1475: ask once the account is a day old, never under View as or for a team member, never after an answer or a close. */
export async function askFeedback(u: FeedbackUser, now = Date.now()): Promise<boolean> {
  if (u.viewAs || u.actor) return false;
  const prefs = await readUiPrefs(u.id);
  if (!shouldAsk({ joinedAt: u.joinedAt, now, prefs })) return false;
  const row = await db.appFeedback.findUnique({ where: { userId_kind: { userId: u.id, kind: FEEDBACK_KIND } }, select: { id: true } });
  return !row;
}

/** One answer per person: a retry or a second tab updates the same row. Marks the card done on the account. */
export async function submitFeedback(u: FeedbackUser, input: FeedbackInput): Promise<{ id: string }> {
  ownerOnly(u);
  const planSlug = await entitlements(u.id)
    .then((e) => e.planSlug)
    .catch(() => null);
  const data = { rating: input.rating, tags: JSON.stringify([...new Set(input.tags)]), comment: input.comment, source: input.source, planSlug };
  const row = await db.appFeedback.upsert({
    where: { userId_kind: { userId: u.id, kind: FEEDBACK_KIND } },
    create: { userId: u.id, kind: FEEDBACK_KIND, ...data },
    update: data,
    select: { id: true, createdAt: true, user: { select: { name: true } } },
  });
  await markFeedback(u.id, "done");
  // R1623: the first answer reaches the admins; a retry or an edit of the same answer does not buzz again.
  if (Date.now() - row.createdAt.getTime() < 60_000)
    await adminEvent("feedback_new", `New feedback: ${input.rating} out of 5`, `${row.user.name}${input.comment ? `: ${input.comment.slice(0, 160)}` : " left a rating."}`, "/admin/feedback");
  return { id: row.id };
}

/** "Not now": remembered on the account so no device asks again. An earlier answer is never turned into a close. */
export async function dismissFeedback(u: FeedbackUser): Promise<FeedbackState> {
  ownerOnly(u);
  return markFeedback(u.id, "dismissed");
}

async function markFeedback(userId: string, state: FeedbackState): Promise<FeedbackState> {
  const next = await patchUiPrefs(userId, (p) => (p.feedback?.state === "done" ? p : { ...p, feedback: { state, at: new Date().toISOString() } }));
  return next.feedback?.state ?? state;
}

export type FeedbackRow = { id: string; createdAt: string; rating: number; tags: string[]; comment: string; planSlug: string | null; source: string; user: { id: string; name: string; email: string } };

/** Admin > Feedback: totals, the 1-5 spread and how often each topic was picked. */
export async function feedbackSummary() {
  const [agg, spread, tagRows] = await Promise.all([
    db.appFeedback.aggregate({ where: { kind: FEEDBACK_KIND }, _count: { _all: true }, _avg: { rating: true } }),
    db.appFeedback.groupBy({ by: ["rating"], where: { kind: FEEDBACK_KIND }, _count: { _all: true } }),
    db.appFeedback.findMany({ where: { kind: FEEDBACK_KIND, NOT: { tags: "[]" } }, select: { tags: true } }),
  ]);
  const tagCounts = new Map<string, number>(FEEDBACK_TAGS.map((t) => [t.id, 0]));
  for (const r of tagRows) for (const t of new Set(parseTags(r.tags))) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  return {
    total: agg._count._all,
    average: agg._avg.rating ?? null,
    ratings: FEEDBACK_RATINGS.map((r) => ({ rating: r.value, label: r.label, count: spread.find((s) => s.rating === r.value)?._count._all ?? 0 })),
    tags: FEEDBACK_TAGS.map((t) => ({ id: t.id, label: t.label, count: tagCounts.get(t.id) ?? 0 })),
  };
}

/** Newest first, optionally one rating only. */
export async function feedbackList(o: { rating?: number | null; page: number; per: number }): Promise<{ rows: FeedbackRow[]; total: number; page: number; per: number }> {
  const where = { kind: FEEDBACK_KIND, ...(o.rating ? { rating: o.rating } : {}) };
  const [total, rows] = await Promise.all([
    db.appFeedback.count({ where }),
    db.appFeedback.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (o.page - 1) * o.per,
      take: o.per,
      select: { id: true, createdAt: true, rating: true, tags: true, comment: true, planSlug: true, source: true, user: { select: { id: true, name: true, email: true } } },
    }),
  ]);
  return {
    total,
    page: o.page,
    per: o.per,
    rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), tags: parseTags(r.tags) })),
  };
}
