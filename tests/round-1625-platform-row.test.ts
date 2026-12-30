/**
 * R1625 (user, 12-30): on a computer, Comments, Messages, Analytics, Calendar, Content and Content Intelligence pick profiles with Home's bar (platforms by name
 * and count, opening to their photos, across the whole width). On a phone or a tablet, Analytics has its menu button, and
 * the Inbox has the same kind of button for its profiles.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "@radix-ui/react-tooltip";
import { PlatformRow } from "../components/accounts/PlatformRow";
import { ProfilesBar } from "../components/accounts/ProfilesBar";
import * as core from "../lib/accounts-bar-core";
import { platformsLinked } from "../lib/analytics/nav-core";
import { mergeComments, type CommentData } from "../lib/inbox-core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const P = (id: string, platform: core.BarProfile["platform"], name = id, more: Partial<core.BarProfile> = {}): core.BarProfile => ({ id, platform, name, ...more });
const list = [P("i1", "instagram", "one"), P("i2", "instagram", "two"), P("y1", "youtube", "chan"), P("x1", "x", "me", { issue: "Reconnect needed" })];
const noop = () => {};
const row = (pick: string[], more: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Provider, null, createElement(PlatformRow, { list, pick, onPick: noop, label: "Profiles", countWord: "waiting for a reply", ...more })));
const bar = (more: Record<string, unknown>) => renderToStaticMarkup(createElement(ProfilesBar, { accounts: list, pick: [], onPick: noop, ...more } as never));
/** The opening tag of the button with this attribute. */
const tag = (html: string, mark: string) => html.slice(html.lastIndexOf("<", html.indexOf(mark)), html.indexOf(">", html.indexOf(mark)) + 1);

describe("what a tap does in a row of platforms", () => {
  const more = [...list.slice(0, 2), P("i3", "instagram", "three"), ...list.slice(2)];
  test("as on Home: a photo narrows its platform to it, more taps add or take one away", () => {
    expect(core.tapInPlatform([], "i1", more)).toEqual(["i1"]);
    expect(core.tapInPlatform(["i1", "i2", "i3"], "i2", more)).toEqual(["i2"]);
    expect(core.tapInPlatform(["i2"], "i1", more)).toEqual(["i1", "i2"]);
    expect(core.tapInPlatform(["i1", "i2"], "i1", more)).toEqual(["i2"]);
    expect(core.tapInPlatform(["i1", "y1"], "i2", more)).toEqual(["i1", "i2", "y1"]);
    expect(core.tapInPlatform(["i1"], "y1", more)).toEqual(["y1"]);
    expect(core.tapInPlatform(["i1"], "gone", more)).toEqual(["i1"]);
  });
  test("taking the last one away is the whole platform again, or all when there is no other platform", () => {
    expect(core.tapInPlatform(["i2"], "i2", more)).toEqual(["i1", "i2", "i3"]);
    expect(core.tapInPlatform(["i2"], "i2", more.slice(0, 3))).toEqual([]);
  });
  test("the only profile of a platform goes back to all, never round in circles", () => {
    expect(core.tapInPlatform(["y1"], "y1", list)).toEqual([]);
  });
  test("a platform can be added to what is picked, and taken away again", () => {
    expect(core.addPlatform(["y1"], "instagram", list)).toEqual(["i1", "i2", "y1"]);
    expect(core.addPlatform(["i1", "i2", "y1"], "instagram", list)).toEqual(["y1"]);
    expect(core.addPlatform(["i1", "y1"], "instagram", list)).toEqual(["i1", "i2", "y1"]);
  });
  test("profiles come in groups, in the platforms' order", () => {
    expect(core.groupProfiles(core.orderProfiles([list[3]!, list[0]!, list[2]!, list[1]!])).map((g) => [g.platform, g.accounts.map((a) => a.id)])).toEqual([
      ["instagram", ["i1", "i2"]],
      ["youtube", ["y1"]],
      ["x", ["x1"]],
    ]);
  });
});

