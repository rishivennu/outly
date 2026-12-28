/*
 * R1358: the comparison pages, /compare and /compare/outlly-vs-<tool>, plus /llms.txt.
 * Search Console (3 Dec 2026) showed the site was found only by misspellings of its name: there was no page for
 * someone choosing a tool ("buffer alternative"). These pages answer that search both ways, from the checked table.
 *
 * What is held here:
 *  1. The words are held to the rows: the counts are computed, a page only names networks the competitor's row
 *     lists, only says "does not publish to X" or "no free plan" where the row says no, and never treats an
 *     unverified row as missing.
 *  2. The admin switch ("versus") takes the pages, their sitemap entries, the footer link and the llms.txt section
 *     down together, and is separate from the landing table's switch ("compare").
 *  3. The pages are open signed out and in waitlist mode, and render as plain server HTML: one h1, every row.
 *  4. Outlly's own column is scored by the rule used for the others, against the plan preset: X is on paid plans
 *     and AI drafting is metered, so both read Partly, and every page says the X part in words. (The first draft
 *     said "X in every plan"; the live free plan has no X.) In waitlist mode the closing box says how to get in.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { middleware, noIndex } from "../middleware";
import sitemap from "../app/sitemap";
import { GET as llmsGET } from "../app/llms.txt/route";
import CompareIndexPage, { generateMetadata as indexMeta } from "../app/(marketing)/compare/page";
import ComparePage, { generateMetadata as pageMeta, generateStaticParams } from "../app/(marketing)/compare/[slug]/page";
import { LANDING_DEFAULT, PUBLIC_PAGES, hiddenAnchors, pageOn } from "../lib/landing";
import { CELL_LABEL, COMPETITORS, PAGE_ONLY_COMPETITORS, ROWS } from "../lib/marketing/comparison";
import { PRICING_2026_11_R3 } from "../lib/billing/pricing-preset";
import { COMPARE_PAGES, COMPARE_SLUGS, EARLY_ACCESS, checkedFaq, compareBySlug, compareFaq, compareGroups, compareUpdated, compareWordCount, competitorOf, longDate, rowSetOf, tally, tallySentence } from "../lib/marketing/compare";
import { GUIDES } from "../lib/marketing/guides";
import { llmsText } from "../lib/marketing/llms";
import { getConfig, saveConfig } from "../lib/settings";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
const realNow = Date.now;
const hadAppUrl = process.env.APP_URL;
let waitlist = true;
let skew = 0;
let siteWaitlist = false;

async function hit(path: string, on: boolean) {
  waitlist = on;
  skew += 60_000;
  Date.now = () => realNow() + skew;
  const res = await middleware(new NextRequest(new URL(path, "http://localhost:3100")));
  return { status: res.status, location: res.headers.get("location"), robots: res.headers.get("x-robots-tag") };
}
const versus = (on: boolean) => saveConfig("landing", { pages: { versus: on } });
/** Everything a page says in its own words (not the rows). */
const words = (slug: string) => {
  const p = compareBySlug(slug)!;
  return [p.title, p.description, p.lead, ...p.answer, ...p.pickThem, ...p.pickOutlly, ...p.faq.flatMap((f) => [f.q, f.a])].join(" ");
};
const row = (feature: string) => ROWS.find((r) => r.feature === feature)!;
/** R1369: the pages on the publishing rows (OpusClip, a clipping tool, has its own rows: tests/round-1369). */
const ON_ROWS = COMPARE_PAGES.filter((p) => rowSetOf(p.id).rows === ROWS);
const pageRow = (id: string, feature: string) => rowSetOf(id).rows.find((r) => r.feature === feature)!;
const text = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");

