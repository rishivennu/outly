/**
 * R1610: on a phone the account pickers squeezed the accounts. Analytics wrapped every handle inside one rounded
 * pill, so five accounts became a squashed oval; the Calendar's QuickBar cut its last pills at the screen edge; and
 * each Upcoming row lost half its width to a batch column, a menu and an up/down column. Now every account is its
 * own pill on rows that wrap, and a row card keeps its tools in a line inside it, under the words.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { filterPills } from "../lib/calendar/filters";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const extras = src("components/analytics/ProfileExtras.tsx");
const accounts = extras.slice(extras.indexOf("export function ProfileAccounts"), extras.indexOf("// 1172: format labels"));
const bar = src("components/calendar/QuickBar.tsx");
const card = src("components/calendar/PostCard.tsx");
const row = card.slice(card.indexOf('if (variant === "row")'), card.indexOf("const text = p.format"));
const stack = src("components/calendar/StackView.tsx");
const toolbar = src("components/calendar/CalendarToolbar.tsx");

describe("R1610 account pickers on a phone", () => {
  test("Analytics: each account is its own pill, never one pill around them all (R1611: on one FitRow line)", () => {
    expect(accounts).toContain('role="radiogroup"');
    expect(accounts).toContain("className={cn(FIT_ROW, \"max-w-full\")}>");
    expect(accounts).not.toContain("rounded-full bg-secondary/60 p-1 hairline");
    expect(accounts).toContain("min-h-11 max-w-[16rem] shrink-0 items-center gap-2 rounded-full");
    expect(accounts).toContain('<span className={cn("min-w-0 truncate", FIT_LABEL)}>{fmtHandle(a.username)}</span>');
    expect(accounts).toContain('layoutId="acct-pick" className="absolute inset-0 rounded-full bg-[hsl(var(--pick))]"');
  });

  test("QuickBar: no pill is cut at the edge with no hint (R1611: one FitRow line that swipes and fades)", () => {
    expect(bar).toContain("const ROW = FIT_ROW;");
    expect(bar).toContain('cn(PILL, "max-w-[16rem] pl-1.5 pr-4", FIT_ICON');
  });

  test("the account filter chip names the profile, not the platform again, and fits a phone", () => {
    expect(toolbar).toContain("return a ? (a.name ?? accountLabel(a)) : undefined;");
    expect(toolbar).toContain("title={p.label}");
    expect(toolbar).toContain("max-w-full items-center sm:max-w-[16rem]");
    expect(filterPills({ account: "a1" } as never, { account: () => "@curiiousmindstelugu" }).map((p) => p.label)).toEqual(["Account: @curiiousmindstelugu"]);
  });

  test("row card: on a phone the tools sit in one line inside the card, under the words", () => {
    expect(row).toContain('tools && "max-sm:flex-col max-sm:gap-0 max-sm:rounded-2xl max-sm:bg-card/60 max-sm:hairline"');
    expect(row).toContain('tools ? "sm:bg-card/60 sm:hairline" : "bg-card/60 hairline"');
    expect(row).toContain('<div className="flex shrink-0 items-center gap-2 max-sm:px-2.5 max-sm:pb-2.5">');
    expect(row).toContain('<div className="flex gap-1 sm:order-last sm:flex-col sm:justify-center">');
    expect(row).toContain('<div className="flex items-center gap-2 max-sm:ml-auto">');
    expect(row).toContain("max-sm:line-clamp-2 sm:truncate");
    for (const s of ["aria-label={`Move ${titleOf(p)} up`}", "aria-label={`Move ${titleOf(p)} down`}", "disabled={stepFirst}", "disabled={stepLast}", "Show only this batch"]) expect([s, row.includes(s)]).toEqual([s, true]);
  });

  test("StackView hands its steps to the row card as plain values and keeps no column of its own", () => {
    expect(stack).toContain("{...(steps ? { stepDay: g.key, stepFirst: i === 0, stepLast: i === order.length - 1, onStep } : {})}");
    expect(stack).not.toContain("ArrowUp");
    expect(stack).not.toContain("const STEP");
    expect(card).toContain("stepDay?: string;");
  });
});
