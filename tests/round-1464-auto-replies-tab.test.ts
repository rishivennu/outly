/**
 * R1464: Auto-replies get a studio section of their own (they were a button on the Agent page) with a dashboard on
 * top, and the sidebar needs far less scrolling: its footer is two rows (a row of icons, then the profile) instead of
 * five, and Billing, My Partnerships and Help centre moved to the account menu, where they already were.
 * Pure day counting, the store against a throwaway database, and the wiring in the source.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import * as core from "../lib/auto-replies/core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const hit = (at: string, o: Partial<core.HitDay> = {}): core.HitDay => ({ createdAt: new Date(at), status: "sent", dmStatus: "sent", replyStatus: "sent", clicks: 0, ...o });

/* ------------------------------------------------------------------ day counting */

describe("R1464 day counts in the creator's zone", () => {
  test("a moment falls on the creator's calendar day, not the server's", () => {
    const at = new Date("2026-12-11T19:00:00Z"); // 00:30 on the 12th in India
    expect(core.dayKey(at, "Asia/Kolkata")).toBe("2026-12-12");
    expect(core.dayKey(at, "UTC")).toBe("2026-12-11");
    expect(core.dayKey(at, "America/Los_Angeles")).toBe("2026-12-11");
  });

  test("a zone Intl refuses, or none, counts in UTC", () => {
    expect(core.safeZone("Mars/Olympus")).toBe("UTC");
    expect(core.safeZone("")).toBe("UTC");
    expect(core.safeZone(null)).toBe("UTC");
    expect(core.safeZone("Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(core.dayKey(new Date("2026-12-11T19:00:00Z"), "Mars/Olympus")).toBe("2026-12-11");
  });

  test("the last n days end today, oldest first, and a clock change neither skips nor repeats a day", () => {
    // New York leaves summer time on 1 November 2026.
    expect(core.lastDays(new Date("2026-11-03T12:00:00Z"), "America/New_York", 5)).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"]);
    expect(core.lastDays(new Date("2026-03-02T12:00:00Z"), "UTC", 3)).toEqual(["2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(core.lastDays(new Date(), "UTC", 0)).toEqual([]);
    const sixty = core.lastDays(new Date("2026-12-12T06:00:00Z"), "Asia/Kolkata", core.SUMMARY_DAYS);
    expect(sixty).toHaveLength(60);
    expect(new Set(sixty).size).toBe(60);
    expect(sixty.at(-1)).toBe("2026-12-12");
  });

  test("each answered comment counts on its day: messages, public replies, taps, tapped messages, not sent", () => {
    const now = new Date("2026-12-12T06:00:00Z");
    const days = core.countDays(
      [
        hit("2026-12-12T01:00:00Z", { clicks: 3 }),
        hit("2026-12-11T19:00:00Z", { dmStatus: "failed", replyStatus: "sent", status: "failed" }), // the 12th in India
        hit("2026-12-10T10:00:00Z", { dmStatus: "sent", replyStatus: "", clicks: 0 }),
        hit("2026-09-01T10:00:00Z"), // older than the window: left out
        hit("2026-12-13T10:00:00Z"), // tomorrow (a clock ahead): left out
      ],
      now,
      "Asia/Kolkata",
      5,
    );
    expect(days.map((d) => d.day)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
    const today = days.at(-1)!;
    expect(today).toEqual({ day: "2026-12-12", matched: 2, dms: 1, replies: 2, clicks: 3, tapped: 1, failed: 1 });
    expect(days[2]).toEqual({ day: "2026-12-10", matched: 1, dms: 1, replies: 0, clicks: 0, tapped: 0, failed: 0 });
    expect(days.reduce((s, d) => s + d.matched, 0)).toBe(3);
  });

  test("summarize counts the rules and the ones that are on, and keeps the zone it counted in", () => {
    const s = core.summarize([{ active: true }, { active: false }], [], new Date("2026-12-12T06:00:00Z"), "Nowhere/Land");
    expect(s.rules).toBe(2);
    expect(s.active).toBe(1);
    expect(s).not.toHaveProperty("totals"); // R1466: dropped, nothing read them
    expect(s.days).toHaveLength(core.SUMMARY_DAYS);
    expect(s.tz).toBe("UTC");
  });

  test("a range adds up its days and compares with the span just before it", () => {
    const days = core.lastDays(new Date("2026-12-12T06:00:00Z"), "UTC", 60).map((day, i) => ({ day, matched: i < 30 ? 1 : 2, dms: 1, replies: 0, clicks: i === 59 ? 5 : 0, tapped: i === 59 ? 1 : 0, failed: 0 }));
    const w = core.rangeTotals(days, 7);
    expect(w.now.matched).toBe(14);
    expect(w.before?.matched).toBe(14);
    expect(w.now.clicks).toBe(5);
    expect(w.now.tapped).toBe(1);
    const m = core.rangeTotals(days, 30);
    expect(m.now.matched).toBe(60);
    expect(m.before?.matched).toBe(30);
    // Too little history for the span before: no comparison rather than a wrong one.
    expect(core.rangeTotals(days.slice(-40), 30).before).toBeNull();
    expect(core.SUMMARY_RANGES).toEqual([7, 30]);
    expect(core.SUMMARY_DAYS).toBeGreaterThanOrEqual(Math.max(...core.SUMMARY_RANGES) * 2);
    expect(w.partial).toBe(false);
  });

  test("over the read cap, the oldest days are marked: no comparison across them, and a range reaching them says so (review)", () => {
    const now = new Date("2026-12-12T06:00:00Z");
    // Newest first, as the store reads them; the oldest one read is on 2026-11-20 (India), so the 21st on are whole.
    const hits = [hit("2026-12-12T01:00:00Z"), hit("2026-12-01T10:00:00Z"), hit("2026-11-20T10:00:00Z")];
    const capped = core.summarize([], hits, now, "Asia/Kolkata", true);
    expect(capped.from).toBe("2026-11-21");
    expect(core.summarize([], hits, now, "Asia/Kolkata").from).toBeNull();
    const week = core.rangeTotals(capped.days, 7, capped.from);
    expect(week.partial).toBe(false);
    expect(week.before).not.toBeNull(); // Nov 29 to Dec 5 are all whole
    const month = core.rangeTotals(capped.days, 30, capped.from);
    expect(month.partial).toBe(true); // Nov 13 on: reaches past the 21st
    expect(month.before).toBeNull();
    expect(month.now.matched).toBe(3);
    expect(core.SUMMARY_CAP).toBe(20_000);
  });

  test("dayKey is always YYYY-MM-DD and reuses one formatter per zone", () => {
    for (const tz of ["UTC", "Asia/Kolkata", "America/Los_Angeles", "Pacific/Kiritimati", "Bad/Zone"]) expect(core.dayKey(new Date("2026-03-08T10:30:00Z"), tz)).toMatch(/^\d{4}-\d\d-\d\d$/);
    const t0 = performance.now();
    for (let i = 0; i < 20_000; i++) core.dayKey(new Date(1_765_000_000_000 + i * 60_000), "Asia/Kolkata");
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("R1464 dashboard words", () => {
  test("change against the span before, in words; nothing without one", async () => {
    const { changeWords, tapRate } = await import("../components/auto-replies/Overview");
    expect(changeWords(12, 9, 7)).toBe("+3 on the 7 days before");
    expect(changeWords(4, 9, 30)).toBe("\u22125 on the 30 days before");
    expect(changeWords(5, 5, 7)).toBe("Same as the 7 days before");
    expect(changeWords(5, null, 30)).toBe("");
    expect(changeWords(0, 0, 7)).toBe(""); // nothing either time: no "Same as" noise (review)
    expect(tapRate(2, 5)).toBe("40% of messages tapped");
    expect(tapRate(9, 5)).toBe("100% of messages tapped");
    expect(tapRate(0, 0)).toBe("");
  });

  test("no dashes in the copy, labels from the date alone (same text on the server and in the browser)", () => {
    const ov = src("components/auto-replies/Overview.tsx");
    expect(ov).not.toMatch(/[\u2013\u2014]/);
    expect(ov).toContain('toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })');
    expect(ov).toContain('role="radiogroup" aria-label="Range"');
    expect(ov).toContain('aria-live="polite"');
    expect(ov).toContain("aria-label={chartLabel}");
    expect(ov).toContain("motion-reduce:transition-none");
  });
});

/* ------------------------------------------------------------------ the store, against a throwaway database */

let db: typeof import("../lib/db").db;
let store: typeof import("../lib/auto-replies/store");
let settings: typeof import("../lib/settings");
let keys: typeof import("../lib/social/keys");

async function setSwitch(on: boolean) {
  await settings.saveConfig("platforms", { instagram: { clientId: "ig-id-1464", clientSecret: "ig-secret-1464", autoReplies: on } });
  keys.__setKeys(undefined);
}

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  store = await import("../lib/auto-replies/store");
  settings = await import("../lib/settings");
  keys = await import("../lib/social/keys");
  await setSwitch(true);
}, 60_000);
afterAll(async () => {
  await setSwitch(false);
  await db.$disconnect();
});

describe("R1464 autoRepliesHome carries the dashboard", () => {
  test("the rules, the last 60 days by day, a scope sees only its accounts", async () => {
    const { encrypt } = await import("../lib/crypto");
    const stamp = `${Date.now()}`;
    const email = `r1464-${stamp}@test.dev`;
    const user = await db.user.create({ data: { name: "Dash D", email, passwordHash: "x", emailVerifiedAt: new Date(), emailVerifiedFor: email, timezone: "Asia/Kolkata" } });
    const p = await db.plan.create({ data: { slug: `r1464-${stamp}`, name: "Paid", priceMinor: 40900, state: "hidden" } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 40900, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * 864e5), autoRenew: false } });
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `real-ig-${stamp}`, username: "@dash_r", accessToken: encrypt("tok"), status: "connected" } });
    const rule = await store.createRule(user.id, { socialAccountId: acct.id, postMode: "specific", mediaId: "M1", mediaTitle: "Guide reel", keywords: ["guide"], replies: ["Check your DMs"], dmText: "Here it is", buttonLabel: "Get it", buttonUrl: "https://example.com/guide" });
    const ago = (h: number) => new Date(Date.now() - h * 3600_000);
    const mk = (id: string, at: Date, o: Record<string, unknown> = {}) =>
      db.ruleHit.create({ data: { ruleId: rule.id, socialAccountId: acct.id, commentId: `c-${stamp}-${id}`, mediaId: "M1", fromName: "@fan", status: "sent", dmStatus: "sent", replyStatus: "sent", commentAt: at, createdAt: at, ...o } });
    const a = await mk("a", ago(1), { clicks: 2 });
    await mk("b", ago(3 * 24), { status: "failed", dmStatus: "failed", replyStatus: "" });
    await mk("c", ago(40 * 24));
    await mk("d", ago(90 * 24)); // older than the day counts

    const home = await store.autoRepliesHome(user.id, null, "Asia/Kolkata");
    const s = home.summary;
    expect(s.tz).toBe("Asia/Kolkata");
    expect(s.rules).toBe(1);
    expect(s.active).toBe(1);
    expect(s.days).toHaveLength(core.SUMMARY_DAYS);
    expect(s.days.at(-1)!.day).toBe(core.dayKey(new Date(), "Asia/Kolkata"));
    const dayA = s.days.find((d) => d.day === core.dayKey(a.createdAt, "Asia/Kolkata"))!;
    expect(dayA.clicks).toBe(2);
    expect(dayA.tapped).toBe(1);
    const month = core.rangeTotals(s.days, 30);
    expect(month.now.matched).toBe(2);
    expect(month.now.failed).toBe(1);
    expect(month.before?.matched).toBe(1);
    expect(s.days.reduce((n, d) => n + d.matched, 0)).toBe(3);

    // R1552: ?account= narrows to a listed account only; any other id reads as all of them and says so.
    const one = await store.autoRepliesHome(user.id, null, "Asia/Kolkata", { account: acct.id, hits: 1 });
    expect(one.account).toBe(acct.id);
    expect(one.rules).toHaveLength(1);
    expect(one.hits).toHaveLength(1);
    const odd = await store.autoRepliesHome(user.id, null, "Asia/Kolkata", { account: "not-listed" });
    expect(odd.account).toBeNull();
    expect(odd.rules).toHaveLength(1);
    expect((await store.autoRepliesHome(user.id, ["no-such-account"], "Asia/Kolkata", { account: acct.id })).rules).toHaveLength(0);

    // A teammate limited to another account sees none of it.
    const other = await store.autoRepliesHome(user.id, ["no-such-account"], "Asia/Kolkata");
    expect(other.summary.rules).toBe(0);
    expect(other.summary.days.every((d) => d.matched === 0)).toBe(true);
  }, 60_000);
});

/* ------------------------------------------------------------------ a section of its own */

describe("R1464 Auto-replies is a studio section", () => {
  test("its own page, with the creator's zone; the old address forwards there", () => {
    const page = src("app/(studio)/auto-replies/page.tsx");
    expect(page).toContain("autoRepliesHome(user.id, user.scope, user.timezone, {");
    expect(page).toContain('canEdit={user.role !== "editor"}');
    expect(existsSync("app/(studio)/auto-replies/loading.tsx")).toBe(true);
    expect(src("app/(studio)/agent/auto-replies/page.tsx")).toContain('redirect("/auto-replies")');
    expect(existsSync("app/(studio)/agent/auto-replies/loading.tsx")).toBe(false);
    // R1552: the API also takes ?account= and ?hits= (narrowed inside the same scope).
    expect(src("app/api/auto-replies/route.ts")).toContain("autoRepliesHome(user.id, user.scope, user.timezone, {");
  });

  test("the page is a dashboard: Overview on top, no way back to Agent, rules and latest answers side by side when wide", () => {
    const v = src("components/auto-replies/AutoRepliesView.tsx");
    expect(v).toContain("<Overview summary={home.summary} range={ui.range} />");
    expect(v).not.toContain('href="/agent"');
    expect(v).not.toContain("ArrowLeft");
    // R1552: the rules take the room, the activity panel keeps a readable width beside them.
    expect(v).toContain("lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]");
    expect(v.indexOf("<Overview")).toBeLessThan(v.indexOf('id="ar-rules"'));
    expect(v.indexOf('id="ar-rules"')).toBeLessThan(v.indexOf("<ActivityPanel"));
  });

  test("Agent no longer links it, nor asks for its access", () => {
    expect(src("components/agent/AgentHeader.tsx")).not.toContain("auto-replies");
    expect(src("components/agent/AgentView.tsx")).not.toContain("autoReplies");
    expect(src("app/(studio)/agent/page.tsx")).not.toContain("autoRepliesAccess");
  });

  test("the nav item sits after Inbox and shows only once they are open", async () => {
    const nav = await import("../components/shell/nav-items");
    const hrefs = nav.MAIN.map((m) => m.href);
    expect(hrefs.indexOf("/auto-replies")).toBe(hrefs.indexOf("/inbox") + 1);
    expect(nav.studioItems({ autoReplies: false }).map((m) => m.href)).not.toContain("/auto-replies");
    expect(nav.studioItems({ autoReplies: true, live: true, editor: true }).map((m) => m.href)).toEqual(hrefs); // R1479: Live has its own gate; R1562: Editor too
    expect(nav.pageTitle("/auto-replies")).toBe("Auto-replies");
    expect(nav.pageTitle("/link-in-bio")).toBe("Link in bio");
    const { ANIMATED } = await import("../components/icons/animated");
    for (const h of ["/auto-replies", "/link-in-bio", ...hrefs]) expect(ANIMATED[nav.ANIM[h]!]).toBeTruthy();
  });

  test("the switch reaches every shell through FeaturesProvider", () => {
    const layout = src("app/(studio)/layout.tsx");
    expect(layout).toContain(".then(() => autoRepliesOn() || ownerIsSuperAdmin(user.id))");
    expect(layout).toContain("recycling: !!r3?.recycling, autoReplies, editor: editorTab, live: liveTab }}"); // R1479 added the Live gate, R1562 the Editor gate
    expect(src("components/shell/Features.tsx")).toContain("autoReplies: boolean");
    expect(src("components/shell/PulseRail.tsx")).toContain("studioItems(features)");
    expect(src("components/shell/StudioDock.tsx")).toContain("studioItems(features)");
    expect(src("components/shell/MobileDrawer.tsx")).toContain("drawerItems(who.teammate, hidesTabBar(path), features)");
    expect(src("components/shell/AppChrome.tsx")).toContain('...(features.autoReplies ? [{ href: "/auto-replies"');
    expect(src("components/shell/CommandPalette.tsx")).toContain('...(features.autoReplies ? [{ id: "auto-replies"');
  });

  test("phone menu: Auto-replies when open, and Link in bio for owners", async () => {
    const { drawerItems } = await import("../components/shell/MobileDrawer");
    expect(drawerItems(false).map((i) => i.href)).not.toContain("/auto-replies");
    const on = drawerItems(false, false, { autoReplies: true }).map((i) => i.href);
    expect(on.indexOf("/auto-replies")).toBe(on.indexOf("/agent") - 1);
    expect(on).toContain("/link-in-bio");
    expect(drawerItems(true, false, { autoReplies: true }).map((i) => i.href)).not.toContain("/link-in-bio");
  });

  test("a studio route everywhere routes are listed", async () => {
    const { STUDIO_PATHS } = await import("../lib/hosts");
    expect(STUDIO_PATHS).toContain("/auto-replies");
    expect(src("middleware.ts")).toContain('"/inbox", "/auto-replies", "/approvals"');
    const { isAppPath } = await import("../lib/client/routes");
    expect(isAppPath("/auto-replies")).toBe(true);
    const re = src("public/sw.js").match(/const STUDIO = (\/.*\/);/)![1]!;
    expect(new RegExp(re.slice(1, -1)).test("/auto-replies")).toBe(true);
    const { appTitle } = await import("../lib/app-mode");
    expect(appTitle("/auto-replies").title).toBe("Auto-replies");
  });
});

/* ------------------------------------------------------------------ the sidebar */

describe("R1464 sidebar needs less scrolling", () => {
  const rail = src("components/shell/PulseRail.tsx");
  const css = src("app/globals.css");

  test("the footer is a row of icons and the profile: no Theme row, no Dock style row, no Log out row under the profile", () => {
    const bottom = rail.slice(rail.indexOf('<div className="rail-bottom">'));
    const tools = bottom.slice(0, bottom.indexOf("<AccountMenu>"));
    expect(tools).toContain('<div className="rail-tools" role="group" aria-label="Notices and quick settings">');
    for (const part of ['<NoticesBell placement="side" className="rail-bell"', "<RailTheme />", '<NavStyleSwitch variant="rail"', "<SignOutButton"]) expect(tools).toContain(part);
    expect(bottom.slice(bottom.indexOf("</AccountMenu>"))).not.toContain("SignOutButton");
    expect(rail).not.toContain("<ThemeToggle"); // the hook comes from that module; the three-way switch is in the account menu
    expect(rail).not.toContain('className="rail-theme"');
    expect(css).not.toMatch(/\.rail-theme \{/);
    expect(css).not.toContain('html[data-rail="open"] .rail-theme-cycle { display: none; }');
  });

  test("icons only: just the bell; open: the four side by side, each 44px, labels above on hover", () => {
    expect(css).toContain(".rail-tools > .rail-row { display: none; }");
    expect(css).toContain('html[data-rail="open"] .rail-tools { flex-direction: row; align-items: center; justify-content: space-between; }');
    expect(css).toContain('html[data-rail="open"] .rail-tools > .rail-row { display: flex; width: 44px; padding: 0; justify-content: center; }');
    expect(css).toContain(".rail-tools .rail-label { display: none; }");
    expect(rail).toContain('<Tip label={`Theme: ${cur.label}`} always>');
    expect(rail).toContain('<Tip label="Change dock style" always>');
    expect(rail).toContain('<Tip label="Log out" always>');
    expect(rail).toContain('side={above ? "top" : "right"}');
  });

  test("whatever left the rail is one click away in the account menu", async () => {
    const nav = await import("../components/shell/nav-items");
    for (const t of [false, true]) {
      const w = nav.workspaceItems(t).map((i) => i.href);
      for (const gone of ["/billing", "/dashboard/partnerships", "/support"]) expect(w).not.toContain(gone);
      expect(w).toContain("/settings");
    }
    expect(nav.workspaceItems(false).map((i) => i.href)).toEqual(["/accounts", "/link-in-bio", "/settings"]);
    const more = nav.accountItems(false).more.map((i) => i.href);
    for (const h of ["/billing", "/dashboard/partnerships", "/support"]) expect(more).toContain(h);
    const menu = src("components/shell/AccountMenu.tsx");
    expect(menu).toContain("<DockStyleRow />");
    expect(menu.indexOf("<ThemeToggle compact plain />")).toBeLessThan(menu.indexOf("<DockStyleRow />"));
    const sw = src("components/shell/NavStyleSwitch.tsx");
    expect(sw).toContain('role="radiogroup" aria-label="Dock style" onKeyDown={onKeyDown}');
    expect(sw).toContain("if (!canSwitch) return null;");
  });

  test("the tour finds billing and help in the account menu", () => {
    const tour = src("components/onboarding/Tour.tsx");
    expect(tour).not.toContain('target: "billing"');
    expect(tour).not.toContain('target: "support"');
    expect(tour.match(/target: "account"/g)).toHaveLength(2);
    expect(rail).toContain('data-tour="account"');
    expect(src("components/shell/StudioDock.tsx")).toContain('data-tour="account"');
  });

  test("popovers open beside the rail, not over it; the page you are on scrolls into sight", () => {
    expect(src("components/shell/NoticesBell.tsx")).toContain('closest(".rail")?.getBoundingClientRect().right ?? r.right');
    expect(src("components/shell/NavStyleSwitch.tsx")).toContain('closest(".rail")?.getBoundingClientRect().right ?? r.right');
    expect(rail).toContain("useActiveInView(scroller, path);");
    expect(rail).toContain(`querySelector<HTMLElement>('[aria-current="page"]')`);
  });

  test("a short window packs the list a little with a mouse; touch keeps 44px rows", () => {
    expect(css).toContain("@media (max-height: 960px) and (pointer: fine) {\n  .rail-mid .rail-row { height: 40px; }");
    expect(css).toContain('html[data-rail="open"] .rail-top { display: grid; grid-template-columns: minmax(0, 1fr) 44px; gap: 4px; }');
    expect(rail).toContain('<Tip label={open ? "Collapse sidebar" : "Expand sidebar"} always>');
    expect(rail).toContain('<Tip label="Search" always>');
  });
});

describe("R1464 help copy follows the move", () => {
  test("Pip and the FAQ send people to the account menu for Billing and Help & Support", async () => {
    const conv = await import("../lib/support/conversations");
    expect(conv.PAST_CHATS_TEXT).toContain("**Help & Support** from the account menu");
    expect(conv.PAST_CHATS_TEXT).toContain("(/support#pip-conversations)");
    expect(conv.PAST_CHATS_VISITOR).not.toContain("in the sidebar");
    const bot = src("lib/support/bot.ts");
    expect(bot).toContain("- Where things are (R1464): **Billing**, **My Partnerships** and **Help & Support** are in the account menu");
    expect(bot).not.toContain("**Help centre** in the sidebar");
    const faq = await import("../lib/support/faq");
    expect(faq.INVOICE_FAQ_A).toStartWith("Open Billing from the account menu");
    expect(faq.INVOICE_FAQ_A_OLD).toStartWith("Open Billing from the sidebar.");
  });

  test("a stored invoice answer on the old wording is moved once; an admin's own answer stays", async () => {
    const faq = await import("../lib/support/faq");
    await db.setting.deleteMany({ where: { key: "migrate:faq-invoice-1464" } });
    const old = await db.faqItem.create({ data: { category: "Payments", question: "Where can I download my invoices? (r1464)", answer: faq.INVOICE_FAQ_A_OLD, sortOrder: 901 } });
    const own = await db.faqItem.create({ data: { category: "Payments", question: "Invoices, admin wording (r1464)", answer: "Ask us and we will send it.", sortOrder: 902 } });
    await faq.ensureFaq();
    expect((await db.faqItem.findUnique({ where: { id: old.id } }))?.answer).toBe(faq.INVOICE_FAQ_A);
    expect((await db.faqItem.findUnique({ where: { id: own.id } }))?.answer).toBe("Ask us and we will send it.");
    // Once only: an admin who puts the old words back keeps them.
    await db.faqItem.update({ where: { id: old.id }, data: { answer: faq.INVOICE_FAQ_A_OLD } });
    await faq.ensureFaq();
    expect((await db.faqItem.findUnique({ where: { id: old.id } }))?.answer).toBe(faq.INVOICE_FAQ_A_OLD);
    await db.faqItem.deleteMany({ where: { id: { in: [old.id, own.id] } } });
  });
});