describe("the row", () => {
  test("All, then every platform with its name and its number of profiles", () => {
    const h = row([]);
    expect(tag(h, 'aria-label="All profiles, 4"')).toContain('aria-pressed="true"');
    for (const [p, l] of [["instagram", "Instagram, 2"], ["youtube", "YouTube, 1"], ["x", "X, 1"]]) {
      expect(tag(h, `data-platform="${p}"`)).toContain(`aria-label="${l}"`);
      expect(tag(h, `data-platform="${p}"`)).toContain('aria-pressed="false"');
    }
    expect(h).not.toContain("data-profile=");
  });
  test("one profile is pressed on its own; a whole platform is pressed with all of its profiles", () => {
    const one = row(["i1"]);
    expect(tag(one, 'data-profile="i1"')).toContain('aria-pressed="true"');
    expect(tag(one, 'data-profile="i2"')).toContain('aria-pressed="false"');
    expect(tag(one, 'data-platform="instagram"')).toContain('aria-pressed="false"');
    expect(tag(one, 'aria-label="All profiles, 4"')).toContain('aria-pressed="false"');
    const whole = row(["i1", "i2"]);
    expect(tag(whole, 'data-platform="instagram"')).toContain('aria-pressed="true"');
    expect(tag(whole, 'data-profile="i2"')).toContain('aria-pressed="true"');
  });
  test("a whole platform keeps the ring on its name when another platform is picked too", () => {
    const h = row(["i1", "i2", "x1"]);
    for (const p of ["instagram", "x"]) expect(tag(h, `data-platform="${p}"`)).toContain('aria-pressed="true"');
    expect(tag(row(["i1", "x1"]), 'data-platform="instagram"')).toContain('aria-pressed="false"');
  });
  test("only the platform with the pick is open", () => {
    const h = row(["y1"]);
    expect(tag(h, 'data-glide="p:youtube"')).toContain("data-glide-open");
    expect(tag(h, 'data-glide="p:instagram"')).toContain("<button");
    expect([...h.matchAll(/data-profile="(\w+)"/g)].map((m) => m[1])).toEqual(["y1"]);
    expect([...row(["i1", "y1"]).matchAll(/data-profile="(\w+)"/g)].map((m) => m[1])).toEqual(["i1", "i2", "y1"]);
  });
  test("one platform only: its profiles are there without a tap", () => {
    const h = row([], { list: list.slice(0, 2) });
    expect(h).toContain('aria-label="All profiles, 2"');
    expect(h).not.toContain("data-platform=");
    expect(h.match(/data-profile="/g)!.length).toBe(2);
  });
  test("replies waiting and a lost sign-in are in the words, not only in a badge", () => {
    const h = row([], { counts: { i1: 3, i2: 120 } });
    expect(tag(h, 'data-platform="instagram"')).toContain('aria-label="Instagram, 2, 123 waiting for a reply"');
    expect(h).toContain(">99+<");
    const open = row(["i1", "i2"], { counts: { i1: 3, i2: 40 } });
    expect(tag(open, 'data-profile="i1"')).toContain("on Instagram, 3 waiting for a reply");
    expect(open).not.toContain(">43<");
    expect(tag(row(["x1"]), 'data-profile="x1"')).toContain("Reconnect needed");
  });
  test("a platform's own page: one profile at a time, no All, and its name only in the title", () => {
    const h = row(["i1"], { single: true, list: list.slice(0, 2) });
    expect(h).not.toContain("All profiles");
    expect(h).not.toContain("data-platform=");
    expect(tag(h, 'data-profile="i1"')).toContain('aria-pressed="true"');
  });
});

describe("where each selector shows", () => {
  test("`wide`: the platform row from 640px up, the photos below it", () => {
    const h = bar({ wide: true });
    expect(h.indexOf('class="min-w-0 flex-1 max-sm:hidden"')).toBeLessThan(h.indexOf("data-platform-row"));
    expect(h).toContain('<div class="min-w-0 sm:hidden">');
    expect(h).not.toContain("data-profiles-menu");
  });
  test("`menu`: one button on phones and tablets (below 1280px) that names the pick, the platform row above that", () => {
    const m = bar({ wide: true, menu: true });
    expect(tag(m, "data-profiles-menu")).toContain("xl:hidden");
    expect(m).toContain('<div class="min-w-0 flex-1 max-xl:hidden">');
    expect(m).not.toContain("max-sm:hidden\"><div data-platform-row");
    // The list of every profile beside the row goes with the row.
    expect(tag(m, 'title="All profiles"')).toContain("max-xl:hidden");
    expect(tag(bar({ wide: true, menu: true }), "data-profiles-menu")).toContain('aria-label="Profiles: all 4 profiles"');
    const one = bar({ wide: true, menu: true, pick: ["y1"] });
    expect(tag(one, "data-profiles-menu")).toContain("on YouTube");
  });
  test("every other page keeps its row of photos", () => {
    const h = bar({});
    expect(h).not.toContain("data-platform-row");
    expect(h).not.toContain("data-profiles-menu");
  });
  test("the Inbox has both; Analytics has the row on every screen, on a phone under its own menu", () => {
    expect(src("components/inbox/InboxView.tsx")).toMatch(/<ProfilesBar\s+wide\s+menu\s/);
    expect(src("components/analytics/AnalyticsView.tsx")).toContain("<ProfilesBar wide accounts=");
    expect(src("components/analytics/PlatformDashboardView.tsx")).toMatch(/<ProfilesBar\s+single\s+wide\s/);
    expect(src("components/analytics/PlatformTabs.tsx")).toContain("<AnalyticsMenu links={links} />");
  });
  test("Calendar, Content, the vault and Content Intelligence have it too", () => {
    for (const p of ["components/calendar/CalendarView.tsx", "components/content/ContentLibrary.tsx", "components/content/vault/AccountSwitcher.tsx", "components/intelligence/ScopePicker.tsx"]) expect(src(p)).toContain("<ProfilesBar wide accounts={bar}");
  });
  test("the Content tabs are as wide as the bar under them: equal parts, on a row of their own", () => {
    const t = src("components/content/ContentTabs.tsx");
    expect(t).not.toContain("sm:w-auto");
    expect(t).toContain("sm:flex-1 sm:px-5");
    expect(t.match(/className=\{cn\("flex w-full", className\)\}/g)!.length).toBe(2);
    expect(t).toMatch(/\{aside\}\n {6}<\/div>\n {6}<ContentTabs className="relative mt-4" \/>/);
  });
  test("the section rows of Content and Analytics are as tall as the bar too, with the whole height to click", () => {
    const c = src("components/content/ContentTabs.tsx");
    expect(c).toContain("sm:h-11 sm:items-center sm:overflow-visible sm:p-[3px]");
    expect(c).toContain("sm:h-9 sm:flex-1");
    expect(c).toContain("sm:before:-inset-y-1");
    const a = src("components/analytics/PlatformTabs.tsx");
    expect(a).toContain("flex h-11 w-max min-w-full items-center");
    expect(a).toContain("flex h-9 w-full items-center justify-center");
    expect(a).toContain("before:-inset-y-1");
    // Too many platforms for the page: the closed ones are logos, with their name for screen readers and on hover.
    expect(a).toContain("{t.platform && !t.active ? <span className={FIT_LABEL}>{t.label}</span> : t.label}");
    expect(a).toContain("title={t.platform ? t.label : undefined}");
  });
  test("the collage above the Content tabs ends where its fade ends, so no slice of a row shows over the button", () => {
    expect(src("components/content/ContentLibrary.tsx")).toContain('height={104} className="[clip-path:inset(-3rem_-1rem_0)]" />}');
  });
  test("in Analytics the bar has a whole row: refresh and download are beside the range, and come before it in reading order", () => {
    const v = src("components/analytics/AnalyticsView.tsx");
    expect(v).toContain('className="col-span-full row-start-3 lg:row-start-2" />');
    expect(v.indexOf("<ReportButtons ")).toBeLessThan(v.indexOf("<ProfilesBar wide"));
    const d = src("components/analytics/PlatformDashboardView.tsx");
    expect(d).toContain('className={cn("col-span-full", live ? "row-start-3 lg:row-start-2" : "row-start-2")}');
    expect(d.indexOf('aria-label="Refresh now"')).toBeLessThan(d.indexOf("<ProfilesBar"));
  });
  test("it is Home's bar: the same shapes, from the same file", () => {
    expect(src("components/accounts/PlatformRow.tsx")).toContain('import { F_IN, F_OFF, F_ON, F_PILL } from "@/components/calendar/QuickBar";');
  });
  test("a pick never takes another account out of the bar while its comments are still here", () => {
    const acc = (id: string, platform: string) => ({ id, platform, name: id, handle: id });
    const com = (id: string, accountId: string) => ({ id, accountId, targetId: "t", platform: "facebook", createdAt: "2026-12-30T05:00:00.000Z" });
    const d = (more: object) => ({ comments: [], errors: [], targets: 1, ...more }) as unknown as CommentData;
    const prev = d({ comments: [com("c1", "f1"), com("c2", "i1")], accounts: [acc("i1", "instagram"), acc("f1", "facebook"), acc("y1", "youtube")] });
    const r = mergeComments(prev, d({ comments: [com("c3", "i1")], accounts: [acc("i1", "instagram")], elsewhere: [{ id: "f1" }, { id: "y1" }] }), ["i1"]);
    expect(r.accounts!.map((a) => a.id)).toEqual(["i1", "f1"]);
    expect(r.elsewhere!.map((h) => h.id)).toEqual(["y1"]);
    // The account that was asked about is what the answer says it is.
    expect(mergeComments(prev, d({ accounts: [acc("y1", "youtube")] }), ["i1"]).accounts!.map((a) => a.id)).toEqual(["y1", "f1"]);
  });
  test("the row is measured where its items were laid out, not where they are while they glide", () => {
    const f = src("lib/client/fit-row.ts");
    expect(f).toContain("if (!el.getAnimations?.({ subtree: true }).length) return el.scrollWidth;");
    expect(f).toContain("need: rowNeed(el), room: el.clientWidth });");
  });
  test("the Analytics tabs and the phone's menu name the platforms of the profiles bar, needing a sign-in or not", () => {
    const p = (platform: string, status: string) => ({ platform, status }) as Parameters<typeof platformsLinked>[0][number];
    expect(platformsLinked([p("x", "needs_reconnect"), p("instagram", "needs_reconnect"), p("instagram", "connected"), p("instagram", "expired")])).toEqual({ x: "reconnect", instagram: "connected" });
    expect(platformsLinked([])).toEqual({});
    const t = src("components/analytics/PlatformTabs.tsx");
    expect(t).toContain("<p className={label}>Platforms</p>\n                <ul>{plats.map(row)}</ul>");
  });
  test("the rows of Calendar and Content Intelligence end where the profiles bar ends", () => {
    const l = src("components/calendar/LayoutSwitch.tsx");
    expect(l).toContain("sm:h-11 sm:grow-[999] sm:items-center");
    expect(l).toContain("before:-inset-y-1 sm:h-9 sm:min-h-0");
    expect(src("components/calendar/CalendarToolbar.tsx")).toContain("sm:max-lg:grow");
    expect(src("components/calendar/SummaryChips.tsx")).toContain("w-max min-w-full");
    const i = src("components/intelligence/IntelligenceView.tsx");
    expect(i).toContain('className="flex-1 bg-secondary/60 sm:max-w-80 [&>svg:last-child]:ml-auto"');
    expect(src("components/intelligence/SectionNav.tsx")).toContain("shrink-0 grow items-center justify-center");
  });
  test("on a tablet the open menus stand in two columns, exactly as wide as their button", () => {
    const t = src("components/analytics/PlatformTabs.tsx");
    expect(t).toContain('plats.length > 0 && "sm:grid sm:grid-cols-2 sm:gap-x-2"');
    expect(t).toContain("absolute inset-x-0 top-full");
    expect(t).not.toContain("44rem");
    const p = src("components/accounts/ProfilesBar.tsx");
    expect(p).toContain('menu && "sm:grid sm:grid-cols-2 sm:content-start sm:gap-x-2"');
    expect(p).toContain("sm:w-[var(--radix-popover-trigger-width)] xl:hidden");
  });
  test("Pip steps aside while the Analytics menu of a phone is open", () => {
    expect(src("app/globals.css").replace(/\r\n/g, "\n")).toContain("@media (max-width: 639.98px), (max-height: 500px) {\n  html:has(#an-menu) .pc-dock:not([data-open]) {");
  });
  test("a menu starts clean every time, and the logo in it follows the theme", () => {
    const p = src("components/accounts/ProfilesBar.tsx");
    expect(p).toContain("if (menu || single) shut(false);");
    expect(p).toContain("<Popover.Root open={open} onOpenChange={shut}>");
    const t = src("components/analytics/PlatformTabs.tsx");
    expect(t.match(/surface="light"/g)!.length).toBe(1);
    expect(t).toContain('{t.active && t.platform ? <PlatformOrb platform={t.platform} size={22} surface="light" /> : t.icon}');
  });
  test("no dashes in the new files", () => {
    for (const p of ["components/accounts/PlatformRow.tsx", "lib/client/pick-press.ts"]) expect(src(p)).not.toMatch(/[\u2013\u2014]/);
  });
});
