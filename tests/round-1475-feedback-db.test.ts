/** R1475: day-1 feedback against the test database: one row per person, the card state on the account, owner only. */
import { describe, expect, test } from "bun:test";
import { db } from "../lib/db";
import { askFeedback, dismissFeedback, feedbackList, feedbackSummary, submitFeedback, type FeedbackUser } from "../lib/feedback";
import { FEEDBACK_AFTER_MS, FeedbackBody } from "../lib/feedback-core";
import { readUiPrefs } from "../lib/ui-prefs";

let n = 0;
const mk = async (ageMs = FEEDBACK_AFTER_MS + 60_000) => {
  const createdAt = new Date(Date.now() - ageMs);
  const u = await db.user.create({ data: { name: `Fb ${++n}`, email: `fb-${n}-${Date.now()}@test.dev`, passwordHash: "x", createdAt } });
  return { id: u.id, actor: null, viewAs: null, joinedAt: createdAt } as FeedbackUser;
};
const body = (o: Record<string, unknown>) => FeedbackBody.parse(o);

describe("R1475 askFeedback", () => {
  test("a day-old owner is asked; a new account is not", async () => {
    expect(await askFeedback(await mk())).toBe(true);
    expect(await askFeedback(await mk(60_000))).toBe(false);
  });
  test("never under View as or for a team member", async () => {
    const u = await mk();
    expect(await askFeedback({ ...u, viewAs: { adminId: "a" } })).toBe(false);
    expect(await askFeedback({ ...u, actor: { id: "member" } })).toBe(false);
  });
  test("an existing answer row alone stops it, even without the saved state", async () => {
    const u = await mk();
    await db.appFeedback.create({ data: { userId: u.id, rating: 3 } });
    expect(await askFeedback(u)).toBe(false);
  });
});

describe("R1475 submitFeedback", () => {
  test("submitting twice keeps one row, updated, and marks the card done", async () => {
    const u = await mk();
    await submitFeedback(u, body({ rating: 2, tags: ["something-broke"], comment: "upload stalled" }));
    await submitFeedback(u, body({ rating: 4, tags: ["faster-uploads", "faster-uploads"] }));
    const rows = await db.appFeedback.findMany({ where: { userId: u.id } });
    expect(rows.length).toBe(1);
    expect(rows[0].rating).toBe(4);
    expect(rows[0].kind).toBe("day1");
    expect(JSON.parse(rows[0].tags)).toEqual(["faster-uploads"]);
    expect(rows[0].comment).toBe("");
    expect((await readUiPrefs(u.id)).feedback?.state).toBe("done");
    expect(await askFeedback(u)).toBe(false);
  });
  test("a rating alone is enough; the plan is recorded", async () => {
    const u = await mk();
    await submitFeedback(u, body({ rating: 5 }));
    const row = await db.appFeedback.findUniqueOrThrow({ where: { userId_kind: { userId: u.id, kind: "day1" } } });
    expect(row.rating).toBe(5);
    expect(row.tags).toBe("[]");
    expect(row.source).toBe("web");
    expect(row.planSlug === null || typeof row.planSlug === "string").toBe(true);
  });
  test("refused for a team member and under View as, with nothing written", async () => {
    const u = await mk();
    await expect(submitFeedback({ ...u, actor: { id: "member" } }, body({ rating: 1 }))).rejects.toMatchObject({ status: 403 });
    await expect(submitFeedback({ ...u, viewAs: { adminId: "a" } }, body({ rating: 1 }))).rejects.toMatchObject({ status: 403 });
    await expect(dismissFeedback({ ...u, actor: { id: "member" } })).rejects.toMatchObject({ status: 403 });
    expect(await db.appFeedback.count({ where: { userId: u.id } })).toBe(0);
    expect((await readUiPrefs(u.id)).feedback).toBeUndefined();
  });
  test("keeps the person's other UI prefs", async () => {
    const u = await mk();
    await db.user.update({ where: { id: u.id }, data: { uiPrefs: JSON.stringify({ v: 1, nav: "dock", navTried: true }) } });
    await submitFeedback(u, body({ rating: 3 }));
    const p = await readUiPrefs(u.id);
    expect(p.nav).toBe("dock");
    expect(p.navTried).toBe(true);
    expect(p.feedback?.state).toBe("done");
  });
});