beforeAll(async () => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  siteWaitlist = !!(await getConfig("site")).waitlist;
  globalThis.fetch = (async (u: string | URL | Request) => {
    if (String(u instanceof Request ? u.url : u).includes("/api/maintenance")) return new Response(JSON.stringify({ maintenance: false, waitlist, hide: [] }), { headers: { "content-type": "application/json" } });
    return realFetch(u as Request);
  }) as typeof fetch;
});
afterAll(async () => {
  await versus(true);
  await saveConfig("site", { waitlist: siteWaitlist });
  await hit("/", false);
  Date.now = realNow;
  globalThis.fetch = realFetch;
  if (hadAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = hadAppUrl;
});

describe("R1358 comparison pages: the writing rules", () => {
  test("one page per competitor, slug outlly-vs-<id>, and every page finds its competitor", () => {
    expect(COMPARE_SLUGS).toEqual([...COMPETITORS, ...PAGE_ONLY_COMPETITORS].map((c) => `outlly-vs-${c.id}`));
    expect(new Set(COMPARE_SLUGS).size).toBe(6);
    for (const p of COMPARE_PAGES) {
      expect(competitorOf(p).id).toBe(p.id);
      expect(p.h1).toBe(`Outlly vs ${competitorOf(p).name}`);
    }
    expect(compareBySlug("outlly-vs-sprout")).toBeUndefined();
    expect(generateStaticParams()).toEqual(COMPARE_SLUGS.map((slug) => ({ slug })));
  });

  test("titles are the search plus the brand in 65 characters; descriptions 50-160; no page is thin; no dashes, no prices", () => {
    for (const p of COMPARE_PAGES) {
      const name = competitorOf(p).name;
      expect(p.title).toBe(`${name} alternative for short video: Outlly vs ${name}`);
      expect(p.title.length).toBeLessThanOrEqual(65);
      expect(p.description.length).toBeGreaterThanOrEqual(50);
      expect(p.description.length).toBeLessThanOrEqual(160);
      expect(p.searches.length).toBeGreaterThanOrEqual(3);
      expect(p.searches).toContain(`${p.id} alternative`);
      expect(p.answer.length).toBeGreaterThanOrEqual(2);
      expect(p.pickThem.length).toBeGreaterThanOrEqual(3); // the other tool's case is made in full, and first
      expect(p.pickOutlly.length).toBeGreaterThanOrEqual(3);
      expect(p.faq.length).toBeGreaterThanOrEqual(2);
      expect(p.faq.length).toBeLessThanOrEqual(4);
      expect(compareWordCount(p)).toBeGreaterThanOrEqual(300);
      const all = words(p.slug);
      expect(all).not.toMatch(/[\u2013\u2014]/);
      expect(all).not.toMatch(/[$€£₹]\s?\d|\d\s?(USD|EUR|INR)\b|per month\b/i);
      expect(all).not.toMatch(/\b(best|leading|number one|#1|unlike any|cheaper|cheapest)\b/i); // no claims we cannot source
    }
  });
});

describe("R1358 comparison pages: the words are held to the rows", () => {
  test("the counts are worked out from the cells, and an unverified row counts for nobody", () => {
    const got = Object.fromEntries(COMPARE_PAGES.map((p) => [p.id, (({ same, them, outlly, unverified, total }) => [total, same.length, them.length, outlly.length, unverified.length])(tally(p.id))]));
    // [rows, same, competitor does more, Outlly does more, unverified]. If a re-check of comparison.ts moves these,
    // read the page's words against the new rows before changing the numbers here.
    // R1369: Hootsuite's inbox is Partly (Standard plan and up), so that row now reads the same as Outlly's.
    // R1374: a row "Publishes to Threads, Facebook and LinkedIn" was added to both lists. Every scheduler says yes, as
    // Outlly does, so it is one more "same" for each; OpusClip's pricing lines do not name them, so it is unverified there.
    // R1469: Outlly's answer on that row is Partly while Meta's reviews are open, so each scheduler does more there.
    // R1599: Meta approved; the row stays Partly because LinkedIn company Pages need LinkedIn's separate approval.
    expect(got).toEqual({ buffer: [15, 6, 7, 1, 1], metricool: [15, 9, 5, 0, 1], later: [15, 8, 2, 3, 2], hootsuite: [15, 7, 6, 1, 1], publer: [15, 9, 3, 1, 2], opusclip: [13, 3, 3, 3, 4] });
    for (const p of COMPARE_PAGES) {
      const t = tally(p.id);
      expect(t.same.length + t.them.length + t.outlly.length + t.unverified.length).toBe(rowSetOf(p.id).rows.length);
      for (const r of t.unverified) expect(r.them.value).toBe("unknown");
      for (const r of t.outlly) expect(r.them.value).not.toBe("unknown");
      expect(t.them.length).toBeGreaterThanOrEqual(1); // every page has rows where the other tool does more, and shows them
    }
    expect(tallySentence(compareBySlug("outlly-vs-buffer")!)).toBe("Of the fifteen rows below, Outlly and Buffer give the same answer on six. Buffer does more on seven and Outlly does more on one. One row could not be confirmed on Buffer's public pages, so it counts for neither.");
    expect(tallySentence(compareBySlug("outlly-vs-metricool")!)).toContain("Metricool does more on five and Outlly does more on none."); // never "on no"
    expect(tallySentence(compareBySlug("outlly-vs-later")!)).toContain("Two rows could not be confirmed on Later's public pages, so they count for neither.");
  });

  test("the rows on a page are the table's rows, in its groups, with both notes", () => {
    for (const p of COMPARE_PAGES) {
      const set = rowSetOf(p.id);
      const groups = compareGroups(p.id);
      expect(groups.map((g) => g.label)).toEqual(set.groups.map((g) => g.label));
      const rows = groups.flatMap((g) => g.rows);
      expect(rows.map((r) => r.feature)).toEqual(set.rows.map((r) => r.feature));
      rows.forEach((r, i) => {
        expect(r.outlly).toBe(set.rows[i].outly);
        expect(r.them).toBe(set.rows[i].cells[p.id]);
      });
    }
    for (const p of ON_ROWS) expect(compareGroups(p.id).map((g) => g.label)).toEqual(["Publishing", "Creating", "Planning and tracking", "Insight and price", "Beyond publishing"]);
  });

  test("a page names only networks the competitor's own row lists", () => {
    const NETWORKS = ["LinkedIn", "TikTok", "Facebook", "Pinterest", "Threads", "Bluesky", "Mastodon", "Snapchat", "WhatsApp", "Google Business Profile"];
    for (const p of ON_ROWS) {
      // R1374: Threads, Facebook and LinkedIn have their own row (both sides publish to them); the rest are in "TikTok, Pinterest and more".
      expect(row("Publishes to Threads, Facebook and LinkedIn").cells[p.id].value).toBe("yes");
      const listed = row("TikTok, Pinterest and more").cells[p.id].note! + " " + row("Publishes to Threads, Facebook and LinkedIn").cells[p.id].note!;
      const all = words(p.slug);
      const named = NETWORKS.filter((n) => all.includes(n));
      expect(named.length).toBeGreaterThanOrEqual(4);
      for (const n of named) expect([p.id, n, listed.includes(n)]).toEqual([p.id, n, true]);
      expect(p.pickThem.join(" ")).toContain("Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app.");
      expect(p.pickThem.join(" ")).not.toContain("connects to none");
    }
  });

  test("'does not publish to X' and 'no free plan' appear only where the row says no; the X add-on only where it is partial", () => {
    for (const p of COMPARE_PAGES) {
      const all = words(p.slug);
      const xCell = pageRow(p.id, "Publishes to X").cells[p.id];
      const x = xCell.value;
      const free = pageRow(p.id, "Free plan").cells[p.id].value;
      expect([p.id, /does not publish to (it|X)\b|X is not among them/i.test(all)]).toEqual([p.id, x === "no"]);
      // R1369: "add-on" only where the X row says X is an add-on (Publer's X is Partly because it is paid only)
      expect([p.id, /add-on/i.test(all)]).toEqual([p.id, x === "partial" && /add-on/.test(xCell.note ?? "")]);
      expect([p.id, /paid plans only|no free tier/i.test(all)]).toEqual([p.id, free === "no"]);
      if (free === "yes") expect(p.faq.map((f) => f.a).join(" ")).toMatch(/free plan/i);
    }
  });

  test("an unverified row is called unconfirmed, never missing; Outlly's own limits are stated", () => {
    for (const p of COMPARE_PAGES) {
      const name = competitorOf(p).name;
      if (ON_ROWS.includes(p)) {
        const retry = p.pickOutlly.find((t) => t.includes("retry only the one that failed"))!;
        expect(row("Per-destination status and single-destination retry").cells[p.id].value).toBe("unknown");
        expect(retry).toMatch(new RegExp(`${name}'s (public pages do|pricing page does) not say how it handles this\\.$`));
      }
      const all = words(p.slug);
      expect(all).toMatch(/direct messages for Instagram only|Instagram direct messages next to them/); // R1367: comments, plus Instagram messages only, on every page
      expect(all).not.toMatch(/Outlly (has|answers|supports) (DMs|direct messages)/i);
      expect(all).not.toMatch(new RegExp(`${name} (cannot|can't|does not|doesn't) (retry|show)`, "i"));
    }
    // Outlly's weaker rows are said out loud somewhere on each page that has them as a difference
    expect(words("outlly-vs-buffer")).toContain("In Outlly, X is on paid plans.");
    expect(words("outlly-vs-buffer")).toContain("where Outlly's AI drafting has a monthly allowance");
    expect(words("outlly-vs-metricool")).toContain("Outlly's analytics are thinner");
    expect(words("outlly-vs-hootsuite")).toContain("Hootsuite does a great deal more than Outlly.");
    const c = checkedFaq(compareBySlug("outlly-vs-later")!);
    expect(c.a).toContain(`on ${longDate("2026-12-03")}`);
    expect(c.a).toContain(`the row reads ${CELL_LABEL.unknown}, which does not mean the feature is missing`);
    expect(compareFaq(compareBySlug("outlly-vs-later")!).at(-1)).toEqual(c);
    expect(compareUpdated()).toBe("2026-12-04"); // R1369: Publer and OpusClip were read on 4 December
    expect(longDate("2026-12-03")).toBe("3 December 2026");
  });
});

describe("R1358 Outlly's own column is scored like everyone else's", () => {
  const plans = PRICING_2026_11_R3.map((p) => ({ slug: p.slug, ...p.data })).filter((p) => p.state === "available");
  const free = plans.find((p) => p.slug === "free")!;
  const paid = plans.filter((p) => p.slug !== "free");

  test("the plan facts the cells stand on (if the preset moves, re-read the cells and the words first)", () => {
    expect(free.xPostLimit).toBe(-1); // X is not part of the free plan
    expect(free.features.join(" ")).toContain("X is on paid plans");
    expect(paid.length).toBeGreaterThanOrEqual(2);
    for (const p of paid) expect([p.slug, p.xPostLimit > 0]).toEqual([p.slug, true]); // and limited per month on every paid plan
    for (const p of plans) expect([p.slug, (p.aiMonthly ?? 0) > 0]).toEqual([p.slug, true]); // AI drafting is metered on every plan
    expect(free.seats).toBe(0);
    expect(paid.some((p) => p.seats > 0)).toBe(true); // team seats exist, on the higher plans
    expect(paid.some((p) => p.seats === 0)).toBe(true);
  });

  test("kept to a higher tier or metered reads Partly for Outlly, as it does for a competitor", () => {
    expect(row("Publishes to X").outly).toEqual({ value: "partial", note: "On paid plans, with a monthly limit on X posts. What X allows also depends on the X API tier behind the connection." });
    expect(row("Reels, Shorts and X in one plan").outly).toEqual({ value: "partial", note: "Reels and Shorts are on every plan. X is on paid plans, with a monthly limit on X posts." });
    expect(row("AI caption and copy drafting").outly).toEqual({ value: "partial", note: "Captions, hooks, hashtags and titles per destination, within a monthly AI allowance on every plan." });
    expect(row("AI caption and copy drafting").cells.later.value).toBe("partial"); // the same reason: metered
    expect(row("Free plan").outly.note).toBe("The free plan connects any three platforms except X, with limits on posts, storage and AI captions. X and higher limits are on paid plans.");
    expect(row("Team approval workflows").outly.value).toBe("partial");
    expect(row("Team approval workflows").outly.note).toContain("Team seats, with editor and manager roles, are on the higher plans.");
    for (const r of ROWS) expect(r.outly.note ?? "").not.toMatch(/multi-seat|paid plans lift/);
    // the wins that are left are rows where the other side's own page says less
    expect(tally("metricool").outlly).toEqual([]);
    expect(tally("later").outlly.map((r) => r.feature)).toEqual(["Publishes to X", "Reels, Shorts and X in one plan", "Free plan"]);
    expect(tally("buffer").them.map((r) => r.feature)).toContain("Publishes to X");
  });

  test("every page says X is on paid plans, none says 'every plan', 'start' or points at the pricing section", () => {
    for (const p of COMPARE_PAGES) {
      const all = words(p.slug);
      expect([p.id, /X is on (Outlly's|its) paid plans/.test(all)]).toEqual([p.id, true]);
      expect([p.id, /\bfree plan (covers|connects) any three platforms except X/.test(all)]).toEqual([p.id, true]); // R1374
      expect(all).not.toMatch(/free plan (covers|for) Reels and Shorts/);
      expect(all).not.toMatch(/X in every plan|includes X in every|come together in every plan|multi-seat/i);
      expect(all).not.toMatch(/\bstart(s|ed|ing)? (on|free|today|now|for free)\b|sign up|signing up/i); // sign-up may be closed (waitlist)
      expect(all).not.toMatch(/pricing section/i); // the admin can hide it
    }
    const src = read("lib/marketing/llms.ts");
    expect(src).toContain('"- The free plan connects any three platforms except X. X is on paid plans, with a monthly limit on X posts.",');
    expect(src).not.toContain("no multi-seat");
  });

  test("the X guides do not say the free plan is enough", () => {
    const x = GUIDES.filter((g) => g.needsX).map((g) => g.slug);
    expect(x).toEqual(["post-to-instagram-youtube-x-at-once", "schedule-x-posts", "repurpose-one-video-for-every-platform"]);
    for (const g of GUIDES) {
      const needs = g.needs.join(" ");
      // a guide whose steps post to X either carries the flag or does not ask for X at all
      if (/\bX account\b|and X accounts/.test(needs) && !/ or X accounts/.test(needs)) expect([g.slug, g.needsX]).toEqual([g.slug, true]);
      if (g.needsX) {
        expect(needs).not.toContain("A free Outlly account.");
        expect(needs).toMatch(/paid plan/);
      }
    }
    const xFaq = GUIDES.find((g) => g.slug === "schedule-x-posts")!.faq.find((f) => f.q === "Is X on the free plan?")!;
    expect(xFaq.a).toBe("No. The free plan covers any three platforms except X. Posting to X is on the paid plans, each with a monthly limit on X posts.");
    expect(read("app/(marketing)/guides/[slug]/page.tsx")).toContain('{g.needsX ? "The free plan connects any three platforms except X; posting to X needs a paid plan." : "The free plan is enough to follow this guide."}');
    expect(read("app/(marketing)/guides/page.tsx")).toContain("The free plan connects any three platforms except X; posting to X needs a paid plan.");
    expect(read("app/(marketing)/guides/page.tsx")).not.toContain("enough to follow all of them");
  });
});

describe("R1358 the admin switch", () => {
  test("'versus' is its own page switch, on by default, and a token the middleware's cookie filter keeps", () => {
    const v = PUBLIC_PAGES.find((p) => p.id === "versus")!;
    expect(v.path).toBe("/compare");
    expect(v.label).toBe("Comparison pages");
    for (const p of PUBLIC_PAGES) expect(p.id).toMatch(/^[a-z]{1,20}$/); // middleware.ts keeps nothing else in the hint cookie
    expect(pageOn(LANDING_DEFAULT, "versus")).toBe(true);
    expect(pageOn({ pages: {} } as never, "versus")).toBe(true);
    // the pages and the landing table are switched separately
    expect(hiddenAnchors({ ...LANDING_DEFAULT, pages: { ...LANDING_DEFAULT.pages, versus: false } })).toEqual(["versus"]);
    expect(hiddenAnchors({ ...LANDING_DEFAULT, sections: { ...LANDING_DEFAULT.sections, compare: false } })).toEqual(["compare"]);
  });

  test("off: the pages 404 and say noindex, the sitemap and llms.txt drop them; on again: all back", async () => {
    const params = Promise.resolve({ slug: "outlly-vs-buffer" });
    const paths = async () => (await sitemap()).map((e) => e.url.replace(/^https?:\/\/[^/]+/, ""));
    const llms = async () => (await llmsGET()).text();

    await versus(true);
    expect(await paths()).toEqual(expect.arrayContaining(["/compare", ...COMPARE_SLUGS.map((s) => `/compare/${s}`)]));
    expect(await llms()).toContain("/compare/outlly-vs-buffer");
    expect(await pageMeta({ params })).toMatchObject({ title: { absolute: "Buffer alternative for short video: Outlly vs Buffer" }, alternates: { canonical: "/compare/outlly-vs-buffer" }, robots: { index: true, follow: true } });
    expect(await indexMeta()).toMatchObject({ title: "Outlly vs Buffer, Later, Hootsuite, OpusClip and more", alternates: { canonical: "/compare" } }); // R1367: six tools now, so the title names four and says "and more"

    await versus(false);
    expect((await paths()).filter((u) => u.startsWith("/compare"))).toEqual([]);
    expect(await llms()).not.toContain("/compare");
    expect(await pageMeta({ params })).toEqual({ title: "Comparison not found", robots: { index: false } });
    expect(await indexMeta()).toEqual({ title: "Comparison not found", robots: { index: false } });
    // notFound() throws Next's 404 signal
    await expect(ComparePage({ params })).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    await expect(CompareIndexPage()).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect((await paths()).some((u) => u === "/guides")).toBe(true); // nothing else left with them

    await versus(true);
    expect((await paths()).filter((u) => u.startsWith("/compare")).length).toBe(7);
    await expect(ComparePage({ params: Promise.resolve({ slug: "outlly-vs-nobody" }) })).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(await pageMeta({ params: Promise.resolve({ slug: "outlly-vs-nobody" }) })).toEqual({ title: "Comparison not found", robots: { index: false } });
  });

  test("sitemap entries: monthly, dated by the last check, index above the pages", async () => {
    await versus(true);
    const entries = (await sitemap()).filter((e) => e.url.includes("/compare"));
    expect(entries[0]).toMatchObject({ changeFrequency: "monthly", priority: 0.7 });
    for (const e of entries.slice(1)) expect(e).toMatchObject({ changeFrequency: "monthly", priority: 0.6 });
    for (const e of entries) expect(new Date(e.lastModified!).toISOString().slice(0, 10)).toBe(compareUpdated());
    // R1367: the sitemap's static pages are the one page list after the admin's switches; a config that cannot be
    // read lists every page, as before.
    expect(read("app/sitemap.ts")).toContain("(await livePages())");
    const live = read("lib/marketing/public-pages.ts");
    expect(live).toContain('const cfg = await getConfig("landing").catch(() => null);');
    expect(live).toContain("return pagesFor(cfg);");
  });
});

describe("R1358 middleware: /compare is a public marketing page", () => {
  test("open signed out, waitlist on and off, with no noindex header", async () => {
    for (const on of [true, false]) {
      for (const p of ["/compare", "/compare/outlly-vs-buffer", "/compare/outlly-vs-hootsuite"]) {
        const r = await hit(p, on);
        expect([p, on, r.status]).toEqual([p, on, 200]);
        expect(r.location).toBeNull();
        expect(r.robots).toBeNull();
        expect(noIndex(p)).toBe(false);
      }
    }
    expect((await hit("/home", true)).status).toBe(307);
  });

  test("the lists name it (literals, since Next reads the middleware statically); maintenance still closes it", () => {
    const mw = read("middleware.ts");
    const list = (name: string) => mw.split(`const ${name} = [`)[1].split("];")[0];
    for (const l of ["OPEN", "WAITLIST_OPEN"]) expect(list(l)).toContain('"/compare"');
    for (const l of ["OPEN_PREFIX", "WAITLIST_PREFIX"]) expect(list(l)).toContain('"/compare/"');
    expect(list("MAINTENANCE_OPEN")).not.toContain("/compare");
  });
});

describe("R1358 the pages as HTML", () => {
  test("a comparison renders on the server: one h1, the counted answer, the other tool's case first, all 14 rows with both answers, sourced links", async () => {
    await versus(true);
    for (const p of COMPARE_PAGES) {
      const c = competitorOf(p);
      const html = renderToStaticMarkup(await ComparePage({ params: Promise.resolve({ slug: p.slug }) }));
      const body = text(html);
      expect(html.match(/<h1/g)?.length).toBe(1);
      expect(html).toMatch(new RegExp(`<h1[^>]*>[\\s\\S]*?Outlly[\\s\\S]*?vs[\\s\\S]*?${c.name}[\\s\\S]*?</h1>`));
      expect(body).toContain(tallySentence(p));
      expect(body.indexOf(`Choose ${c.name} if`)).toBeGreaterThan(0);
      expect(body.indexOf(`Choose ${c.name} if`)).toBeLessThan(body.indexOf("Choose Outlly if"));
      const rows = rowSetOf(p.id).rows;
      expect(html.match(/<h4/g)?.length).toBe(rows.length);
      expect(html.match(/<dt/g)?.length).toBe(rows.length * 2);
      for (const r of rows) {
        expect(body).toContain(r.feature);
        if (r.cells[p.id].note) expect(body).toContain(r.cells[p.id].note!.replace(/\s+/g, " "));
      }
      for (const label of new Set(rows.map((r) => CELL_LABEL[r.cells[p.id].value]))) expect(body).toContain(label);
      expect(body).toContain(`read on ${longDate(c.lastVerified)}`);
      for (const s of c.sources) expect(html).toContain(`<a href="${s.url}" rel="nofollow noopener noreferrer" target="_blank">${s.label}</a>`);
      expect(body).toContain(`Outlly is not affiliated with ${c.name}.`);
      expect(body.split(" ").length).toBeGreaterThanOrEqual(600);
      expect(body).not.toMatch(/[\u2013\u2014]/);
      // structured data: the questions on the page and the trail, nothing else
      const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
      expect(ld.map((d) => d["@type"])).toEqual(["FAQPage", "BreadcrumbList"]);
      expect(ld[0].mainEntity.map((q: { name: string }) => q.name)).toEqual(compareFaq(p).map((f) => f.q));
      expect(ld[1].itemListElement.map((i: { item: string }) => i.item)).toEqual([`${process.env.APP_URL}/compare`, `${process.env.APP_URL}/compare/${p.slug}`]);
      // the other three comparisons and the guides are one click away
      for (const o of COMPARE_PAGES.filter((o) => o.slug !== p.slug)) expect(html).toContain(`href="/compare/${o.slug}"`);
      expect(html).toContain('href="/guides"');
      expect(html).toContain('href="/compare"');
    }
  });

  test("waitlist on: the closing box says how to get in; off: it does not", async () => {
    await versus(true);
    const bodies = async () => [text(renderToStaticMarkup(await ComparePage({ params: Promise.resolve({ slug: "outlly-vs-later" }) }))), text(renderToStaticMarkup(await CompareIndexPage()))];
    await saveConfig("site", { waitlist: true });
    for (const body of await bodies()) expect(body).toContain(EARLY_ACCESS);
    // on a comparison it sits beside the "free plan" lines (under "Choose Outlly if"), and again in the closing box
    const [detail] = await bodies();
    expect(detail.split(EARLY_ACCESS).length).toBe(3);
    expect(detail.indexOf(EARLY_ACCESS)).toBeGreaterThan(detail.indexOf("Choose Outlly if"));
    expect(detail.indexOf(EARLY_ACCESS)).toBeLessThan(detail.indexOf("Outlly and Later, row by row"));
    await saveConfig("site", { waitlist: false });
    for (const body of await bodies()) expect(body).not.toMatch(/early access/i);
    expect((await bodies())[0]).toContain("The how-to guides show every step before you sign up.");
    expect(EARLY_ACCESS).toBe("Outlly is in early access and lets creators in a few at a time. Join the waitlist and your invite arrives by email.");
    for (const f of ["app/(marketing)/compare/[slug]/page.tsx", "app/(marketing)/compare/page.tsx"]) expect(read(f)).toContain('const waitlistOn = () => getConfig("site").then((c) => !!c.waitlist).catch(() => false);');
  });

  test("the index: one h1, a card per comparison with its counted line, what Outlly does not do, a CollectionPage", async () => {
    await versus(true);
    const html = renderToStaticMarkup(await CompareIndexPage());
    const body = text(html);
    expect(html.match(/<h1/g)?.length).toBe(1);
    for (const p of COMPARE_PAGES) {
      expect(html).toContain(`href="/compare/${p.slug}"`);
      expect(body).toContain(p.lead);
    }
    expect(body).toContain("Same on 6 of 15 rows · Buffer does more on 7 · Outlly on 1 · 1 unverified");
    expect(body).toContain("Same on 8 of 15 rows · Later does more on 2 · Outlly on 3 · 2 unverified");
    expect(body).toContain("X is on its paid plans, and so are team seats; the free plan covers any three platforms except X.");
    expect(body).toContain("What Outlly does not do");
    expect(body).toContain("It is never counted as a no, and it is never counted in Outlly's favour.");
    expect(body.split(" ").length).toBeGreaterThanOrEqual(300);
    expect(body).not.toMatch(/[\u2013\u2014]/);
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1]);
    expect(ld["@type"]).toBe("CollectionPage");
    expect(ld.mainEntity.itemListElement.length).toBe(COMPARE_PAGES.length);
    const src = read("app/(marketing)/compare/page.tsx");
    const desc = src.match(/^const DESCRIPTION = "([^"]+)";/m)![1];
    expect(desc.length).toBeGreaterThanOrEqual(50);
    expect(desc.length).toBeLessThanOrEqual(160);
    expect("Outlly vs Buffer, Later, Hootsuite, OpusClip and more · Outlly".length).toBeLessThanOrEqual(65);
  });

  test("the page files: static params, the switch, waitlist-aware call to action, no cookies and no direct database", () => {
    const detail = read("app/(marketing)/compare/[slug]/page.tsx");
    const index = read("app/(marketing)/compare/page.tsx");
    expect(detail).toContain("export const dynamicParams = false;");
    expect(detail).toContain('const enabled = cache(async () => pageOn(await getConfig("landing").catch(() => null), "versus"));');
    expect(detail).toContain("if (!p || !(await enabled())) notFound();");
    expect(index).toContain("if (!(await enabled())) notFound();");
    for (const f of [detail, index]) {
      expect(f).toContain("<SignupCta className={CTA} />");
      for (const bad of ["cookies()", "headers()", "@/lib/db", 'dynamic = "force-dynamic"']) expect(f).not.toContain(bad);
    }
    const v = read("components/marketing/Verdict.tsx");
    expect(v).toContain("{CELL_LABEL[value]}"); // the word carries the answer, the icon only repeats it
    expect(v).toContain('aria-hidden="true"');
    expect(v).not.toContain('"use client"');
  });
});

describe("R1358 footer and llms.txt", () => {
  test("the footer's Compare link goes to /compare while the pages are on, falls back to the landing table, and reads the server list", () => {
    const footer = read("components/marketing/Footer.tsx");
    expect(footer).toContain('{ href: "/#compare", label: "Compare", page: "/compare", gate: "versus" },');
    expect(footer).toContain("col.links.map((l) => (l.page && l.gate && !hidden.has(l.gate) ? { ...l, href: l.page } : l)).filter((l) => !(l.href.startsWith(\"/#\") && hidden.has(l.href.slice(2))))");
    expect(footer).toContain("export function MarketingFooter({ hide }: { hide?: readonly string[] } = {}) {");
    expect(footer).toContain("useHiddenSections(pathname, hide)");
    expect(read("app/(marketing)/layout.tsx")).toContain("<MarketingFooter hide={hide} />");
    // the same rule as the footer's, on plain data
    const link = { href: "/#compare", label: "Compare", page: "/compare", gate: "versus" };
    const resolve = (hidden: string[]) => [link].map((l) => (l.page && l.gate && !hidden.includes(l.gate) ? { ...l, href: l.page } : l)).filter((l) => !(l.href.startsWith("/#") && hidden.includes(l.href.slice(2)))).map((l) => l.href);
    expect(resolve([])).toEqual(["/compare"]);
    expect(resolve(["compare"])).toEqual(["/compare"]); // production today: the landing table is off, the pages are on
    expect(resolve(["versus"])).toEqual(["/#compare"]);
    expect(resolve(["compare", "versus"])).toEqual([]);
  });

  test("llms.txt: the summary, the facts that are easy to get wrong, every guide and comparison once, plain text", async () => {
    const t = llmsText("https://www.outlly.com/");
    // R1367: the file opens with the one definition of Outlly (lib/marketing/product.ts) and is built from the page list.
    expect(t.startsWith("# Outlly\n\n> Outlly is an AI-powered content growth platform that helps creators, businesses and agencies")).toBe(true);
    expect(t).toContain("- The name is spelled Outlly, with a double l.");
    // R1367: which platforms are open is read from the live list; with none passed, only the three core ones are "supported".
    expect(t).toContain("- Supported for publishing: Instagram, YouTube and X.");
    expect(t).not.toMatch(/Supported for publishing:[^\n]*(TikTok|LinkedIn|Facebook|Threads)[^\n]*\. (Built|Rolling)/);
    expect(t).toContain("direct messages sent to a connected Instagram account. Facebook and LinkedIn comments, and messages on other platforms, are not included.");
    expect(t).toContain("- The free plan connects any three platforms except X. X is on paid plans, with a monthly limit on X posts.");
    expect(t).toContain("- A post can be shared for review through a link. Team seats are on the higher plans.");
    for (const g of GUIDES) expect(t.split(`(https://www.outlly.com/guides/${g.slug})`).length).toBe(2);
    for (const p of COMPARE_PAGES) expect(t.split(`(https://www.outlly.com/compare/${p.slug})`).length).toBe(2);
    expect(t).not.toContain("outlly.com//");
    expect(t).not.toMatch(/[\u2013\u2014]/);
    expect(llmsText("https://www.outlly.com", { compare: false })).not.toContain("## Comparisons");
    const res = await llmsGET();
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toContain("## Guides");
    expect(read("middleware.ts")).toMatch(/\|txt\|/); // the matcher skips .txt, so the file is served in waitlist mode too
    const route = read("app/llms.txt/route.ts");
    expect(route).toContain('export const dynamic = "force-dynamic";'); // the switch is a database read: never at build time
    expect(route).not.toContain("export const revalidate");
  });
});
