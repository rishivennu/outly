/**
 * R1487: the sending pill became the Everywhere status bar. Five destination states read from the real target rows
 * (Live, Publishing, Pending, Disconnected, Failed), "2/2 Live" counted from them, a second line under "Everywhere",
 * details on the count, the posting-screen link and every polling rule unchanged, no outer glow. Plus the admin
 * entrance failsafe: a card hidden by the entrance shows within a second whatever the browser does with frames.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEST_LABEL, barView, destNote, destState, sendSummary } from "../lib/client/sending";
import { ENTER_FAILSAFE_MS, stagger } from "../components/dashboard/motion";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const t = (platform: string, status: string, errorCode: string | null = null) => ({ platform, status, errorCode });

describe("destination states", () => {
  test("each platform status lands on one of the five words", () => {
    expect(destState(t("instagram", "published"))).toBe("live");
    expect(destState(t("instagram", "uploading"))).toBe("publishing");
    expect(destState(t("instagram", "processing"))).toBe("publishing");
    expect(destState(t("instagram", "queued"))).toBe("pending");
    expect(destState(t("instagram", "pending"))).toBe("pending");
    expect(destState(t("instagram", "pending"), "scheduled")).toBe("pending");
    expect(destState(t("instagram", "failed", "AUTH_EXPIRED"))).toBe("disconnected");
    expect(destState(t("instagram", "failed", "NOT_CONNECTED"))).toBe("disconnected");
    expect(destState(t("instagram", "failed", "NETWORK"))).toBe("failed");
    expect(destState(t("instagram", "failed", "MEDIA_REJECTED"))).toBe("failed");
    expect(destState(t("instagram", "failed", "CANCELED"))).toBe("failed");
    expect(Object.values(DEST_LABEL)).toEqual(["Live", "Publishing", "Pending", "Disconnected", "Failed"]);
  });

  test("the row's second words come from the posting screen's own wording", () => {
    expect(destNote(t("x", "published"))).toBeNull();
    expect(destNote(t("x", "uploading"))).toBe("Step 2 of 4, Uploading");
    expect(destNote(t("x", "queued"))).toBe("Step 1 of 4, Queued");
    expect(destNote(t("x", "pending"), "scheduled")).toBe("Waiting for its time");
    expect(destNote(t("x", "failed", "AUTH_EXPIRED"))).toBe("Reconnect to send");
    expect(destNote(t("x", "failed", "CANCELED"))).toBe("Stopped by you");
    expect(destNote(t("x", "failed", "FORBIDDEN"))).toBe("Needs your attention");
    expect(destNote(t("x", "failed", "NETWORK"))).toBeNull();
  });
});

describe("the bar's count and second line", () => {
  test("counted from the rows, never a fixed number", () => {
    const a = barView([t("instagram", "published"), t("youtube", "uploading")], "publishing");
    expect(a).toMatchObject({ live: 1, total: 2, count: "1/2", tone: "work", dot: "live", active: true, sub: "Publishing destinations" });
    const b = barView([t("instagram", "published"), t("youtube", "published")], "published");
    expect(b).toMatchObject({ count: "2/2", tone: "live", dot: "live", active: false, sub: "All destinations live" });
    const c = barView([t("instagram", "published"), t("youtube", "published"), t("x", "published")], "published");
    expect(c.count).toBe("3/3");
  });

  test("trouble is named by kind, while sending and after", () => {
    // Still sending with one down: the dot stays lime (it is active); the words carry the trouble.
    expect(barView([t("instagram", "uploading"), t("x", "failed", "NETWORK")])).toMatchObject({ sub: "Publishing, 1 failed", tone: "bad", dot: "live" });
    expect(barView([t("instagram", "published"), t("x", "failed", "AUTH_EXPIRED")])).toMatchObject({ count: "1/2", tone: "bad", dot: "bad", sub: "1 disconnected" });
    expect(barView([t("instagram", "failed", "CANCELED"), t("x", "failed", "CANCELED")]).sub).toBe("2 stopped");
    expect(barView([t("instagram", "failed", "NETWORK"), t("x", "failed", "NOT_CONNECTED"), t("threads", "failed", "CANCELED")]).sub).toBe("1 failed, 1 disconnected, 1 stopped");
  });

  test("tone and sentence stay sendSummary's", () => {
    const rows = [t("instagram", "published"), t("youtube", "failed", "NETWORK")];
    expect(barView(rows).tone).toBe(sendSummary(rows).tone);
    expect(barView(rows).text).toBe(sendSummary(rows).text);
  });
});

describe("the component", () => {
  const s = read("components/shell/SendingPill.tsx");
  test("the same component, the same data and polling, the same way to the posting screen", () => {
    expect(s).toContain("export function SendingPill()");
    expect(s).toContain("const posts = await fetchSending();");
    expect(s).toContain("(polling || pollable()) && void check()");
    expect(s).toContain("const IDLE_MS = 90_000;");
    expect(s).toContain("p.id !== here &&");
    expect(s).toContain("const href = `/create?post=${p.id}`;");
    expect(s).toMatch(/<Link\s+href=\{href\}\s+className="sp-seg sp-go"/);
    expect(s).toContain("Open the posting screen.");
    expect(s).toContain('aria-live="polite"');
  });

  test("Everywhere, the second line, the marks with their state dots and the live count", () => {
    expect(s).toContain('<span className="sp-name">Everywhere</span>');
    expect(s).toContain("{v.sub}");
    expect(s).toContain("<PlatformOrb platform={t.platform} size={20} ring surface=\"dark\" />");
    expect(s).toContain("`sp-st-${destState(t, p.status)}`");
    expect(s).toContain("<span className=\"tabular-nums\">{v.count}</span> Live");
    expect(s).not.toContain("AppIcon");
  });

  test("details on the count: each destination's state, account, link or reconnect, a check while it loads", () => {
    expect(s).toContain('import * as Popover from "@radix-ui/react-popover";');
    expect(s).toContain("<Popover.Trigger asChild>");
    expect(s).toContain("void check().finally(() => setChecking(false));");
    expect(s).toContain("Checking each destination");
    expect(s).toContain("{DEST_LABEL[st]}");
    expect(s).toContain("fmtHandle(t.account.username) || t.account.name");
    expect(s).toContain('target="_blank" rel="noopener noreferrer"');
    expect(s).toContain("/api/accounts/${pl}/connect?returnTo=${encodeURIComponent(href)}");
    expect(s).toContain("Open posting screen");
    expect(s).toContain("Also sending");
  });
});

describe("in the top bar on phones", () => {
  test("both top bars carry the slot in the title's place, and the bar portals into the visible one", () => {
    const nav = read("components/shell/Nav.tsx");
    const app = read("components/shell/AppChrome.tsx");
    expect(nav.indexOf('<div className="mtop-slot" data-status-slot="" />')).toBeGreaterThan(nav.indexOf('className="mtop-title'));
    expect(nav.indexOf('<div className="mtop-slot" data-status-slot="" />')).toBeLessThan(nav.indexOf("<NoticesBell"));
    expect(app).toContain('<div className="app-bar-slot" data-status-slot="" />');
    expect(app.indexOf('<div className="app-sheet-slot" data-status-slot="" />')).toBeGreaterThan(app.indexOf('<p className="app-sheet-title">New post</p>'));
    // Desktop: the page column's header row, after both phone bars (so a visible phone slot wins) and before the page.
    const lay = read("app/(studio)/layout.tsx");
    expect(lay.indexOf('<div className="dtop-slot" data-status-slot="" />')).toBeGreaterThan(lay.indexOf("<AppNavBar />"));
    expect(lay.indexOf('<div className="dtop-slot" data-status-slot="" />')).toBeLessThan(lay.indexOf('<main id="main"'));
    const s = read("components/shell/SendingPill.tsx");
    expect(s).toContain('document.querySelectorAll<HTMLElement>("[data-status-slot]")].find((el) => el.getClientRects().length > 0)');
    expect(s).toContain("if (slot) return createPortal(bar, slot);");
    expect(s).toContain("if (gone) pick();");
    expect(s).toContain('slot?.closest<HTMLElement>("[data-mtop]")');
    expect(s).toContain("<Popover.Root open={open && !stale} onOpenChange={toggle}>");
    expect(s).toContain("rows.filter((p) => p.targets.length > 0 && p.id !== here");
    expect(s).toContain('<div className="sp-wrap pointer-events-none fixed inset-x-0 z-40 flex justify-center">{bar}</div>');
  });
});

describe("the styles", () => {
  const css = read("app/globals.css");
  const block = css.slice(css.indexOf("/* Sending pill (10-16g), R1487"), css.indexOf(".la-off .la-fill"));
  test("compact ink bar, hairline, lime dot, no outer glow", () => {
    expect(block).toContain(".sp-bar{--sp-tone:#b5ff00");
    expect(block).toContain("height:44px;border-radius:14px");
    expect(block).toContain("inset 0 0 0 1px rgb(255 255 255/.08)");
    expect(block).not.toMatch(/0 0 \d+px(?: -?\d+px)? (?:hsl|rgb)\(var\(--sp|0 0 10px hsl/);
    expect(block).not.toContain("radial-gradient");
    expect(css).not.toContain(".sp-pill");
  });
  test("phones: the title slot, compact contents, no overflow", () => {
    expect(block).toContain(".mtop-row:has(.sp-bar),html[data-app] .app-bar:has(.sp-bar){grid-template-columns:auto minmax(0,1fr) auto}");
    expect(block).toContain(".mtop-row:has(.sp-bar) .mtop-title,.app-bar:has(.sp-bar) .app-bar-title{display:none}");
    expect(block).toContain("@media (max-width:359.98px){.sp-orbs > .sp-orb:nth-child(n+2),.sp-om-wide,.sp-chev{display:none}.sp-om-narrow{display:inline}}");
    expect(block).toMatch(/@media \(max-width:639\.98px\)\{\n  \.sp-ic,\.sp-text\{display:none\}/);
    expect(block).toContain(".sp-bar{--sp-tone:#b5ff00;--sp-ink:#151618;display:flex;align-items:stretch;max-width:100%");
    expect(block).toContain("text-overflow:ellipsis");
    expect(block).toContain(".dtop-slot{display:none}");
    expect(block).toContain(".dtop-slot{position:sticky;top:var(--va-h,0px);z-index:40;display:flex;justify-content:center;pointer-events:none}");
    expect(block).toContain(".dtop-slot:has(.sp-bar){padding:max(10px,var(--sa-t)) 12px 0}");
    expect(block).toContain(".sp-b-disconnected .sp-badge-text{position:absolute");
    expect(block).toContain("html:has(.dtop-slot .sp-bar){--dtop-h:calc(max(10px,var(--sa-t)) + 44px)}");
    expect(read("components/inbox/InboxView.tsx")).toContain("lg:h-[calc(100dvh-var(--dtop-h,0px))]");
    expect(read("components/create/JourneyRail.tsx")).toContain("sticky top-[var(--dtop-h,0px)] hidden h-[calc(100dvh-var(--dtop-h,0px))]");
    expect(read("components/create/CreateWorkspace.tsx")).toContain("xl:sticky xl:top-[var(--dtop-h,0px)] xl:flex xl:h-[calc(100dvh-var(--dtop-h,0px))]");
    for (const f of ["components/settings/SettingsShell.tsx", "components/bio/BioEditor.tsx", "components/partnerships/PartnershipDetail.tsx"]) expect(read(f)).toContain("lg:sticky lg:top-[calc(1.5rem+var(--dtop-h,0px))]");
    expect(block).toContain(".dtop-slot{position:sticky;top:var(--va-h,0px);");
    expect(block).toMatch(/prefers-reduced-motion:no-preference\)\{\.dtop-slot \.sp-bar\{animation:sp-row-in/);
    expect(block).toContain("html[data-app] .app-bar:has(.sp-bar) .app-back{min-width:44px}");
    expect(block).toContain("html[data-app] .app-sheet-row:has(.sp-bar) .app-sheet-title{visibility:hidden}");
  });
  test("reduced motion and focus", () => {
    expect(block).toContain('@media (prefers-reduced-motion:reduce){.sp-dot-pulse,.sp-pop[data-state="open"]{animation:none}');
    expect(block).toContain(".sp-seg:focus-visible{box-shadow:inset 0 0 0 2px #b5ff00}");
  });
});

describe("the admin entrance failsafe", () => {
  const m = read("components/dashboard/motion.ts");
  test("a second at most, after a stagger that settles well before it", () => {
    expect(ENTER_FAILSAFE_MS).toBe(1000);
    // The last of the staggered cards (index 8 and on) is fully in by 0.63 s.
    expect(stagger(0.63, 8)).toBe(1);
    expect(stagger(ENTER_FAILSAFE_MS / 1000, 20)).toBe(1);
  });
  test("every play arms it, and an unmount mid-play shows the cards instead of leaving them hidden", () => {
    expect(m).toContain("failsafe.current = window.setTimeout(settle, ENTER_FAILSAFE_MS);");
    expect(m).toContain("else settle();");
    expect(m).toMatch(/return \(\) => \{\n      io\.disconnect\(\);\n      settle\(\);\n    \};/);
    expect(m).toContain('if (typeof IntersectionObserver === "undefined") return;');
  });
});
