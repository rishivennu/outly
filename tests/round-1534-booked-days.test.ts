/**
 * R1534: founder's ask on Launch: "when the user is going to schedule another post, show which dates already have
 * posts scheduled, so they can post on other dates". And the reconnect notice on Everywhere, minimal.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bookedByDay, busyDaysLine, nearSlot, platformsText, sameDayLine, type Booked } from "../lib/schedule/booked";
import { DateTimePicker } from "../components/shared/DateTimePicker";
import { ReconnectNotice, reconnectList } from "../components/create/DeckNotices";
import { dayKey, fromTzParts } from "../lib/client/tz";
import type { Platform } from "../lib/domain";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const launch = src("components/create/LaunchPanel.tsx");
const picker = src("components/shared/DateTimePicker.tsx");
const server = src("lib/slots-server.ts");
const routeSrc = src("app/api/queue/booked/route.ts");
const TZ = "Asia/Kolkata";

const at = (daysAhead: number, h: number, m = 0) => {
  const [y, mo, d] = dayKey(new Date(Date.now() + daysAhead * 864e5), TZ).split("-").map(Number);
  return fromTzParts(y, mo, d, h, m, TZ).toISOString();
};
const post = (id: string, iso: string, platforms: string[], x: Partial<Booked> = {}): Booked => ({ id, at: iso, title: `Post ${id}`, status: "scheduled", platforms, ...x });

describe("R1534 booked posts, grouped and said in the creator's zone", () => {
  test("by day in the creator's time zone, soonest first; a bad time is skipped", () => {
    // 20:00 UTC is 1:30 AM the next day in Kolkata: it belongs to that next day.
    const late = "2026-12-20T20:00:00.000Z";
    const m = bookedByDay([post("b", "2026-12-20T10:00:00.000Z", ["x"]), post("a", "2026-12-20T04:00:00.000Z", ["instagram"]), post("c", late, ["youtube"]), post("z", "nope", [])], TZ);
    expect([...m.keys()]).toEqual(["2026-12-20", "2026-12-21"]);
    expect(m.get("2026-12-20")!.map((b) => b.id)).toEqual(["a", "b"]);
  });
  test("a slot is marked when a post goes out within 15 minutes of it", () => {
    const day = [post("a", "2026-12-20T04:10:00.000Z", ["x"])];
    expect(nearSlot(day, new Date("2026-12-20T04:00:00.000Z"))).toHaveLength(1);
    expect(nearSlot(day, new Date("2026-12-20T04:30:00.000Z"))).toHaveLength(0);
    expect(nearSlot(undefined, new Date())).toEqual([]);
  });
  test("platform names in plain words", () => {
    expect(platformsText(["instagram", "youtube", "x"])).toBe("Instagram, YouTube and X");
    expect(platformsText(["nope"])).toBe("");
  });
  test("the picked day says what else goes out then; a free day says nothing", () => {
    const list = [post("a", at(2, 9), ["instagram"]), post("b", at(2, 20), ["youtube", "x"])];
    const m = bookedByDay(list, TZ);
    expect(sameDayLine(m, new Date(at(2, 12)), TZ)).toBe("Also that day: 9:00 AM on Instagram and 8:00 PM on YouTube and X.");
    expect(sameDayLine(m, new Date(at(3, 12)), TZ)).toBeNull();
    const four = bookedByDay([9, 10, 11, 12].map((h) => post(`p${h}`, at(2, h), ["x"])), TZ);
    expect(sameDayLine(four, new Date(at(2, 8)), TZ)).toBe("Also that day: 9:00 AM on X, 10:00 AM on X, 11:00 AM on X and 1 more.");
  });
  test("the busy days ahead, with a count where a day has more than one, and the rest summed up", () => {
    const today = dayKey(new Date(), TZ);
    const list = [post("a", at(1, 9), ["x"]), post("b", at(1, 18), ["x"]), post("c", at(3, 9), ["x"]), post("d", at(5, 9), ["x"]), post("e", at(6, 9), ["x"]), post("f", at(8, 9), ["x"]), post("g", at(9, 9), ["x"])];
    const line = busyDaysLine(bookedByDay(list, TZ), today, TZ)!;
    expect(line.startsWith("Already booked: ")).toBe(true);
    expect(line).toMatch(/^Already booked: \w{3}, \w{3} \d{1,2} \(2\) · \w{3}, \w{3} \d{1,2} · \w{3}, \w{3} \d{1,2} · \w{3}, \w{3} \d{1,2} and 2 more days\.$/);
    expect(busyDaysLine(bookedByDay([], TZ), today, TZ)).toBeNull();
    // Past the 21 days the picker shows: not said.
    expect(busyDaysLine(bookedByDay([post("far", at(25, 9), ["x"])], TZ), today, TZ)).toBeNull();
  });
});

describe("R1534 the picker marks busy days and lists the picked day", () => {
  const render = (booked?: Booked[], value = new Date(at(2, 12))) => renderToStaticMarkup(createElement(DateTimePicker, { value, onChange: () => {}, tz: TZ, booked }));
  test("a day with posts says so to a screen reader and wears a dot; the legend shows only when a day is busy", () => {
    const html = render([post("a", at(2, 9), ["instagram"]), post("b", at(2, 20), ["youtube"])]);
    expect(html).toContain("2 posts already scheduled");
    expect(html).toContain("already has a post");
    expect(render([])).not.toContain("already has a post");
  });
  test("the picked day lists each post: time, platforms, title; waiting for approval is said", () => {
    const html = render([post("a", at(2, 9), ["instagram"]), post("b", at(2, 20), ["youtube"], { status: "draft", title: "Needs a yes" })]);
    expect(html).toContain('data-testid="dtp-booked"');
    expect(html.match(/data-testid="dtp-booked-row"/g)).toHaveLength(2);
    expect(html).toContain("Already going out on ");
    expect(html).toContain("Post a");
    expect(html).toContain(", on Instagram");
    expect(html).toContain("waiting for approval");
  });
  test("a free day says so; not loaded says nothing at all", () => {
    expect(render([post("a", at(4, 9), ["x"])])).toContain("Nothing else goes out on ");
    const none = render(undefined);
    expect(none).not.toContain("dtp-booked");
    expect(none).not.toContain("already scheduled");
  });
  test("a time slot near a booked post is marked, never disabled (a second post at the same time is allowed)", () => {
    const html = render([post("a", at(2, 20), ["x"])]);
    expect(html).toContain("(another post goes out then)");
    expect(picker).toContain("const taken = nearSlot(onDay, fromTzParts(sy, sm, sd, s.h, s.m, tz)).length > 0;");
    expect(picker).toContain("disabled={past}");
  });
});

describe("R1534 Launch reads the booked posts and says the busy days", () => {
  test("the server: posts that hold their time, the calendar's scope, never the post being booked, three weeks", () => {
    expect(server).toContain("export const BOOKED_DAYS = 22;");
    expect(server).toContain("{ userId: user.id, archivedAt: null, scheduledAt: { gte: now, lt: new Date(now.getTime() + BOOKED_DAYS * 86_400_000) } },\n        holdsTime(now),\n        where,\n        exclude ? { id: { not: exclude } } : {},");
    expect(server).toContain("select: { id: true, title: true, hook: true, status: true, scheduledAt: true, targets: { select: { platform: true } } },");
    expect(routeSrc).toContain("bookedPosts(user, new Date(), id.success ? id.data : null)");
    expect(routeSrc).toContain("{ limit: [60, 60_000] }");
    expect(routeSrc).toContain('"cache-control": "private, no-store"');
  });
  test("read on Schedule for later and each time the picker opens; the picker and the When card get it", () => {
    expect(launch).toContain("api<{ posts: Booked[] }>(`/api/queue/booked${p.postId ? `?exclude=${encodeURIComponent(p.postId)}` : \"\"}`)");
    expect(launch).toContain("}, [p.mode, p.postId, picking]);");
    expect(launch).toContain("booked={booked ?? undefined}");
    expect(launch).toContain('data-testid="launch-day-booked"');
    expect(launch).toContain('{busyDays ?? "Nothing else is booked in the next 3 weeks."}');
  });
});

describe("R1534 the reconnect notice is one slim line per account", () => {
  const acct = (id: string, platform: string, x: Record<string, unknown> = {}) => ({ id, platform, status: "connected", username: id, displayName: null, avatar: null, ...x });
  const LIVE: Platform[] = ["instagram", "youtube", "x"];
  test("who, where, needs reconnecting and the button; the full reason kept for screen readers and as the title", () => {
    const list = reconnectList([acct("rishi", "x", { status: "expired" }), acct("biz", "youtube", { needsReauth: true })], LIVE, ["x"]);
    const html = renderToStaticMarkup(createElement(ReconnectNotice, { list, online: true, onConnect: () => {} }));
    expect(html).toContain('aria-label="2 accounts to reconnect"');
    expect(html.match(/data-testid="deck-reconnect-row"/g)).toHaveLength(2);
    expect(html).toContain("@rishi");
    expect(html).toContain('<span class="text-muted-foreground"> on X</span>');
    expect(html).toContain("needs reconnecting");
    expect(html).toContain('title="The connection needs a refresh."');
    expect(html).not.toContain("<h3");
    expect(html).not.toContain("It takes a few seconds");
    expect(html).toContain("h-9 shrink-0 rounded-full px-3 touch:h-11");
  });
});
