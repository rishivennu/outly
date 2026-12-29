import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { NEXT_ITEMS_MAX, nextPostCopy, nextPostLine, type NextPostRow } from "../lib/home/next-post";

const read = (p: string) => readFileSync(p, "utf8");
const tz = "Asia/Kolkata";
const now = new Date("2026-12-29T00:30:00Z"); // 6:00 AM in India, Tue Dec 29
const at = (iso: string) => new Date(iso);
const tgt = (platform: string, id: string, username: string) => ({ platform, socialAccountId: id, socialAccount: { username } });

// 8:00 AM: one video to YouTube and Instagram; 6:00 PM: a Reel; then tomorrow
const rows: NextPostRow[] = [
  { title: "Grocery bags", scheduledAt: at("2026-12-29T02:30:00Z"), targets: [tgt("youtube", "yt1", "bizwithrishi"), tgt("instagram", "ig1", "@bizwithrishi")] },
  { title: "Party bills", scheduledAt: at("2026-12-29T12:30:00Z"), targets: [tgt("facebook", "fb1", "Outlly Page")] },
  { title: "Next week", scheduledAt: at("2026-12-29T19:00:00Z"), targets: [tgt("threads", "th1", "outlly")] },
];

describe("R1616 the day's posts on Home's line", () => {
  test("every post that goes out on the next post's day, per account, in its own time; the next day is left out", () => {
    const l = nextPostLine(rows, tz, null, now)!;
    expect(l).toMatchObject({ day: "today", dayKey: "2026-12-29", total: 3, when: "today at 8:00 AM", title: "Grocery bags" });
    expect(l.items).toEqual([
      { platform: "youtube", handle: "@bizwithrishi", time: "8:00 AM", title: "Grocery bags" },
      { platform: "instagram", handle: "@bizwithrishi", time: "8:00 AM", title: "Grocery bags" },
      { platform: "facebook", handle: "Outlly Page", time: "6:00 PM", title: "Party bills" },
    ]);
  });
  test("a picked profile sees only its own; a post with no account in reach still counts once", () => {
    expect(nextPostLine(rows, tz, ["ig1"], now)!.items.map((i) => i.platform)).toEqual(["instagram", ""]);
    expect(nextPostLine(rows, tz, ["ig1"], now)!.total).toBe(2);
    expect(nextPostLine([], tz, null, now)).toBeNull();
  });
  test("one post reads as a sentence; several give the count, then each with its time", () => {
    const one = nextPostCopy(nextPostLine([rows[1]!], tz, null, now));
    expect(one).toMatchObject({ lead: "Your next post goes live today at 6:00 PM", timed: false, href: "/calendar?day=2026-12-29" });
    expect(one.label).toBe("Your next post goes live today at 6:00 PM: Facebook Outlly Page, Party bills. Open the calendar");
    const many = nextPostCopy(nextPostLine(rows, tz, null, now));
    expect(many.lead).toBe("3 posts go live today");
    expect(many.timed).toBe(true);
    // R1621: Home's closed row says only how many and when.
    expect([one.short, many.short, nextPostCopy(null).short]).toEqual(["1 post today", "3 posts today", "No posts scheduled"]);
    expect(many.label).toBe("3 posts go live today: 8:00 AM, YouTube @bizwithrishi, Grocery bags; 8:00 AM, Instagram @bizwithrishi, Grocery bags; 6:00 PM, Facebook Outlly Page, Party bills. Open that day in the calendar");
    expect(nextPostCopy(nextPostLine(rows.slice(2), tz, null, now)).lead).toBe("Your next post goes live tomorrow at 12:30 AM");
  });
  test("a busy day sends at most NEXT_ITEMS_MAX, and the count and the label still cover the rest", () => {
    const busy: NextPostRow[] = Array.from({ length: 11 }, (_, k) => ({ title: `Clip ${k}`, scheduledAt: at(`2026-12-30T0${Math.floor(k / 2)}:${k % 2 ? "30" : "00"}:00Z`), targets: [tgt("youtube", "yt1", "bizwithrishi")] }));
    const l = nextPostLine(busy, tz, null, now)!;
    expect(l.total).toBe(11);
    expect(l.items.length).toBe(NEXT_ITEMS_MAX);
    const c = nextPostCopy(l);
    expect(c.lead).toBe("11 posts go live tomorrow");
    expect(c.label).toContain("; and 3 more. Open that day in the calendar");
  });
});

describe("R1616 where the line leads (R1621 replaced the stepping with one row that opens in place)", () => {
  test("Home asks for the day, and the tap opens that day in the calendar", () => {
    const page = read("app/(studio)/home/page.tsx");
    expect(page).toContain("take: 24 }),");
    expect(page).toContain("socialAccount: { select: { username: true } }");
    expect(page).toContain("const nextPost = nextPostLine(next, user.timezone, scope.accountIds);");
    expect(read("app/(studio)/calendar/page.tsx")).toContain("const asked = sp.day;");
  });
});
