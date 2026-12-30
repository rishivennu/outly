/**
 * R1624 (user, 12-30): the Analytics header: the range is one pill beside the headline, the dates are a line under it,
 * and the row that held seven range options is the connected profiles. The open tab is solid Outlly lime. A lost
 * sign-in is a button beside the profiles, not a strip across the page.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const view = src("components/analytics/AnalyticsView.tsx");
const dash = src("components/analytics/PlatformDashboardView.tsx");
const tabs = src("components/analytics/PlatformTabs.tsx");
const bar = src("components/accounts/ProfilesBar.tsx");
const header = view.slice(view.indexOf("const header = ("), view.indexOf("// Nothing from these profiles in this range."));

describe("header", () => {
  test("every range is still there, in one menu that ticks the one in use", () => {
    for (const l of ["7 days", "30 days", "90 days", "6 months", "1 year", "2 years"]) expect(view).toContain(`label: "${l}"`);
    expect(view).toContain('{ id: "custom", label: "Custom range", checked: custom, onSelect: onCustom }');
    expect(view).toContain("RANGES.filter((r) => r.d <= maxDays)");
    expect(view).not.toContain('role="radiogroup" aria-label="Time range"');
  });
  test("the dates and the comparison are under the headline", () => {
    expect(header.indexOf("{head.after}")).toBeLessThan(header.indexOf("{rangeLabel(data.window)}"));
    expect(header).toContain("{head.compare}");
    expect(header).toContain("{data.window.clamped &&");
  });
  test("one profile picker, one place for problems, refresh and download at the end of the row", () => {
    expect(header.split("<ProfilesBar ").length).toBe(2);
    expect(header).toContain('aria-label="Refresh numbers"');
    expect(header).toContain("<ReportButtons ");
    expect(existsSync("components/analytics/AccountDrill.tsx")).toBe(false);
  });
  test("the numbers are named after the profiles they belong to, and dimmed while another pick loads", () => {
    expect(view).toContain("const shownPick = pickOf(at.acct);");
    expect(view).toContain("const next = await cachedApi<AnalyticsSummary>(askUrl(want), quiet ? 0 : 60_000, turn.signal);\n      if (!turn.live()) return;");
    expect(view).toContain('<div className={dim} data-testid="analytics-body">');
    expect(view).toContain("turns.stop();");
  });
  test("no posts from the picked profiles is said in words, with the way back to all of them", () => {
    const empty = view.slice(view.indexOf("// Nothing from these profiles in this range."), view.lastIndexOf("{header}"));
    expect(empty).toContain("{header}");
    expect(empty).toContain("No posts from ${pickText(shownPick, bar)} in this range");
    expect(empty).toContain("Show all profiles");
  });
  test("a platform's page has the same header, one profile at a time", () => {
    expect(dash).toMatch(/<ProfilesBar\s+single\s/);
    expect(dash).toContain('testId="range-picker"');
    expect(dash).toContain("if (asking.current && !opts.picked) return;");
  });
});

describe("tabs", () => {
  test("the open one is lime with dark words, the others are quiet words on nothing", () => {
    expect(tabs).toContain('layoutId="an-tab" className="bg-lime shadow-none"');
    expect(tabs).toContain('t.active ? "font-semibold text-lime-foreground" : "font-medium text-muted-foreground');
    expect(tabs).not.toMatch(/className="gseg/);
  });
  test("a rule before the platforms and one before Links", () => {
    expect(tabs).toContain('{plats.length > 0 && rule("r1")}');
    expect(tabs).toContain('{rule("r2")}');
    expect(tabs).toContain('<li key={k} aria-hidden="true"');
  });
});

describe("the bar", () => {
  test("says a state in words and shape, never in colour alone", () => {
    expect(bar).toContain("aria-pressed={on}");
    expect(bar).toContain("waiting, a.issue].filter(Boolean).join");
    expect(bar).toContain("on ? ON : OFF");
  });
  test("one tap for one profile, Ctrl, Shift, Cmd or a long press for several", () => {
    const press = src("lib/client/pick-press.ts"); // R1625: shared with the platform row
    expect(press).toContain("if (e.metaKey || e.ctrlKey || e.shiftKey) onAdd();");
    expect(press).toContain("HOLD_MS");
    expect(bar).toContain("usePickPress(onOnly, onAdd)");
  });
  test("search, platforms and ticks are in the list, and it opens without the phone's keyboard", () => {
    expect(bar).toContain('placeholder="Search profiles"');
    expect(bar).toContain('aria-label="Pick a platform"');
    expect(bar).toContain('role={single ? "radio" : "checkbox"}');
    expect(bar).toContain('window.matchMedia("(hover:hover)").matches');
  });
  test("no dashes or emoji in the copy of the shared pieces", () => {
    for (const p of ["components/accounts/ProfilesBar.tsx", "components/accounts/AccountHealth.tsx", "components/accounts/ProfileFace.tsx", "components/analytics/ReportButtons.tsx", "lib/accounts-bar-core.ts", "components/home/NeedsAttention.tsx", "app/api/issues/dismiss/route.ts"]) {
      expect(src(p)).not.toMatch(/[\u2013\u2014]/);
      expect(src(p)).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    }
  });
});

describe("Home", () => {
  const home = src("components/home/NeedsAttention.tsx");
  test("every problem has a Dismiss button, with Undo, and Dismiss all when there are several", () => {
    expect(home).toContain("aria-label={`Dismiss: ");
    expect(home).toContain('label: "Undo"');
    expect(home).toContain("Dismiss all");
    expect(home).toContain('api<{ issues: Issue[] }>("/api/issues/dismiss"');
  });
  test("it is saved for the person who pressed it, never by a viewer on someone else's account", () => {
    const r = src("app/api/issues/dismiss/route.ts");
    expect(r).toContain("patchUiPrefs(realUserId(user)");
    expect(r).toContain(".strict()");
  });
});
