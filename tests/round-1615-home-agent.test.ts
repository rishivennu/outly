/** R1615: Home's "Next post" line says what it means; the Agent fits above the phone tab bar with picture pills. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { nextPostCopy, nextPostWhen } from "../lib/home/next-post";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1615 next post line", () => {
  const tz = "Asia/Kolkata";
  const now = new Date("2026-12-28T10:00:00Z"); // 15:30 in India, Mon Dec 28
  test("today, tomorrow, then weekday and date, in the user's zone", () => {
    expect(nextPostWhen(new Date("2026-12-28T14:30:00Z"), tz, now)).toBe("today at 8:00 PM");
    expect(nextPostWhen(new Date("2026-12-29T02:30:00Z"), tz, now)).toBe("tomorrow at 8:00 AM");
    expect(nextPostWhen(new Date("2026-12-30T02:30:00Z"), tz, now)).toBe("Wed, Dec 30 at 8:00 AM");
    // 19:00 UTC on the 28th is already the 29th in India
    expect(nextPostWhen(new Date("2026-12-28T19:00:00Z"), tz, now)).toBe("tomorrow at 12:30 AM");
  });
  test("a sentence, the title, and a tap that goes somewhere useful", () => {
    // R1616: the line also carries the day's posts; one post still reads as the R1615 sentence.
    const one = { when: "tomorrow at 8:00 AM", title: "Reel 2", day: "tomorrow", dayKey: "2026-12-29", total: 1, items: [{ platform: "", handle: "", time: "8:00 AM", title: "Reel 2" }] };
    expect(nextPostCopy(one)).toMatchObject({ lead: "Your next post goes live tomorrow at 8:00 AM", detail: "Reel 2", href: "/calendar?day=2026-12-29", label: "Your next post goes live tomorrow at 8:00 AM: Reel 2. Open the calendar" });
    expect(nextPostCopy({ ...one, title: "  ", items: [] }).detail).toBe("Untitled post");
    expect(nextPostCopy(null)).toMatchObject({ lead: "No posts scheduled", detail: "Schedule one", href: "/create" });
  });
  test("Home and its skeleton draw the same line; the old bare wording is gone", () => {
    // R1617: both draw it through DayPlan (the line, and the day's posts behind a chevron).
    for (const f of ["components/dashboard/PulseHome.tsx", "components/dashboard/PulseSkeleton.tsx"]) {
      expect(read(f)).toContain("<DayPlan next={nextPost} />");
      expect(read(f)).not.toContain("`Next post ${nextPost.when}`");
    }
    expect(read("components/dashboard/DayPlan.tsx")).toContain("<NextPostLine next={next} />");
    expect(read("app/(studio)/home/page.tsx")).toContain("const nextPost = nextPostLine(next, user.timezone, scope.accountIds);");
  });
});

describe("R1615 agent on a phone", () => {
  const view = read("components/agent/AgentView.tsx");
  const bar = read("components/agent/AgentControlBar.tsx");
  const picker = read("components/agent/AccountPicker.tsx");
  test("the workspace ends just above the floating tab bar, and re-measures when the page above it changes", () => {
    expect(view).toContain('document.querySelectorAll<HTMLElement>("nav.mtab, nav.app-tabbar")');
    expect(view).toContain("const bottomRoom = bar !== null ? window.innerHeight - bar + 4 : main ? parseFloat(getComputedStyle(main).paddingBottom) || 0 : 0;");
    expect(view).toContain("if (main) ro.observe(main);");
  });
  test("platform and account pills are pictures alone on a phone; names stay in their labels", () => {
    expect(bar).toContain('const ICON_ONLY = "max-sm:min-w-11 max-sm:justify-center max-sm:px-1";');
    expect(bar).toContain('<span aria-hidden className="max-w-[10rem] truncate max-sm:hidden">{platformText(shownPlatforms)}</span>');
    expect(bar).toContain("aria-label={`Platforms: ${platformText(shownPlatforms)}`}");
    expect(picker).toContain('<span aria-hidden className="min-w-0 truncate max-sm:hidden">{label.text}</span>');
    expect(picker).toContain('<Avatar a={chosen[0]!} size="h-6 w-6 max-sm:h-8 max-sm:w-8" />');
    expect(picker).toContain("aria-label={`Accounts for this chat: ${label.long}`}");
  });
  test("Home line on a phone: the title drops to its own line under the sentence instead of a lone dot", () => {
    const line = read("components/dashboard/NextPostLine.tsx");
    expect(line).toContain("max-sm:flex-wrap");
    expect(line).toContain('max-sm:basis-full max-sm:pl-4" data-next-roll');
    expect(line).toContain('<span aria-hidden="true" className="shrink-0 max-sm:hidden">{"\\u00b7"}</span>');
  });
  test("the whole bar fits one phone row: tighter logo stacks, no mode chevron, All set as its shield", () => {
    const review = read("components/agent/ReviewAccounts.tsx");
    expect(bar.split("-space-x-1 max-sm:-space-x-3").length - 1).toBe(1);
    expect(picker).toContain("-space-x-1 max-sm:-space-x-3");
    expect(bar).toContain('<ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />\n        </button>\n      </Popover.Trigger>\n      <Popover.Portal>\n        <Popover.Content side="bottom" align="start" sideOffset={8} collisionPadding={12} aria-label="Automation mode"');
    expect(review).toContain('{n > 0 && <span className="sm:hidden">{n} to fix</span>}');
    expect(review).toContain("aria-label={`${label}. Review accounts`}");
  });
});
