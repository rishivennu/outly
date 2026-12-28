/**
 * R1437: 44px tap targets at the source (the shared sheet Close, the switch, the admin secret and copy rows, the post
 * sheet's review actions, and a sweep of compact controls that reach 44px on a touch screen through `touch:`), the
 * calendar deep link rendered as the day view from the first paint, and the funnel bar width kept at 0 or more.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cn } from "../lib/utils";
import { isDayKey, rangeOf, visibleDays } from "../lib/calendar/range";
import { dayKey } from "../lib/client/tz";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const has = (s: string, cls: string) => new RegExp(`(?<![\\w:-])${cls.replace(/[[\]().]/g, "\\$&")}(?![\\w-])`).test(s);

describe("the shared sheet Close", () => {
  const s = read("components/shared/Sheet.tsx");
  const close = s.match(/<Dialog\.Close className="([^"]+)" aria-label="Close">/)?.[1] ?? "";
  test("is a 44 x 44 target", () => {
    expect(has(close, "h-11")).toBe(true);
    expect(has(close, "w-11")).toBe(true);
    expect(has(close, "h-10")).toBe(false);
  });
  test("a -2px margin keeps the header row as tall as before (40px in the layout)", () => {
    expect(has(close, "-m-0.5")).toBe(true);
  });
});

describe("the shared switch", () => {
  const css = read("app/globals.css");
  test("the track stays 48 x 28", () => {
    expect(css).toMatch(/\.nf-switch \{[^}]*width: 48px; height: 28px;/);
  });
  test("its hit area reaches 44px tall: 28 + 2 x 8, and a little wider", () => {
    const rule = css.match(/\.nf-switch::before \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain('content: ""');
    expect(rule).toContain("position: absolute");
    expect(rule).toContain("inset: -8px -4px");
  });
  test("rows that hold it are at least 44px apart, so two hit areas never overlap", () => {
    expect(read("components/settings/notifications/parts.tsx")).toContain('className="flex min-h-[56px] items-start justify-between gap-4 py-3"');
    expect(read("components/admin/Switch.tsx")).toContain('"flex min-h-11 items-center justify-between gap-4 py-2"');
  });
  test("both switches are the one control", () => {
    expect(read("components/admin/Switch.tsx")).toContain('import { Switch as BaseSwitch } from "@/components/settings/notifications/parts";');
  });
});

describe("admin secret and copy rows", () => {
  const s = read("components/admin/IntegrationsForm.tsx");
  test("Add / Replace, Remove and Undo stay 36px with a mouse and grow to 44px on touch, inside the 48px row", () => {
    expect(s).toContain('<div className="flex h-12 items-center gap-2 rounded-2xl bg-secondary/40 px-4 text-[13.5px]">');
    expect(s).toContain('className="h-9 touch:h-11 px-2.5 text-[12.5px] font-semibold text-foreground">{saved.set ? "Replace" : "Add"}');
    expect(s).toContain('className="h-9 touch:h-11 px-2.5 text-[12.5px]">Remove');
    expect(s).toContain('className="h-9 touch:h-11 px-2.5 text-[12.5px] text-foreground">Undo');
  });
  test("Copy keeps the icon-sm size; the -4px block margin applies only on touch, where it is 44 x 44", () => {
    expect(s).toContain('<CopyButton variant="ghost" size="icon-sm" aria-label={`Copy ${label}`} text={value} what={label} iconClassName="h-3.5 w-3.5" className="touch:-my-1 shrink-0" />');
    expect(s).toContain('<div className="flex items-center gap-2 rounded-2xl bg-secondary/40 px-3 py-2">');
  });
  test("merged classes (tailwind-merge, as Button does): 36 with a mouse, 44 on touch", () => {
    const sm = "h-9 px-3.5 text-[13px] touch:h-11";
    const add = cn(sm, "h-9 touch:h-11 px-2.5 text-[12.5px] font-semibold text-foreground");
    expect(has(add, "h-9")).toBe(true);
    expect(has(add, "touch:h-11")).toBe(true);
    expect(has(add, "h-11")).toBe(false);
    const copy = cn("h-9 w-9 touch:h-11 touch:w-11", "touch:-my-1 shrink-0");
    for (const c of ["h-9", "w-9", "touch:h-11", "touch:w-11", "touch:-my-1"]) expect(has(copy, c)).toBe(true);
    expect(has(copy, "h-11")).toBe(false);
    expect(has(copy, "w-11")).toBe(false);
    expect(has(copy, "-my-1")).toBe(false);
  });
});

describe("desktop stays 36px", () => {
  const unprefixed = (cls: string) => !has(cls, "h-11") && !has(cls, "w-11") && !has(cls, "min-h-11");
  test("no size=sm or icon-sm control in the post sheet adds an unprefixed 44px size", () => {
    const s = read("components/posts/PostSheet.tsx");
    const tags = [...s.matchAll(/<(?:Button|CopyButton)\b[^>]*size="(?:sm|icon-sm)"[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(4);
    for (const t of tags) expect(unprefixed(t)).toBe(true);
  });
  test("the review and recovery actions use the plain sm size", () => {
    const s = read("components/posts/PostSheet.tsx");
    expect(s).toContain('<Button variant="subtle" size="sm" onClick={send} disabled={busy}>');
    expect(s).toContain('<CopyButton variant="ghost" size="sm" text={link} label="Copy again"');
    expect(s).toContain('<Button key={a.kind} asChild variant="subtle" size="sm">');
    expect(s).toContain('<Button key={a.kind} variant="subtle" size="sm" onClick={() => recover(t, a)} disabled={busy}>');
  });
  test("no sm or icon-sm control in the integrations form adds an unprefixed 44px size", () => {
    const s = read("components/admin/IntegrationsForm.tsx");
    const tags = [...s.matchAll(/<(?:Button|CopyButton)\b[^>]*size="(?:sm|icon-sm)"[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(4);
    for (const t of tags) expect(unprefixed(t)).toBe(true);
  });
});

describe("the touch sweep", () => {
  test("the button sizes keep 44px on a touch screen", () => {
    const b = read("components/ui/button.tsx");
    expect(b).toContain('sm: "h-9 px-3.5 text-[13px] touch:h-11"');
    expect(b).toContain('"icon-sm": "h-9 w-9 touch:h-11 touch:w-11"');
  });
  const pins: [string, string, string[]][] = [
    ["components/shared/AdminSiteBar.tsx", 'aria-label="Hide this notice"', ["h-8", "touch:h-11", "touch:w-11"]],
    ["components/shared/AdminSiteBar.tsx", ">Change in admin<", ["min-h-[32px]", "touch:min-h-11"]],
    ["components/shared/ContrastToggle.tsx", 'role="switch"', ["h-10", "touch:h-11"]],
    ["components/shared/DateTimePicker.tsx", 'aria-label="Quick picks"', ["gchip", "h-9", "touch:h-11"]],
    ["components/shell/NavIntro.tsx", 'aria-label="Maybe later"', ["h-9", "w-9", "touch:h-11", "touch:w-11"]],
    ["components/settings/BrandProfileCard.tsx", "aria-label={`Remove ${v}`}", ["h-10", "w-10", "touch:h-11", "touch:w-11"]],
    ["components/billing/MockCheckout.tsx", "Back to billing", ["h-10", "touch:h-11"]],
    ["components/billing/MockCheckout.tsx", 'role="tab"', ["h-10", "touch:h-11"]],
    ["components/admin/AdminShell.tsx", 'aria-label="View the site"', ["h-9", "w-9", "touch:h-11", "touch:w-11"]],
    ["components/admin/costs/CostsPanel.tsx", ">Choose file<", ["h-9", "touch:h-11"]],
    ["components/shell/WorkspaceSwitcher.tsx", 'id="ws-pick"', ["h-9", "touch:h-11"]],
    ["components/create/PlatformDeck.tsx", "Which ${PLATFORM_META[pl].name} account", ["h-9", "touch:h-11"]],
    ["components/ui/easy/lib/chart-primitives.tsx", 'role="radio"', ["h-8", "sm:h-7", "touch:h-11"]],
  ];
  for (const [file, near, classes] of pins)
    test(`${file.split("/").pop()} ${near}: ${classes.join(" ")}`, () => {
      const s = read(file);
      const at = s.indexOf(near);
      expect(at).toBeGreaterThan(-1);
      const win = s.slice(Math.max(0, at - 900), at + 900);
      for (const c of classes) expect(has(win, c)).toBe(true);
    });
  test("class constants shared by several controls", () => {
    expect(read("components/analytics/Standouts.tsx")).toContain('const pill = "relative h-9 touch:h-11 rounded-full');
    expect(read("components/admin/TicketThread.tsx")).toContain('const sel = "h-9 touch:h-11 rounded-full');
    expect(read("components/admin/seo/SeoTabs.tsx")).toContain('const BTN = "inline-flex h-9 touch:h-11 items-center');
  });
  test("the touch variant is still phone and tablet only, with a finger", () => {
    expect(read("tailwind.config.ts")).toContain('addVariant("touch", "@media (pointer: coarse) and (max-width: 1023.98px)")');
  });
});

describe("calendar deep link", () => {
  const page = read("app/(studio)/calendar/page.tsx");
  const view = read("components/calendar/CalendarView.tsx");
  test("the page reads ?day= and loads that day, not the week", () => {
    expect(page).toContain("const start = isDayKey(asked) ? asked : null;");
    expect(page).toContain('const days = start ? visibleDays("day", start) : visibleDays("week", today);');
    expect(page).toContain("start={start} />");
  });
  test("the view starts on that day from the first render, so nothing swaps after hydration", () => {
    expect(view).toContain("useState(() => start ?? week.saved ?? today);");
    // R1603: the view is a layout + range now; a deep link still starts on the day's calendar.
    expect(view).toContain('useState<LayoutState>(() => (start ? { layout: "calendar", span: "day" } : (parseLayout(viewMem.saved) ?? { layout: "calendar", span: "week" })));');
    expect(view).toContain("const restored = useRef(viewMem.saved !== null || start !== null);");
  });
  test("a day view loads one day; a bad ?day= is ignored", () => {
    expect(visibleDays("day", "2026-12-10")).toEqual(["2026-12-10"]);
    expect(isDayKey("2026-12-10")).toBe(true);
    expect(isDayKey(["2026-12-10"])).toBe(false);
    expect(isDayKey("tomorrow")).toBe(false);
    expect(isDayKey(undefined)).toBe(false);
  });
});

describe("isDayKey", () => {
  const cases: [unknown, boolean][] = [
    ["2026-12-10", true],
    ["2024-02-29", true],
    ["2026-02-30", false],
    ["2026-13-01", false],
    ["", false],
    ["2026-12-10".repeat(1000), false],
    [["2026-12-10"], false],
    [20261210, false],
    ["2026-1-5", false],
    ["2026-12-10junk", false],
    ["2026-12-10T00:00:00Z", false],
    [null, false],
  ];
  for (const [v, ok] of cases)
    test(`${JSON.stringify(v).slice(0, 30)} -> ${ok}`, () => expect(isDayKey(v)).toBe(ok));
});

describe("the day window of a ?day= link", () => {
  const zones: [string, string][] = [["Asia/Calcutta", "2026-12-09T18:30:00.000Z"], ["America/New_York", "2026-12-10T05:00:00.000Z"]];
  for (const [tz, fromIso] of zones)
    test(`${tz}: the window is that local day`, () => {
      const { from, to } = rangeOf(visibleDays("day", "2026-12-10"), tz);
      expect(from.toISOString()).toBe(fromIso);
      expect(+to - +from).toBe(864e5);
      expect(dayKey(from, tz)).toBe("2026-12-10");
      const inside = (d: Date) => +d >= +from && +d < +to;
      const at2359 = new Date(+to - 60_000);
      expect(dayKey(at2359, tz)).toBe("2026-12-10");
      expect(inside(at2359)).toBe(true);
      expect(dayKey(to, tz)).toBe("2026-12-11");
      expect(inside(to)).toBe(false);
      expect(inside(new Date(+from - 60_000))).toBe(false);
    });
});

describe("funnel bar width", () => {
  const s = read("components/ui/easy/FunnelChart.tsx");
  test("the drawn width goes through a clamp at 0", () => {
    expect(s).toContain("const drawn = useTransform(w, (v) => Math.max(0, v));");
    expect(s).toContain("width={drawn}");
  });
  test("no bar animates its width attribute straight from a spring any more", () => {
    expect(s).not.toMatch(/animate=\{\{[^}]*width:/);
    expect(s).not.toContain("<motion.rect\n                  y={y + F.text}");
  });
});

describe("R1436 merge: the controls that came with wave 2, R1434 and R1438 follow the same rules", () => {
  const pins: [string, string, string[]][] = [
    ["components/create/TargetOptions.tsx", 'type="radio"', ["min-h-11"]],
    ["components/create/FormatComposer.tsx", 'focusOptionProblem("threads")}', ["touch:min-h-11"]],
    ["components/create/FormatComposer.tsx", 'id="text-reply"', ["p-3", "text-base"]],
    ["components/settings/CredentialConnect.tsx", "aria-label={`${shown ?", ["h-11", "w-11"]],
  ];
  for (const [file, near, classes] of pins)
    test(`${file.split("/").pop()} ${near}: ${classes.join(" ")}`, () => {
      const s = read(file);
      const at = s.indexOf(near);
      expect(at).toBeGreaterThan(-1);
      const win = s.slice(Math.max(0, at - 900), at + 900);
      for (const c of classes) expect(has(win, c)).toBe(true);
    });
  test("their switches are the shared one, and compact buttons use the sizes that grow on touch", () => {
    expect(read("components/create/TargetOptions.tsx")).toContain('from "@/components/settings/notifications/parts"');
    expect(read("components/admin/CredentialPlatformSwitches.tsx")).toContain('import { SwitchRow } from "./Switch";');
    const cc = read("components/settings/CredentialConnect.tsx");
    expect(cc).toContain('<Button type="button" variant="primary" size="sm" className="mt-2 w-full"');
    expect(read("components/ui/button.tsx")).toContain('sm: "h-9 px-3.5 text-[13px] touch:h-11"');
  });
});
