/**
 * R1499: a time saved on a draft from the calendar left it a draft. The calendar showed it on its day, Scheduled
 * never listed it, and nothing would send it. Now giving a draft a time from the calendar (or the post's sheet)
 * schedules it through the launch route, a draft that only carries a time says "Not scheduled", and the composer
 * opens such a draft on Schedule at that time. Pure rules, the server path against the test database, and the wiring.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { openingMode, scheduleBody, timeAction, timeSavedLine, unbooked } from "../lib/calendar/booking";
import { launchSchema } from "../lib/validation";

const jar = new Map<string, string>();
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined), getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: { name: string; data: Record<string, unknown> }[] = [];

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let compose: typeof import("../lib/posts/compose");
let library: typeof import("../lib/posts/library");
let calendar: typeof import("../lib/calendar/load");

beforeAll(async () => {
  g.__queueBackend = { add: async (name: string, data: Record<string, unknown>) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  compose = await import("../lib/posts/compose");
  library = await import("../lib/posts/library");
  calendar = await import("../lib/calendar/load");
}, 60_000);

const NOW = Date.parse("2026-12-16T12:00:00Z");
const DAY = 86_400_000;

describe("rules", () => {
  test("a draft with a time is unbooked; a draft without one, or a booked post, is not", () => {
    expect(unbooked({ status: "draft", scheduledAt: "2026-12-17T03:30:00Z" })).toBe(true);
    expect(unbooked({ status: "draft", scheduledAt: null })).toBe(false);
    expect(unbooked({ status: "scheduled", scheduledAt: "2026-12-17T03:30:00Z" })).toBe(false);
    expect(unbooked({ status: "published", scheduledAt: "2026-12-17T03:30:00Z" })).toBe(false);
  });

  test("saving a time schedules a draft, moves a booked post, and only saves the time for an editor", () => {
    expect(timeAction("draft", null)).toBe("schedule");
    expect(timeAction("draft", undefined)).toBe("schedule");
    expect(timeAction("draft", "manager")).toBe("schedule");
    expect(timeAction("draft", "editor")).toBe("save_time");
    expect(timeAction("scheduled", null)).toBe("move");
    expect(timeAction("scheduled", "editor")).toBe("move");
  });

  test("the booking body is the composer's Schedule launch and passes the launch schema", () => {
    const at = new Date("2026-12-17T03:30:00.000Z");
    expect(scheduleBody(at)).toEqual({ mode: "schedule", scheduledAt: "2026-12-17T03:30:00.000Z", confirmed: true });
    expect(launchSchema.parse(scheduleBody(at))).toEqual(scheduleBody(at));
  });

  test("the composer opens on Schedule for a booked post or a draft whose time is still ahead", () => {
    expect(openingMode(null, NOW)).toBe("now");
    expect(openingMode(undefined, NOW)).toBe("now");
    expect(openingMode({ status: "draft", scheduledAt: null }, NOW)).toBe("now");
    expect(openingMode({ status: "scheduled", scheduledAt: new Date(NOW - DAY).toISOString() }, NOW)).toBe("schedule");
    expect(openingMode({ status: "draft", scheduledAt: new Date(NOW + DAY).toISOString() }, NOW)).toBe("schedule");
    expect(openingMode({ status: "draft", scheduledAt: new Date(NOW + 60_000).toISOString() }, NOW)).toBe("schedule");
    expect(openingMode({ status: "draft", scheduledAt: new Date(NOW + 59_000).toISOString() }, NOW)).toBe("now");
    expect(openingMode({ status: "draft", scheduledAt: new Date(NOW - DAY).toISOString() }, NOW)).toBe("now");
    expect(openingMode({ status: "failed", scheduledAt: new Date(NOW + DAY).toISOString() }, NOW)).toBe("now");
  });

  test("the toast says what happened", () => {
    const at = "Thursday 9:00 AM IST";
    expect(timeSavedLine("draft", { status: "scheduled", scheduledAt: "x" }, at)).toBe("Scheduled for Thursday 9:00 AM IST.");
    expect(timeSavedLine("scheduled", { status: "scheduled", scheduledAt: "x" }, at)).toBe("Moved to Thursday 9:00 AM IST.");
    expect(timeSavedLine("draft", { status: "draft", scheduledAt: "x" }, at)).toBe("Time saved for Thursday 9:00 AM IST. It stays a draft, so it won't go out until you schedule it.");
    expect(timeSavedLine("draft", { status: "draft", scheduledAt: null }, null)).toBe("Saved.");
  });
});

describe("server: a draft with a saved time is not scheduled until it is booked", () => {
  test("the saved time puts it on the calendar but not under Scheduled; booking it fixes both and queues the send", async () => {
    const t = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const user = await db.user.create({ data: { name: `T${t}`, email: `r1499-${t}@example.test`, passwordHash: "x" } });
    const plan = await db.plan.create({ data: { slug: `r1499-${t}`, name: "Creator", priceMinor: 100, state: "hidden" } });
    await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
    const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1499/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 30, width: 1080, height: 1920, status: "ready" } });
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-youtube-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
    const session = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null } as unknown as Parameters<typeof compose.savePost>[0];

    const { post } = await compose.savePost(session, { mediaId: media.id, title: "25 years", targets: [{ platform: "youtube", accountIds: [acct.id], title: "25 years", caption: "Indian skies." }] });
    expect(post.status).toBe("draft");

    // What "Save this time" did (PATCH /api/posts/[id] on a draft): the time only.
    const at = new Date(Date.now() + 2 * DAY);
    at.setUTCSeconds(0, 0);
    await db.post.update({ where: { id: post.id }, data: { scheduledAt: at } });
    const from = new Date(at.getTime() - DAY);
    const to = new Date(at.getTime() + DAY);
    const onDay = (await calendar.loadRangePage(session, from, to)).posts.find((p) => p.id === post.id);
    expect(onDay).toBeDefined();
    expect(unbooked(onDay!)).toBe(true);
    expect((await library.libraryCounts(session)).scheduled).toBe(0);
    expect((await calendar.loadUnscheduled(session)).posts.some((p) => p.id === post.id)).toBe(false);

    // What the calendar does now: the composer's own Schedule launch.
    jobs = [];
    const done = await compose.schedulePost(session, post.id, scheduleBody(at), "smooth");
    expect(done.post.status).toBe("scheduled");
    expect(done.post.scheduledAt).toBe(at.toISOString());
    expect(unbooked(done.post)).toBe(false);
    expect(jobs.some((j) => j.name === "SCHEDULED_POST" && j.data.postId === post.id)).toBe(true);
    expect((await library.libraryCounts(session)).scheduled).toBe(1);
    const row = await db.post.findUniqueOrThrow({ where: { id: post.id }, include: { targets: true } });
    expect(row.status).toBe("scheduled");
    expect(row.targets.map((x) => [x.platform, x.socialAccountId, x.platformStatus])).toEqual([["youtube", acct.id, "pending"]]);
    // Booking it again (a retry the idempotency key did not catch) re-books the same post at the same time: still one post.
    const again = await compose.schedulePost(session, post.id, scheduleBody(at), "smooth");
    expect(again.post).toMatchObject({ id: post.id, status: "scheduled", scheduledAt: at.toISOString() });
    expect(await db.post.count({ where: { userId: user.id } })).toBe(1);
  }, 60_000);
});

describe("wiring", () => {
  const src = (f: string) => readFileSync(f, "utf8");
  test("the calendar's Move sheet books a draft through the launch route, once per time picked", () => {
    const m = src("components/calendar/MoveDialog.tsx");
    expect(m).toContain("timeAction(post.status, workspace?.role)");
    expect(m).toContain("`/api/posts/${post.id}/launch`, { method: \"POST\", json: scheduleBody(when), headers: { \"idempotency-key\": bookKey.current.key } }");
    expect(m).toContain("save(action === \"schedule\")");
    expect(m).toContain("Schedule it");
    expect(m).toContain("Only save the time (stays a draft)");
    expect(m).not.toContain("It stays a draft with this time. Launch it from Edit to book it.");
    // Moving a booked post is still the PATCH, which re-queues it.
    expect(m).toContain("`/api/posts/${post.id}`, { method: \"PATCH\", json: { scheduledAt: when.toISOString() } }");
  });

  test("the post sheet offers Schedule on a draft and says when one is not scheduled", () => {
    const s = src("components/posts/PostSheet.tsx");
    expect(s).toContain('timeAction(post.status, workspace?.role) === "schedule" ? "Schedule" : "Set a time"');
    expect(s).toContain("Not scheduled yet. Time saved:");
    expect(s).not.toContain("It goes on the calendar once you launch it from Edit.");
    expect(s).toContain("timeSavedLine(before, np,");
  });

  test("calendar cards say Not scheduled, and the composers open on Schedule for a timed draft", () => {
    const c = src("components/calendar/PostCard.tsx");
    expect(c).toContain('const notBooked = status === "draft" && unbooked(p);');
    expect(c.match(/label=\{badge\}/g)?.length).toBe(2);
    expect(src("components/shared/StatusBadge.tsx")).toContain("{label ?? s.label}");
    expect(src("components/calendar/CalendarView.tsx")).toContain("toast(timeSavedLine(before, full,");
    for (const f of ["components/create/CreateWorkspace.tsx", "components/create/FormatComposer.tsx"]) {
      const t = src(f);
      expect(t).toContain("useState<\"now\" | \"schedule\">(() => openingMode(initialPost))");
      expect(t).not.toContain('useState<"now" | "schedule">(initialPost?.status === "scheduled" ? "schedule" : "now")');
    }
    for (const f of ["lib/calendar/booking.ts", "components/calendar/MoveDialog.tsx", "components/calendar/PostCard.tsx", "components/calendar/CalendarView.tsx"]) expect(src(f)).not.toMatch(/[\u2013\u2014]/);
  });
});
