/**
 * R1406: one layout system for the studio on phones, tablets and the desk (app/(studio)/studio-mobile.css). Metric
 * tiles take their columns from the row's own width, page titles share one scale, the studio presses with one
 * listener (NavFrame) for both navigation styles, and the first paint of /intelligence and /clipper already holds
 * the space their client data fills.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/(studio)/studio-mobile.css");
const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (p.endsWith(".tsx")) out.push(p.replace(/\\/g, "/"));
  }
  return out;
}

describe("R1406 studio-mobile.css", () => {
  test("is imported once, by the studio layout", () => {
    expect(read("app/(studio)/layout.tsx")).toContain('import "@/app/(studio)/studio-mobile.css";');
    expect(read("app/admin/(panel)/layout.tsx")).not.toContain("studio-mobile.css");
  });
  test("every rule is scoped under .studio-root, which NavFrame sets", () => {
    const heads = noComments.match(/[^{}]+\{/g)!.map((h) => h.slice(0, -1).trim()).filter((h) => !h.startsWith("@"));
    expect(heads.length).toBeGreaterThan(10);
    for (const h of heads) for (const sel of h.split(",")) expect(sel.trim().startsWith(".studio-root"), sel).toBe(true);
    expect(read("components/shell/NavStyleProvider.tsx")).toContain('className="studio-root flex min-h-dvh"');
  });
  test("tile rows never strand a tile: 3 go 2 + a full row on a phone, 5 go 2 + 2 + a full row", () => {
    const phone = noComments.slice(noComments.indexOf("@container st-tiles (min-width: 300px) and (max-width: 527.98px)"));
    const block = phone.slice(0, phone.indexOf("}\n@container"));
    expect(block).toContain('.st-tiles-in[data-n="3"] > *:nth-child(n + 3) { flex-basis: 100%; }');
    expect(block).toContain('.st-tiles-in[data-n="5"] > *:nth-child(n + 5) { flex-basis: 100%; }');
    expect(noComments).toContain("@container st-tiles (max-width: 299.98px)");
  });
  test("one title scale: 28 / 30 / 34", () => {
    expect(noComments).toContain(".studio-root .st-title { font-size: 28px; }");
    expect(noComments).toContain("@media (min-width: 768px) { .studio-root .st-title { font-size: 30px; } }");
    expect(noComments).toContain("@media (min-width: 1024px) { .studio-root .st-title { font-size: 34px; } }");
  });
});

describe("R1406 tiles and titles in the studio", () => {
  test("metric rows use st-tiles with a tile count", () => {
    expect(read("components/billing/BillingView.tsx")).toContain('<dl className="st-tiles-in" data-n="3">');
    expect(read("components/billing/QuotaCard.tsx").match(/<dl className="st-tiles-in" data-n="3">/g)?.length).toBe(2);
    // R1488: the analytics popup is portalled out of .studio-root, so its tiles are their own grid (.pm-metrics).
    expect(read("components/content/ReelAnalytics.tsx")).toContain('<dl className="pm-metrics mt-4" data-n={tiles.length}>');
    expect(read("components/settings/ReferralCard.tsx")).toContain('<dl className="st-tiles-in" data-n={tiles.length}>');
  });
  test("page titles take the shared scale instead of their own sizes", () => {
    for (const p of [
      "components/billing/BillingView.tsx",
      "components/settings/SettingsShell.tsx",
      "components/intelligence/IntelligenceView.tsx",
      "components/dashboard/PulseHome.tsx",
      "components/inbox/InboxView.tsx",
      "app/(studio)/clipper/page.tsx",
    ]) expect(read(p), p).toMatch(/<h1[^>]*className="[^"]*\bst-title\b/);
  });
  // R1558: the Calendar's title lives in its sticky toolbar, where the 28-34px page scale would eat the grid.
  test("the Calendar's title is the compact toolbar one", () => {
    expect(read("components/calendar/CalendarView.tsx")).toContain('<h1 className="text-lg font-semibold tracking-tight">Calendar</h1>');
  });
  test("Clipper sits in the shared page frame like every other studio page", () => {
    expect(read("app/(studio)/clipper/page.tsx")).toContain('<div className="page-frame space-y-5 pb-16 pt-8 lg:pt-14">');
  });
  test("the public help centre keeps its own title size (st-title only exists inside the studio)", () => {
    const help = read("components/support/HelpCenter.tsx");
    expect(help).toContain('<h1 className="display st-title max-w-3xl">{t.title}</h1>');
    expect(help).toContain('<h1 className="display mt-2 text-[clamp(2.4rem,6vw,4.2rem)]">{t.title}</h1>');
  });
  test("long handles in the bulk planner truncate inside their chip, with the full handle in the title", () => {
    const bulk = read("components/create/BulkPlanner.tsx");
    expect(bulk).toContain("title={fmtHandle(a.username)}");
    expect(bulk).toContain('<span className="min-w-0 truncate">{fmtHandle(a.username)}</span>');
  });
  test("the billing Renewal tile says On hold while the plan is held", () => {
    expect(read("components/billing/BillingView.tsx")).toContain('s.key === "suspended" || current!.pausedUntil ? "On hold"');
  });
});

describe("R1406 touch targets reach 44px on touch screens only", () => {
  test("compact controls add touch: sizes and keep their desktop pixels", () => {
    expect(read("components/content/MediaLibrary.tsx")).toContain('"min-h-[36px] touch:min-h-11 rounded-full px-4');
    expect(read("components/billing/BillingParts.tsx").match(/sm:h-9 touch:h-11"/g)?.length).toBe(3);
    expect(read("components/inbox/InboxList.tsx")).toContain("min-h-[36px] touch:min-h-11 touch:min-w-11");
    expect(read("components/analytics/LiveCard.tsx")).toContain('className="lv-link rounded-xl touch:block touch:min-h-11"');
    expect(read("components/analytics/PlatformDashboardView.tsx")).toContain('<summary className="min-h-[28px] cursor-pointer touch:min-h-11');
    expect(read("components/intelligence/SharingRow.tsx")).toContain("touch:min-h-11 touch:content-center");
    expect(read("components/create/UploadCard.tsx").split("sm:min-h-0 touch:min-h-11").length).toBe(3);
    expect(read("components/settings/AccountsView.tsx")).toContain("rounded-[32px] p-6 md:max-lg:p-5");
    expect(noComments).toContain(".studio-root .pcard-avatar-btn::before { inset: min(-4px, calc(50% - 22px)); }");
  });
});

describe("R1406 one press system", () => {
  test("NavFrame mounts usePressFx once; the rail and the dock do not", () => {
    expect(read("components/shell/NavStyleProvider.tsx").match(/usePressFx\(\);/g)?.length).toBe(1);
    expect(read("components/shell/PulseRail.tsx")).not.toContain("usePressFx");
    expect(read("components/shell/StudioDock.tsx")).not.toContain("usePressFx");
  });
  test("studio components no longer add a Tailwind active:scale on top of it", () => {
    const dirs = ["calendar", "inbox", "shell", "home", "dashboard", "create", "billing", "intelligence", "clipper", "content", "settings"];
    const hits = dirs.flatMap((d) => files(join("components", d))).filter((p) => /\bactive:scale-/.test(read(p)));
    expect(hits).toEqual([]);
  });
});

describe("R1406 first paint holds the space", () => {
  test("Content Intelligence gets its client list from the server, so the switcher does not push the page", () => {
    expect(read("app/(studio)/intelligence/page.tsx")).toContain("initialProfiles={profiles}");
    const sw = read("components/intelligence/ClientSwitcher.tsx");
    expect(sw).toContain("initial");
    expect(read("app/(studio)/intelligence/loading.tsx")).toContain("page-frame pb-20 pt-8 lg:pt-12");
  });
  test("Clipper reserves the opened video's place until its clips load", () => {
    expect(read("components/clipper/ClipperStudio.tsx")).toContain('data-clipper-loading=""');
  });
});
