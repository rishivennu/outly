/**
 * R1621: Home's top, compact. One header (wordmark, bell, Pip, menu, no page name), "Hey, Name." with the dashboard
 * switch as two icons beside it, the day's posts as one row that opens in place, the accounts as one row that fills the
 * width, dates and 7D/30D/90D as one row, KPI cards of two lines, and only the filters held at the top on scroll.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { nextPostCopy, type NextPostLine } from "../lib/home/next-post";
import { DayPlan } from "../components/dashboard/DayPlan";
import { TopPosts } from "../components/dashboard/TopPosts";
import { QuickBar } from "../components/calendar/QuickBar";
import { FIT_SUB } from "../lib/client/fit-row";
import type { CalendarAccount } from "../lib/calendar/load";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const home = src("components/dashboard/PulseHome.tsx");
const skel = src("components/dashboard/PulseSkeleton.tsx");
const nav = src("components/shell/Nav.tsx");
const css = src("app/globals.css");
const block = css.slice(css.indexOf("/* R1621 */"), css.indexOf("/* end R1621 */"));
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const item = (platform: string, time: string, title: string) => ({ platform, handle: "@me", time, title });
const day = (items: ReturnType<typeof item>[], total = items.length): NextPostLine => ({ when: `today at ${items[0]!.time}`, title: items[0]!.title, day: "today", dayKey: "2026-12-29", total, items });

describe("header", () => {
  test("Home's name steps out and Pip joins the bell and the menu; every other page keeps its name", () => {
    const bar = nav.slice(nav.indexOf("export function MobileTopBar()"));
    expect(bar).toContain('const home = path === "/home";');
    expect(bar).toContain("{!home && (");
    expect(bar).toContain('{home && <PipEntry className="mtop-pip h-11 w-11" />}');
    expect(bar.indexOf("<NoticesBell")).toBeLessThan(bar.indexOf("<PipEntry"));
    expect(bar.indexOf("<PipEntry")).toBeLessThan(bar.indexOf("<MobileDrawer"));
    expect(bar).toContain('data-mtop=""');
  });
  test('"Hey, Name." and the switch share a row, in the page and in its skeleton', () => {
    for (const s of [home, skel]) {
      expect(s).toContain('Hey, {firstName || "there"}.</h1>');
      expect(s).not.toContain("Welcome back");
    }
    const row = home.slice(home.indexOf("<header data-enter"), home.indexOf("<DayPlan next={nextPost} />"));
    expect(row).toContain('<DashboardSwitch current="pulse" />');
    expect(row).toContain('<PipEntry className="home-pip" />');
    expect(row).toContain('href="/create"');
  });
  test("the switch is two icons that keep their names for screen readers and as tooltips", () => {
    const sw = src("components/home/DashboardSwitch.tsx");
    for (const s of ['role="radiogroup" aria-label="Dashboard style"', "aria-label={label}", "title={label}", 'label: "Classic"', 'label: "Analytics"', "grid h-9 w-11"]) expect(sw).toContain(s);
  });
});

describe("the day's posts", () => {
  test("closed: the count, the next platform and its time; the row is the button", () => {
    const h = html(createElement(DayPlan, { next: day([item("youtube", "6:00 PM", "Grocery bags"), item("instagram", "7:00 PM", "Party bills")]) }));
    expect(h).toMatch(/<button[^>]*aria-expanded="false"[^>]*data-day-toggle/);
    for (const t of ["2 posts today", ", next: YouTube", "6:00 PM", "Show the details"]) expect(h).toContain(t);
    expect(h).not.toContain("data-day-list");
  });
  test("opened, every post is there in full with a way to the calendar", () => {
    const d = src("components/dashboard/DayPlan.tsx");
    const list = d.slice(d.indexOf('data-day-list=""'));
    expect(list).toContain("{c.items.map((it, i) => (");
    for (const s of ["{it.title}", "pname(it.platform), it.handle", "{it.time}", "href={c.href}", "All ${total} in the Calendar"]) expect(list).toContain(s);
    expect(list.slice(list.indexOf("{it.title}") - 90, list.indexOf("{it.title}"))).not.toContain("truncate");
  });
  test("nothing booked: a link to the composer", () => {
    const h = html(createElement(DayPlan, { next: null }));
    expect(h).toContain('href="/create"');
    expect(h).not.toContain("data-day-toggle");
  });
  test("the short count, singular and plural", () => {
    expect(nextPostCopy(day([item("youtube", "6:00 PM", "A")])).short).toBe("1 post today");
    expect(nextPostCopy(day([item("youtube", "6:00 PM", "A")], 11)).short).toBe("11 posts today");
  });
  test("the line that moved by itself is gone, with its timer and its styles", () => {
    expect(existsSync("components/dashboard/NextPostLine.tsx")).toBe(false);
    expect(css).not.toContain("nextline-in");
    expect(src("lib/home/next-post.ts")).not.toContain("NEXT_ROTATE_MS");
  });
});

