/**
 * R1470: Admin > User behavior shows the share of invited creators (waitlist invite sent at or before sign-up) whose
 * first real publish landed within 7 days (7 x 24 h) of signing up. Only people whose 7 days are over are in the
 * denominator, and only live, non-practice platform publishes (PostTarget.publishedAt) count.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firstPublishCohort, invitedMembers, withPeople } from "../lib/admin/activation";
import { anonymise, behavior, computeBehavior, type BehaviorInput } from "../lib/admin/behavior";
import { SAMPLE_DOMAIN } from "../lib/admin/sample";
import { invalidate } from "../lib/cache";
import { db } from "../lib/db";

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");
const NOW = new Date("2026-12-12T06:00:00Z");
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY);
const after = (base: Date, d: number) => new Date(base.getTime() + d * DAY);

describe("first real publish within 7 days, pure rule", () => {
  test("only mature sign-ups are counted, and only a publish inside their first 7 days", () => {
    const members = [
      { id: "fast", createdAt: ago(8) },
      { id: "late", createdAt: ago(10) },
      { id: "never", createdAt: ago(9) },
      { id: "fresh", createdAt: ago(3) },
      { id: "old", createdAt: ago(40) },
    ];
    const first = [
      { userId: "fast", at: after(ago(8), 2) },
      { userId: "late", at: after(ago(10), 8) },
      { userId: "fresh", at: after(ago(3), 1) },
      { userId: "old", at: after(ago(40), 1) },
    ];
    expect(firstPublishCohort(members, first, NOW).eligible).toBe(4);
    expect(firstPublishCohort(members, first, NOW).from).toBeNull();
    const f = firstPublishCohort(members, first, NOW, 30);
    expect(f).toEqual({ windowDays: 7, from: ago(37).toISOString(), to: ago(7).toISOString(), eligible: 3, published: 1, rate: 0.333, pending: 1, medianHours: 48 });
  });

  test("the edges are exact: 7 x 24 h after sign-up still counts, a millisecond later does not", () => {
    const members = [{ id: "edge", createdAt: ago(7) }, { id: "over", createdAt: ago(7.5) }];
    const first = [{ userId: "edge", at: NOW }, { userId: "over", at: new Date(ago(7.5).getTime() + 7 * DAY + 1) }];
    const f = firstPublishCohort(members, first, NOW, 30);
    expect([f.eligible, f.published, f.pending, f.medianHours]).toEqual([2, 1, 0, 168]);
  });

  test("an empty or still-running cohort has no percent and no median, never 0% or NaN", () => {
    const empty = firstPublishCohort([], [], NOW, 7);
    expect([empty.eligible, empty.published, empty.rate, empty.medianHours, empty.pending]).toEqual([0, 0, null, null, 0]);
    const running = firstPublishCohort([{ id: "a", createdAt: ago(1) }], [{ userId: "a", at: ago(0.5) }], NOW, 7);
    expect([running.eligible, running.rate, running.pending]).toEqual([0, null, 1]);
    const nobody = firstPublishCohort([{ id: "a", createdAt: ago(9) }], [], NOW, 7);
    expect([nobody.eligible, nobody.rate, nobody.medianHours]).toEqual([1, 0, null]);
  });

  test("a publish stamped before the sign-up is ignored, never clamped to a 0-hour publish", () => {
    const members = [{ id: "back", createdAt: ago(9) }, { id: "both", createdAt: ago(9) }];
    const f = firstPublishCohort(members, [
      { userId: "back", at: after(ago(9), -1) },
      { userId: "both", at: after(ago(9), -0.001) },
      { userId: "both", at: after(ago(9), 0.5) },
    ], NOW, 30);
    expect([f.eligible, f.published, f.medianHours]).toEqual([2, 1, 12]);
  });

  test("the invited batch: address matched trimmed and lower-case, invite at or before sign-up only", () => {
    const u = (email: string, d: number) => ({ email, createdAt: ago(d) });
    const users = [u("Ana@X.dev", 9), u("ben@x.dev", 9), u("cy@x.dev", 9), u("dee@x.dev", 9)];
    const got = invitedMembers(users, [
      { email: " ana@x.dev ", invitedAt: ago(12) },
      { email: "ben@x.dev", invitedAt: ago(9) },
      { email: "cy@x.dev", invitedAt: ago(5) },
    ]);
    expect(got.map((x) => x.email)).toEqual(["Ana@X.dev", "ben@x.dev"]);
  });

  test("computeBehavior uses each person's earliest real publish; the AI snapshot keeps counts only", () => {
    const input: BehaviorInput = {
      users: [
        { id: "a", name: "Ana", email: "ana@x.dev", createdAt: ago(9), lastActiveAt: null, weeklyReport: false },
        { id: "b", name: "Ben", email: "ben@x.dev", createdAt: ago(9), lastActiveAt: null, weeklyReport: false },
        { id: "u", name: "Uma", email: "uma@x.dev", createdAt: ago(9), lastActiveAt: null, weeklyReport: false },
        { id: "s", name: "Sam", email: `sam.1@${SAMPLE_DOMAIN}`, createdAt: ago(9), lastActiveAt: null, weeklyReport: false },
        { id: "t", name: "Tia", email: `tia.2@${SAMPLE_DOMAIN}`, createdAt: ago(2), lastActiveAt: null, weeklyReport: false },
      ],
      activity: [], accounts: [], mediaUsers: [], postCounts: [], firstPublish: [], posts: [], targets: [], paid: [],
      invites: [{ email: "ana@x.dev", invitedAt: ago(10) }, { email: "ben@x.dev", invitedAt: ago(10) }, { email: `sam.1@${SAMPLE_DOMAIN}`, invitedAt: ago(10) }, { email: `tia.2@${SAMPLE_DOMAIN}`, invitedAt: ago(3) }],
      realPublishes: [
        { userId: "u", at: after(ago(9), 1) },
        { userId: "a", at: after(ago(9), 8.5) },
        { userId: "a", at: after(ago(9), 0.25) },
        { userId: "b", at: after(ago(9), 8) },
        { userId: "s", at: after(ago(9), 1) },
      ],
    };
    const s = computeBehavior(input, 30, NOW);
    // uninvited Uma is out; sample accounts (the only explicit non-customer marker) stay out of the cohort and of "not counted yet"
    expect([s.activation.firstPublish.eligible, s.activation.firstPublish.published, s.activation.firstPublish.medianHours, s.activation.firstPublish.pending]).toEqual([2, 1, 6, 0]);
    expect(withPeople(s.activation, null).firstPublish).toEqual(s.activation.firstPublish);
    const snap = JSON.stringify(anonymise(s).activation.firstPublish);
    expect(snap).not.toMatch(/ana|ben|"a"|"b"/i);
    expect(JSON.parse(snap).published).toBe(1);
  });

  test("the funnel card shows it with its denominator and leaves the median out when nobody published", () => {
    const ui = src("components/admin/ActivationFunnel.tsx");
    expect(ui).toContain("<FirstPublish f={a.firstPublish} />");
    expect(ui).toContain("Invited creators: first real publish within {d} days");
    expect(ui).toContain("f.medianHours !== null &&");
    expect(ui).toContain("{f.rate !== null ? (");
    const b = src("lib/admin/behavior.ts");
    expect(b).toContain('db.waitlistEntry.findMany({ where: { invitedAt: { not: null } }, select: { email: true, invitedAt: true } })');
    expect(b).toContain('db.postTarget.findMany({ where: { practice: false, platformStatus: "published", publishedAt: { not: null }, post: { userId: { in: invitedIds } } }');
  });
});

const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let n = 0;
async function person(daysAgo: number, invite: "before" | "after" | "none" = "before") {
  const createdAt = new Date(Date.now() - daysAgo * DAY);
  const email = `r1470-${tag}-${++n}@t.dev`;
  if (invite !== "none") await db.waitlistEntry.create({ data: { email, invitedAt: new Date(createdAt.getTime() + (invite === "before" ? -DAY : DAY)) } });
  // the account address is typed with different case and spaces than the waitlist row
  return db.user.create({ data: { name: `R1470 ${n}`, email: invite === "before" && n % 2 ? email.toUpperCase() : email, passwordHash: "x", createdAt } });
}
type T = { platform: string; practice: boolean; status: "published" | "failed" };
async function post(user: { id: string; createdAt: Date }, afterDays: number, postStatus: string, targets: T[]) {
  const k = ++n;
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `t1470/${tag}-${k}.mp4`, mimeType: "video/mp4", size: 1000, status: "ready" } });
  const at = after(user.createdAt, afterDays);
  // like the queue: Post.publishedAt only once every target is live, practice ones included
  const allLive = targets.every((t) => t.status === "published");
  const p = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: postStatus, publishedAt: allLive ? at : null, createdAt: user.createdAt } });
  for (const t of targets) {
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: t.platform, platformUserId: `${t.practice ? "mock-" : ""}t1470-${tag}-${++n}`, username: "@t", accessToken: "x", status: "connected" } });
    await db.postTarget.create({ data: { postId: p.id, platform: t.platform, socialAccountId: acct.id, platformStatus: t.status, publishedAt: t.status === "published" ? at : null, practice: t.practice } });
  }
}
const target = (user: { id: string; createdAt: Date }, o: { practice: boolean; status: "published" | "failed"; afterDays: number }) =>
  post(user, o.afterDays, o.status, [{ platform: "youtube", practice: o.practice, status: o.status }]);

describe("first real publish within 7 days, loader", () => {
  test("only invited-before-sign-up creators; practice, failed, late and practice-only partial publishes not counted; fresh sign-ups wait", async () => {
    invalidate("admin:behavior:");
    const before = (await behavior(30)).activation.firstPublish;

    const real = await person(10);
    await target(real, { practice: false, status: "published", afterDays: 1 });
    const practice = await person(10);
    await target(practice, { practice: true, status: "published", afterDays: 1 });
    const late = await person(10);
    await target(late, { practice: false, status: "published", afterDays: 9 });
    const failed = await person(10);
    await target(failed, { practice: false, status: "failed", afterDays: 1 });
    const fresh = await person(2);
    await target(fresh, { practice: false, status: "published", afterDays: 1 });
    // a partial post counts only through a real target that went live
    const partialReal = await person(10);
    await post(partialReal, 2, "partial", [{ platform: "youtube", practice: false, status: "published" }, { platform: "x", practice: false, status: "failed" }]);
    const partialPractice = await person(10);
    await post(partialPractice, 2, "partial", [{ platform: "youtube", practice: true, status: "published" }, { platform: "x", practice: false, status: "failed" }]);
    // published fast but not in the invited batch: no invite, or invited only after signing up
    const uninvited = await person(10, "none");
    await target(uninvited, { practice: false, status: "published", afterDays: 1 });
    const invitedLater = await person(10, "after");
    await target(invitedLater, { practice: false, status: "published", afterDays: 1 });

    invalidate("admin:behavior:");
    const now = (await behavior(30)).activation.firstPublish;
    expect(now.eligible - before.eligible).toBe(6);
    expect(now.published - before.published).toBe(2);
    expect(now.pending - before.pending).toBe(1);
    expect(now.from).toBeNull();

    invalidate("admin:behavior:");
    await db.user.deleteMany({ where: { email: { contains: tag.toUpperCase() } } });
    await db.user.deleteMany({ where: { email: { contains: tag } } });
    await db.waitlistEntry.deleteMany({ where: { email: { contains: tag } } });
  });
});
