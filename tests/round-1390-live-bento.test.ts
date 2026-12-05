/**
 * R1390: "Your accounts right now" is the 1140 bento again. The first account is a feature card two columns wide and
 * two rows tall beside a 2x2 of compact cards; anything after runs in rows of four with the last row stretched
 * (TikTok and Threads as two halves). Platforms with nothing linked are cards of the same family with a lime Connect
 * button, not small dashed items under the grid. R1383's data rules hold: no made-up zeros, the focus pick, no setup
 * notes, Connect only where the platform can connect.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bentoSpans, cardNumbers, connectLine, loneOnPhone, metricLabel, pillOnPhone, splitTiles, trendFor } from "../components/analytics/live-cards";
import type { AccountCard, PlatformSlot } from "../lib/analytics/cards";
import type { PlatformDashboard } from "../lib/live/types";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const live = src("components/analytics/LiveStrip.tsx");
const css = src("app/globals.css");
const block = css.slice(css.indexOf("/* R1390:"), css.indexOf("@media (forced-colors: active) { .lv-halo { display: none; } }"));

const dash = (over: Partial<PlatformDashboard> = {}): PlatformDashboard => ({
  platform: "instagram", status: "ok", fetchedAt: "2026-12-05T00:00:00.000Z", rangeDays: 28,
  headline: [], series: [], posts: [], notes: [], suggestions: [], ...over,
});
const card = (id: string, platform: AccountCard["platform"]): AccountCard => ({
  accountId: id, platform, username: id, displayName: null, avatar: null, status: "connected", practice: false, lastSyncAt: null, lastError: null, dash: dash({ platform }),
});
const slot = (platform: PlatformSlot["platform"]): PlatformSlot => ({ platform, status: "not_connected", message: null, connect: { oauth: true, token: false } });

describe("bento spans", () => {
  const spans = (m: number) => bentoSpans(m).map((s) => `${s.span}${s.tall ? "t" : ""}`).join(" ");
  test("the reference: four beside the feature, then TikTok and Threads as two halves", () => {
    expect(spans(6)).toBe("1 1 1 1 2 2");
  });
  test("fewer than four fill the right half; more run in rows of four, the last row stretched", () => {
    expect(spans(0)).toBe("");
    expect(spans(1)).toBe("2t");
    expect(spans(2)).toBe("2 2");
    expect(spans(3)).toBe("2 1 1");
    expect(spans(4)).toBe("1 1 1 1");
    expect(spans(5)).toBe("1 1 1 1 4");
    expect(spans(7)).toBe("1 1 1 1 2 1 1");
    expect(spans(8)).toBe("1 1 1 1 1 1 1 1");
    expect(spans(9)).toBe("1 1 1 1 1 1 1 1 4");
  });
  test("every row adds up to four columns beside or under the feature, and halves pair up on two columns", () => {
    for (let m = 1; m <= 14; m++) {
      const s = bentoSpans(m);
      const right = m >= 4 ? s.slice(0, 4) : s;
      expect(right.reduce((n, x) => n + x.span * (x.tall ? 2 : 1), 0)).toBe(m >= 4 ? 4 : 4);
      expect(s.slice(right.length).reduce((n, x) => n + x.span, 0) % 4).toBe(0);
      expect(s.filter((x) => x.span === 1).length % 2).toBe(0);
      expect(s.filter((x) => x.wide).length).toBe(m % 2);
      if (m % 2) expect(s[m - 1].wide).toBe(true);
    }
  });
  test("on two columns TikTok and Threads sit side by side as halves, like the 1140 original", () => {
    expect(bentoSpans(6).map((x) => x.wide)).toEqual([false, false, false, false, false, false]);
    expect(bentoSpans(5)[4].wide).toBe(true);
    expect(live).toContain('data-wide={at?.wide ? "" : undefined}');
  });
  test("connected accounts first, then platforms to connect, in one grid", () => {
    const r = splitTiles({ cards: [card("ig", "instagram"), card("yt", "youtube")], slots: [slot("x"), slot("tiktok")], live: ["instagram", "youtube", "x", "tiktok"], connected: { instagram: true } });
    expect([...r.on, ...r.off].map((t) => t.key)).toEqual(["ig", "yt", "slot:x", "slot:tiktok"]);
    expect(live).toContain("const tiles = [...on, ...off];");
    expect(live).toContain("const spans = bentoSpans(tiles.length - 1);");
    expect(live.match(/<ul /g)?.length).toBe(1);
  });
  test("R1391: on a phone a platform to connect is a slim pill, never the feature or a loading account", () => {
    expect(pillOnPhone({ key: "slot:x", platform: "x" }, 4)).toBe(true);
    expect(pillOnPhone({ key: "slot:x", platform: "x" }, 0)).toBe(false);
    expect(pillOnPhone({ key: "wait:youtube", platform: "youtube" }, 2)).toBe(false);
    expect(pillOnPhone({ key: "ig", platform: "instagram", card: card("ig", "instagram") }, 1)).toBe(false);
    expect(live).toContain("<SlotPill t={t} loading={loading} />");
    expect(live).toContain('<div className="lv-card-form h-full">{small}</div>');
    expect(live).toContain('const label = <>Connect<span className="sr-only"> {name}</span></>;');
    expect(live).toContain('{can ? "Not connected" : "Can\'t connect right now"}');
    expect(block).toContain(".lv-pill { display: none; }");
    expect(block).toContain("@container lv (max-width: 559.98px) {");
    expect(block).toContain(".lv-grid > [data-slot] > .lv-card-form { display: none; }");
    expect(block).toContain(".lv-grid > [data-slot] > .lv-pill { display: flex; }");
  });
  test("R1391: with the pills a full row each, an odd last account card takes the row on a phone", () => {
    expect([1, 2, 3].map((i) => loneOnPhone(i, 4))).toEqual([false, false, true]);
    expect([1, 2, 3, 4].map((i) => loneOnPhone(i, 5))).toEqual([false, false, false, false]);
    expect(loneOnPhone(0, 1)).toBe(false);
    expect(loneOnPhone(1, 2)).toBe(true);
    expect(live).toContain('data-lone={loneOnPhone(i, on.length) ? "" : undefined}');
  });
  test("an account on a platform the studio no longer offers comes after the offered ones, never as the feature", () => {
    const r = splitTiles({ cards: [card("fb", "facebook"), card("li", "linkedin"), card("yt", "youtube"), card("ig", "instagram")], slots: [], live: ["instagram", "youtube", "x"], connected: {} });
    expect(r.on.map((t) => t.key)).toEqual(["ig", "yt", "fb", "li"]);
  });
});

describe("card numbers", () => {
  test("followers lead, then the platform's others in its order; only numbers it gave", () => {
    const d = dash({ headline: [{ key: "views", label: "Views", value: 675 }, { key: "followers", label: "Followers", value: 15 }, { key: "reach", label: "Accounts reached", value: 489 }, { key: "saves", label: "Saves", value: null }, { key: "engaged", label: "Accounts engaged", value: 32 }] });
    expect(cardNumbers(d, 4).map((h) => h.value)).toEqual([15, 675, 489, 32]);
    expect(cardNumbers(d, 2).map((h) => h.key)).toEqual(["followers", "views"]);
  });
  test("a hidden follower count is skipped for the next real number, a real 0 stays", () => {
    const d = dash({ platform: "linkedin", headline: [{ key: "followers", label: "Followers", value: null }, { key: "sent", label: "Sent from Outlly", value: 0 }, { key: "views", label: "Views", value: null }] });
    expect(cardNumbers(d, 2)).toEqual([{ key: "sent", label: "Sent from Outlly", value: 0 }]);
  });
  test("no numbers at all: the lead with no value, which the card says is not available", () => {
    expect(cardNumbers(dash(), 4)).toEqual([{ key: "followers", label: "Followers", value: null }]);
    expect(live).toContain("{missingNote(h)}");
  });
  test("views say their window", () => {
    expect(metricLabel({ key: "views", label: "Views", value: 1 }, 28)).toBe("Views, 28 days");
    expect(metricLabel({ key: "views", label: "Views", value: 1, hint: "Last 20 videos" }, 28)).toBe("Views, last 20 videos");
    expect(metricLabel({ key: "reach", label: "Accounts reached", value: 1 }, 28)).toBe("Accounts reached");
  });
  test("the trend line is the lead's own series, else followers, else the first with two points", () => {
    const pts = [{ date: "a", value: 1 }, { date: "b", value: 2 }];
    expect(trendFor(dash({ series: [{ key: "views", label: "Views", points: pts }, { key: "followers", label: "Followers", points: pts }] }), "followers")?.key).toBe("followers");
    expect(trendFor(dash({ series: [{ key: "views", label: "Views", points: pts }, { key: "followers", label: "Followers", points: pts }] }), "sent")?.key).toBe("followers");
    expect(trendFor(dash({ series: [{ key: "views", label: "Views", points: [pts[0]] }] }), "followers")).toBeNull();
    expect(live).toContain("{s.key !== lead.key && <span"); // a line that is not the big number's own is named
  });
  test("a platform to connect gets the plain line, never setup notes", () => {
    expect(connectLine("TikTok", slot("tiktok"))).toBe("Connect your TikTok account to see live numbers here.");
    expect(connectLine("X", { platform: "x", status: "not_configured", message: "Add X_CLIENT_ID", connect: null })).toBe("X can't be connected right now.");
  });
});

describe("layout", () => {
  test("sized by the section, not the viewport: 1 column, then 2, then the bento", () => {
    expect(block).toContain(".lv-wrap { container: lv / inline-size; }");
    expect(block).toContain("@container lv (min-width: 360px)");
    expect(block).toContain("@container lv (min-width: 880px)");
    expect(block).toContain(".lv-grid > .lv-lead { grid-column: span 2; grid-row: span 2; }");
    expect(block).toContain(".lv-grid > .lv-lead[data-solo] { grid-column: 1 / -1; grid-row: auto; }");
    expect(block).toContain('.lv-grid > .lv-lead, .lv-grid > [data-wide] { grid-column: 1 / -1; }');
    expect(block).toContain('.lv-grid > [data-span="1"] { grid-column: auto; }');
    expect(block).toContain('.lv-grid > [data-span="4"] { grid-column: 1 / -1; }');
    expect(block).toContain(".lv-grid > li { min-width: 0; }");
  });
  test("the section reads as the reference: kicker, title, one line", () => {
    expect(live).toContain("Live from your accounts");
    expect(live).toContain('"Your accounts right now"');
    // R1399: shortened (the kicker already says the numbers are live from the accounts).
    expect(live).toContain("One card per account, straight from each platform. Open one for its full dashboard.");
    expect(live).toContain('id="live-strip"');
  });
  test("soft platform glow without a blur filter, quieter in dark, gone in forced colours", () => {
    expect(live).toContain("var(${PLATFORM_META[p].colorVar})");
    expect(block).toContain("radial-gradient(closest-side, hsl(var(--lv-c) / .42), hsl(var(--lv-c) / 0))");
    expect(block).toContain(".dark .lv-halo { opacity: .45; }");
    expect(css).toContain("@media (forced-colors: active) { .lv-halo { display: none; } }");
    expect(live).not.toContain("blur-2xl");
  });
  test("platforms to connect: a lime Connect button, held by a placeholder while loading, none when it can't connect", () => {
    expect(live).toContain("Connect {name}</a>");
    expect(live).toContain("Connect {name}</Link>");
    expect(live).toContain("!canConnect(t.slot) ? null :");
    expect(live).toContain("h-9 w-32 animate-pulse rounded-full");
    expect(live).not.toContain("border-dashed");
  });
  test("refresh keeps its name on phones when the word is hidden, and its 44px target", () => {
    expect(live).toContain("aria-label={`Refresh ${fmtHandle(card.username)} on ${name}`}");
    expect(live).toContain('<span className={cn(!big && "max-[479px]:hidden")}>Refresh</span>');
    expect(live).toContain("min-w-[44px] touch:h-11");
  });
  test("motion: a small lift on hover only, none under reduced motion", () => {
    expect(live).toContain("[@media(hover:hover)]:hover:-translate-y-0.5 motion-reduce:transition-none");
    expect(block).toContain("@media (prefers-reduced-motion: reduce) { .lv-halo { transition: none; } }");
  });
  test("no dashes or emoji in the copy", () => {
    for (const f of [live, block]) {
      expect(f).not.toContain("\u2014");
      expect(f).not.toContain("\u2013");
      expect(f).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    }
  });
});