describe("accounts", () => {
  const acc = (id: string, platform: string, username: string): CalendarAccount => ({ id, platform, username, displayName: username, avatar: null, status: "active" }) as unknown as CalendarAccount;
  const accounts = [acc("a", "instagram", "one"), acc("b", "instagram", "two"), acc("c", "youtube", "three"), acc("d", "facebook", "four")];
  const h = html(createElement(QuickBar, { accounts, pick: { platform: null, accounts: [] }, onPick: () => {}, allLabel: "All platforms", fill: true }));
  test("Home: every platform takes a share of the row, with its account count beside its logo on every width", () => {
    const logos = [...h.matchAll(/<button[^>]*data-cal-platform="[^"]*"[^>]*>/g)].map((m) => m[0]);
    expect(logos.length).toBe(3);
    for (const b of logos) for (const c of ["grow", "min-h-11", "min-w-11"]) expect(b.match(/class="([^"]*)"/)![1]!.split(" ")).toContain(c);
    expect(h).toContain('aria-label="Instagram, 2"');
    expect(h).toMatch(/tabular-nums text-\[13px\] text-muted-foreground">2<\/span>/);
  });
  test("the pick is a soft pane with a thin lime edge; the rest carry no lime and no outline", () => {
    const all = h.match(/<button[^>]*data-glide="all"[^>]*>/)![0];
    expect(all).toContain('aria-pressed="true"');
    expect(all).toContain("ring-[1.5px]");
    for (const b of h.match(/<button[^>]*data-cal-platform="[^"]*"[^>]*>/g)!) expect(b).not.toMatch(/lime|hairline|--pick/);
  });
  test("the Calendar's own bar did not change", () => {
    const cal = html(createElement(QuickBar, { accounts, pick: { platform: null, accounts: [] }, onPick: () => {} }));
    expect(cal).toContain("rounded-full");
    expect(cal).not.toContain("rounded-[14px]");
    expect(FIT_SUB).toContain("fit=compact");
  });
});

describe("dates, numbers and lists", () => {
  test("dates and range: one row with three 44px-touch buttons, a labelled group and arrow keys", () => {
    const r = home.slice(home.indexOf("function RangeRow("), home.indexOf("const rangeUrl"));
    for (const s of ['aria-label="Date range"', "onKeyDown={onKey}", "seg-hit", "aria-checked={r === range}", 'aria-live="polite"']) expect(r).toContain(s);
    expect(r).not.toContain("flex-wrap");
    // 30px panes: the shared 4px reach would stop at 38px, so this row reaches 7px.
    expect(r).toContain('data-range-row=""');
    expect(block).toContain("[data-range-row] .seg-hit::before { inset: -7px 0; }");
    expect(block).toContain("@media (max-width: 1023.98px) { [data-range-row] .seg-hit::before { inset: -5px 0 -9px; } }");
    expect(block).not.toContain("pointer-events: none; }\n.home-filters >");
    expect(block).toContain('.home-filters button[aria-pressed="true"]:focus-visible { outline: 2px solid hsl(var(--foreground)); outline-offset: -4px; }');
  });
  test("KPI cards: the change sits on the label's line, the trend beside the number; the exact change is still spoken", () => {
    const k = home.slice(home.indexOf("const KpiCard = memo("), home.indexOf("function RangeRow("));
    const at = (s: string) => { expect(k).toContain(s); return k.indexOf(s); };
    expect(at("{k.label}</span>")).toBeLessThan(at("<Delta d={k.d} />"));
    expect(at("<Delta d={k.d} />")).toBeLessThan(at("<RollingNumber"));
    expect(at("<RollingNumber")).toBeLessThan(at('data-kpi-spark=""'));
    expect(home).toContain('<span className="sr-only">{d.long}</span>');
    expect(home).toContain('t.replace(/(\\d{3,})\\.\\d%$/, "$1%")');
  });
  test("a computer shows the whole top list, a phone the first three", () => {
    const posts = [0, 1, 2, 3, 4].map((i) => ({ postId: `p${i}`, title: `Post ${i}`, thumbnailUrl: null, platform: "youtube", views: 100 - i }));
    const h = html(createElement(TopPosts, { top: posts, empty: "" }));
    expect(h.match(/max-lg:hidden/g)?.length).toBe(2);
    expect(h).toMatch(/data-top-more=""[^>]*class="[^"]*lg:hidden/);
  });
});

describe("scrolling", () => {
  test("only the filters stay: one 52px row under the header, at the very top when it folds, on a surface only while held", () => {
    expect(block).toContain(".home-filters { position: sticky;");
    // The Android app shell has a bar that never folds: the row stays under it there.
    expect(block).toContain("html:not([data-app]):has(.mtop[data-folded]) .home-filters { top: calc(var(--va-h, 0px) + var(--sa-t)); }");
    expect(block).not.toContain(" html:has(.mtop[data-folded]) .home-filters");
    expect(block).toContain(".home-filters[data-stuck]::before { opacity: 1; }");
    expect(home.match(/(?<!\.)home-filters /g)?.length).toBe(1);
    expect(home).not.toContain('addEventListener("scroll"');
    expect(home).toContain("new IntersectionObserver(");
  });
  test("the phone's range row scrolls away and a native menu with the same three ranges takes over in the bar", () => {
    expect(home).toMatch(/\{hasBar && mini && \(\s*<select aria-label="Date range" value=\{want\.range\}/);
    expect(home).toContain("onChange={(e) => pickRange(Number(e.target.value) as PulseRange)}");
  });
  test("focus and jumps stay clear of the bar and the tab bar; motion and contrast settings are honoured", () => {
    expect(block).toContain("scroll-padding-top");
    expect(block).toContain("scroll-padding-bottom");
    expect(block).toContain("@media (prefers-reduced-motion: reduce)");
    expect(block).toContain("@media (forced-colors: active)");
    expect(block).not.toMatch(/linear-gradient|radial-gradient|transition: all/);
  });
});

test("a period label inside a sentence keeps its month capitals", async () => {
  const { inSentence } = await import("../components/intelligence/hub-core");
  expect(inSentence("4 Nov to 1 Dec 2026")).toBe("4 Nov to 1 Dec 2026");
  expect(inSentence("The 28 days before")).toBe("the 28 days before");
});