describe("R1475 dismissFeedback", () => {
  test("Not now persists, is safe to repeat and stops the question", async () => {
    const u = await mk();
    expect(await dismissFeedback(u)).toBe("dismissed");
    expect(await dismissFeedback(u)).toBe("dismissed");
    expect((await readUiPrefs(u.id)).feedback?.state).toBe("dismissed");
    expect(await askFeedback(u)).toBe(false);
    expect(await db.appFeedback.count({ where: { userId: u.id } })).toBe(0);
  });
  test("a close after an answer never turns it back into dismissed", async () => {
    const u = await mk();
    await submitFeedback(u, body({ rating: 4 }));
    expect(await dismissFeedback(u)).toBe("done");
    expect((await readUiPrefs(u.id)).feedback?.state).toBe("done");
  });
  test("an answer after a close is still taken and marks it done", async () => {
    const u = await mk();
    await dismissFeedback(u);
    await submitFeedback(u, body({ rating: 2 }));
    expect((await readUiPrefs(u.id)).feedback?.state).toBe("done");
    expect(await db.appFeedback.count({ where: { userId: u.id } })).toBe(1);
  });
});

describe("R1475 admin reads", () => {
  test("summary counts ratings and topics; list is newest first and filters by rating", async () => {
    await db.appFeedback.deleteMany({});
    const a = await mk();
    const b = await mk();
    const c = await mk();
    await submitFeedback(a, body({ rating: 5, tags: ["more-platforms", "clearer-pricing"] }));
    await submitFeedback(b, body({ rating: 1, tags: ["more-platforms"], comment: "too slow" }));
    await submitFeedback(c, body({ rating: 5 }));
    await db.appFeedback.update({ where: { userId_kind: { userId: a.id, kind: "day1" } }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    await db.appFeedback.update({ where: { userId_kind: { userId: b.id, kind: "day1" } }, data: { createdAt: new Date(Date.now() - 60_000) } });

    const s = await feedbackSummary();
    expect(s.total).toBe(3);
    expect(s.average).toBeCloseTo(11 / 3, 5);
    expect(s.ratings.find((r) => r.rating === 5)?.count).toBe(2);
    expect(s.ratings.find((r) => r.rating === 1)?.count).toBe(1);
    expect(s.ratings.find((r) => r.rating === 3)?.count).toBe(0);
    expect(s.tags.find((t) => t.id === "more-platforms")?.count).toBe(2);
    expect(s.tags.find((t) => t.id === "clearer-pricing")?.count).toBe(1);
    expect(s.tags.find((t) => t.id === "something-broke")?.count).toBe(0);

    const all = await feedbackList({ page: 1, per: 25 });
    expect(all.total).toBe(3);
    expect(all.rows.map((r) => r.user.id)).toEqual([c.id, b.id, a.id]);
    expect(all.rows[1].comment).toBe("too slow");
    expect(all.rows[2].tags).toEqual(["more-platforms", "clearer-pricing"]);

    const fives = await feedbackList({ rating: 5, page: 1, per: 1 });
    expect(fives.total).toBe(2);
    expect(fives.rows.length).toBe(1);
    expect((await feedbackList({ rating: 5, page: 2, per: 1 })).rows[0].user.id).toBe(a.id);
  });
  test("an empty table reads as zero, no average", async () => {
    await db.appFeedback.deleteMany({});
    const s = await feedbackSummary();
    expect(s.total).toBe(0);
    expect(s.average).toBeNull();
    expect((await feedbackList({ page: 1, per: 25 })).rows).toEqual([]);
  });
});
