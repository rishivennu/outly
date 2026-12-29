/**
 * R1611: one auto layout for every row of pickers (user 12-28: "there was no auto layout feature, this was the main cause
 * we keep facing these issues"). A FitRow is one line: names while they fit; on a phone, or when they would not fit, a
 * platform is its logo and a profile its photo with the platform badge; it swipes and fades only when even that is too
 * wide. Each picker below is pinned to it, so a new one that wraps or squashes stands out.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FIT_ICON, FIT_LABEL, FIT_ONLY, FIT_PHONE, FIT_ROW, fadeOf, fitCompact } from "../lib/client/fit-row";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1611 FitRow rules", () => {
  test("compact on a phone, or whenever the words are wider than the row", () => {
    expect(fitCompact({ phone: true, onPhone: true, need: 100, room: 300 })).toBe(true);
    expect(fitCompact({ phone: false, onPhone: true, need: 300, room: 300 })).toBe(false);
    expect(fitCompact({ phone: false, onPhone: true, need: 301, room: 300 })).toBe(false); // 1px of rounding is a fit
    expect(fitCompact({ phone: false, onPhone: true, need: 420, room: 300 })).toBe(true);
    // A tool row that keeps its words on a phone while they fit.
    expect(fitCompact({ phone: true, onPhone: false, need: 280, room: 300 })).toBe(false);
    expect(fitCompact({ phone: true, onPhone: false, need: 380, room: 300 })).toBe(true);
  });

  test("only the edge with more behind it fades", () => {
    expect(fadeOf(0, 300, 300)).toBe("");
    expect(fadeOf(0, 600, 300)).toBe("end");
    expect(fadeOf(150, 600, 300)).toBe("both");
    expect(fadeOf(300, 600, 300)).toBe("start");
  });

  test("one line that swipes inside itself, with words that give way to the picture", () => {
    for (const c of ["group/fit", "edge-fade", "scrollbar-none", "flex-nowrap", "overflow-x-auto", "min-w-0"]) expect([c, FIT_ROW.split(" ").includes(c)]).toEqual([c, true]);
    expect(FIT_LABEL).toBe("group-data-[fit=compact]/fit:sr-only");
    expect(FIT_ONLY).toContain("group-data-[fit=compact]/fit:inline-flex");
    expect(FIT_ICON).toContain("group-data-[fit=compact]/fit:min-w-11");
    expect(FIT_PHONE).toBe("(max-width: 639.98px)");
    const hook = src("lib/client/fit-row.ts");
    expect(hook).toContain("new ResizeObserver(fit)");
    expect(hook).toContain('phone?.addEventListener?.("change", fit)');
    expect(hook).toContain("document.fonts?.ready.then(fit)");
    expect(hook).toContain("useLayoutEffect"); // measured before paint: never a frame of the wrong layout
  });
});

describe("R1611 every account and platform picker is a FitRow", () => {
  test("Calendar QuickBar: logos and photos (with the platform badge) on a phone", () => {
    const s = src("components/calendar/QuickBar.tsx");
    expect(s).toContain("const ROW = FIT_ROW;");
    expect(s).toContain('<div ref={row} role="group" aria-label="Accounts" className={fill ? cn(ROW, "gap-1 sm:gap-2") : ROW}>');
    expect(s).toContain('<PlatformOrb platform={g.platform} size={14} ring className="absolute -bottom-0.5 -right-1" />');
    expect(s).toContain("aria-label={`${name}, ${g.accounts.length}`}");
    // Hooks run before the early return.
    expect(s.indexOf("useFitRow<HTMLDivElement>(picked")).toBeLessThan(s.indexOf("if (live.length < 2) return null;"));
  });

  test("R1612: the account selector is one quiet line; a picked platform opens in place, never a second row", () => {
    const s = src("components/calendar/QuickBar.tsx");
    // No card around it and no sentence under it: the pick is read out only.
    expect(s).not.toContain("card-glass");
    expect(s).not.toContain("ref={under}");
    expect(s).toContain('<p role="status" aria-live="polite" className="sr-only">');
    expect(s).not.toContain(">\n            Clear\n");
    // The open platform is one capsule: its logo, a hairline, then its profile photos.
    expect(s).toContain("if (open !== g.platform) return logo;");
    // R1618: the capsule glides open from the logo it replaces (data-glide, lib/motion/row-glide.ts).
    expect(s).toContain('<div key={g.platform} role="group" aria-label={`${name} profiles`} data-glide={`p:${g.platform}`} data-glide-open="" className={fill ? "flex shrink-0 grow-[2] items-center gap-0.5 rounded-[14px] bg-secondary/50" : "flex shrink-0 items-center gap-0.5 rounded-full bg-secondary/70 p-0.5 hairline"}>');
    // The Calendar toolbar no longer repeats the pick as pills, nor counts it on Filters.
    const t = src("components/calendar/CalendarToolbar.tsx");
    expect(t).toContain('.filter((p) => !pickInBar || (p.key !== "platform" && p.key !== "account"));');
    expect(t).toContain("const lit = pickInBar ? filterCount({ ...filters, platform: null, account: null }) : n;");
    expect(src("components/calendar/CalendarView.tsx")).toContain("pickInBar={selectable(accounts).length > 1}");
    expect(s).toContain('!on && pick.accounts.length > 0 && "opacity-55 [@media(hover:hover)]:hover:opacity-100"');
  });

  test("Calendar summary keeps its words while all four fit, else icon and count", () => {
    const s = src("components/calendar/SummaryChips.tsx");
    expect(s).toContain("useFitRow<HTMLElement>(active, summary ? CHIPS.map((c) => summary[c.key]).join() : \"\", false)");
    expect(s).toContain('<span aria-hidden="true" className={FIT_LABEL}>{label}</span>');
  });

  test("Analytics: By account is one line of photos on a phone; the platform page switcher too; Compare and Standouts", () => {
    const d = src("components/analytics/AccountDrill.tsx");
    // R1618: the same one line of photos on every screen; the desktop grid of account cards is gone.
    expect(d).toContain('<ul ref={row} aria-label="Accounts" className={FIT_ROW} data-testid="account-drill">');
    expect(d).not.toContain("sm:grid-cols-2 lg:grid-cols-4");
    expect(d).toContain('<PlatformOrb platform={a.platform as Platform} size={16} ring className="absolute -bottom-0.5 -right-1" />');
    const e = src("components/analytics/ProfileExtras.tsx");
    expect(e).toContain("const row = useFitRow<HTMLDivElement>(active");
    const c = src("components/analytics/Compare.tsx");
    expect(c).toContain('<div ref={row} role="group" aria-label="Accounts to compare" className={FIT_ROW}>');
    const st = src("components/analytics/Standouts.tsx");
    expect(st).toContain("gseg group/fit edge-fade scrollbar-none flex min-w-0 max-w-full gap-1 overflow-x-auto");
  });

  test("Home profiles: photos in one line on a phone instead of a tile per profile", () => {
    const h = src("components/home/ProfileSwitcher.tsx");
    // R1618: photos on every screen (no desktop tiles), the platform filter and the photos share one line.
    expect(h).toContain('<ul ref={photoRow} aria-label="Profiles" aria-busy={pending} className={cn(FIT_ROW, "flex-[1_1_16rem]")} data-testid="profile-photos">');
    expect(h).not.toContain("sm:grid-cols-2 lg:grid-cols-3");
    expect(h).toContain('<div ref={platRow} role="group" aria-label="Filter by platform" className={cn(FIT_ROW, "max-w-full shrink-0 lg:max-w-[45%]")}>');
  });

  test("Content vault, Inbox chips and Inbox messages filters", () => {
    expect(src("components/content/vault/AccountSwitcher.tsx")).toContain("const ROW = FIT_ROW;");
    expect(src("components/inbox/InboxList.tsx")).toContain('<div ref={row} role="group" aria-label="Platform" className={cn(FIT_ROW, "flex-1 gap-1.5")}>');
    expect(src("components/inbox/messages/ThreadFilters.tsx")).toContain('<div ref={row} role="group" aria-label="Platform" className={cn(FIT_ROW, "gap-1.5")}>');
  });

  test("Content toolbar: one line of search, Select and Sync on a phone; the tools swipe instead of stacking", () => {
    const l = src("components/content/ContentLibrary.tsx");
    expect(l).toContain('<div className="flex items-center gap-2 sm:flex-wrap">');
    expect(l).toContain('className="min-h-[44px] shrink-0 max-sm:min-w-11 max-sm:px-0"');
    expect(l).toContain('<div ref={tabsRow} role="tablist" aria-label="Filter by status" className="edge-fade');
    const t = src("components/content/ContentToolbar.tsx");
    expect(t).toContain('<div ref={row} data-content-toolbar className="edge-fade scrollbar-none -m-1 flex items-center gap-2 overflow-x-auto p-1 sm:m-0 sm:flex-wrap sm:overflow-visible sm:p-0">');
    // The tools always start at Sort, never scrolled to the picked view button.
    expect(t).toContain("|${view}`, true, false);");
    expect(src("lib/client/fit-row.ts")).toContain("const on = follow ? el?.querySelector<HTMLElement>(PICKED) : null;");
  });
});
