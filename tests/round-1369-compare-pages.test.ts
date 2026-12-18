/*
 * R1369: two more comparison pages, /compare/outlly-vs-publer (the publishing rows) and /compare/outlly-vs-opusclip
 * (a clipping tool, on its own rows with no price row), and Hootsuite's inbox cell corrected to Partly.
 *
 * What is held here:
 *  1. Both pages exist, render as server HTML and carry the extras the first four have (FAQ, breadcrumbs, sources).
 *  2. Every row has a cell for the competitor; a cell nobody could confirm renders as Unverified, never as No.
 *  3. Outlly's clipping column is read from lib/clipper, so its numbers cannot drift from the code.
 *  4. The words: no dashes, no prices, no "best" or "cheaper", no virality score or clip-quality claim for Outlly.
 *  5. Neither tool gets a column in the landing table.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import sitemap from "../app/sitemap";
import ComparePage, { generateMetadata as pageMeta } from "../app/(marketing)/compare/[slug]/page";
import { LANDING_COMPETITORS } from "../lib/landing";
import { CELL_LABEL, CLIP_ROWS, CLIP_ROW_GROUPS, COMPETITORS, PAGE_ONLY_COMPETITORS, ROWS } from "../lib/marketing/comparison";
import { COMPARE_PAGES, compareBySlug, compareFaq, compareGroups, compareUpdated, competitorOf, longDate, rowSetOf, tally, tallySentence } from "../lib/marketing/compare";
import { llmsText } from "../lib/marketing/llms";
import { CANDIDATES_MAX, MAX_SOURCE_BYTES, MAX_SOURCE_SEC, MIN_SOURCE_SEC } from "../lib/clipper/settings-core";
import { saveConfig } from "../lib/settings";

const NEW = ["outlly-vs-publer", "outlly-vs-opusclip"];
const hadAppUrl = process.env.APP_URL;
const words = (slug: string) => {
  const p = compareBySlug(slug)!;
  return [p.title, p.description, p.lead, ...p.answer, ...p.pickThem, ...p.pickOutlly, ...p.faq.flatMap((f) => [f.q, f.a])].join(" ");
};
const text = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const render = async (slug: string) => renderToStaticMarkup(await ComparePage({ params: Promise.resolve({ slug }) }));
const clip = (feature: string) => CLIP_ROWS.find((r) => r.feature === feature)!;

beforeAll(async () => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  await saveConfig("landing", { pages: { versus: true } });
});
afterAll(() => {
  if (hadAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = hadAppUrl;
});

describe("R1369 the two new pages exist", () => {
  test("slugs, competitors, row sets", () => {
    for (const slug of NEW) expect(compareBySlug(slug)).toBeDefined();
    expect(PAGE_ONLY_COMPETITORS.map((c) => c.id)).toEqual(["publer", "opusclip"]);
    expect(competitorOf(compareBySlug("outlly-vs-publer")!).name).toBe("Publer");
    expect(competitorOf(compareBySlug("outlly-vs-opusclip")!).name).toBe("OpusClip");
    expect(rowSetOf("publer").rows).toBe(ROWS);
    expect(rowSetOf("opusclip").rows).toBe(CLIP_ROWS);
    expect(rowSetOf("buffer").rows).toBe(ROWS);
    for (const c of PAGE_ONLY_COMPETITORS) {
      expect(c.lastVerified).toBe("2026-12-04");
      expect(c.sources.length).toBeGreaterThanOrEqual(2);
      for (const s of c.sources) expect(s.url).toMatch(/^https:\/\/(publer\.com|www\.opus\.pro|help\.opus\.pro)(\/|$)/);
    }
    expect(compareUpdated()).toBe("2026-12-04");
  });

  test("the landing table keeps its four columns", () => {
    expect(COMPETITORS.map((c) => c.id)).toEqual(["buffer", "metricool", "later", "hootsuite"]);
    expect(LANDING_COMPETITORS.map((c) => c.id)).toEqual(COMPETITORS.map((c) => c.id) as never);
  });

  test("sitemap and llms.txt list both pages", async () => {
    const urls = (await sitemap()).map((e) => e.url.replace(/^https?:\/\/[^/]+/, ""));
    for (const slug of NEW) expect(urls).toContain(`/compare/${slug}`);
    const t = llmsText("https://www.outlly.com");
    for (const slug of NEW) expect(t.split(`(https://www.outlly.com/compare/${slug})`).length).toBe(2);
    expect(await pageMeta({ params: Promise.resolve({ slug: "outlly-vs-opusclip" }) })).toMatchObject({ title: { absolute: "OpusClip alternative for short video: Outlly vs OpusClip" }, alternates: { canonical: "/compare/outlly-vs-opusclip" }, robots: { index: true, follow: true } });
  });
});

describe("R1369 the row sets are complete", () => {
  test("Publer has a cell on every publishing row", () => {
    for (const r of ROWS) expect([r.feature, !!r.cells.publer?.value]).toEqual([r.feature, true]);
    expect(compareGroups("publer").flatMap((g) => g.rows).length).toBe(15); // R1374: + "Publishes to Threads, Facebook and LinkedIn"
  });

  test("OpusClip has its own rows, every cell filled on both sides, grouped, and no price row", () => {
    expect(CLIP_ROW_GROUPS.reduce((n, g) => n + g.rows, 0)).toBe(CLIP_ROWS.length);
    expect(CLIP_ROWS.length).toBe(13); // R1374: + "Publishes to Threads, Facebook and LinkedIn"
    for (const r of CLIP_ROWS) {
      expect(Object.keys(r.cells)).toEqual(["opusclip"]);
      expect(r.outly.note?.length ?? 0).toBeGreaterThan(10);
      expect(r.cells.opusclip.note?.length ?? 0).toBeGreaterThan(10);
      expect(r.feature).not.toMatch(/price|cost/i);
      expect(`${r.outly.note} ${r.cells.opusclip.note}`).not.toMatch(/[$€£₹]\s?\d|\/mo\b|per month/i);
    }
    expect(compareGroups("opusclip").map((g) => [g.label, g.rows.length])).toEqual(CLIP_ROW_GROUPS.map((g) => [g.label, g.rows]));
    for (const r of ROWS) expect(r.cells.opusclip).toBeUndefined();
  });

  test("the counts", () => {
    const t = (id: string) => (({ same, them, outlly, unverified, total }) => [total, same.length, them.length, outlly.length, unverified.length])(tally(id));
    expect(t("publer")).toEqual([15, 9, 3, 1, 2]); // R1469: Threads, Facebook and LinkedIn row is Partly for Outlly
    expect(t("opusclip")).toEqual([13, 3, 3, 3, 4]);
    expect(tally("opusclip").unverified.map((r) => r.feature)).toEqual(["Publishes to X", "Publishes to Threads, Facebook and LinkedIn", "Comment inbox", "Clip analytics"]);
    expect(tally("publer").unverified.map((r) => r.feature)).toEqual(["Per-destination status and single-destination retry", "Unified inbox and comment replies"]);
    expect(tallySentence(compareBySlug("outlly-vs-opusclip")!)).toBe("Of the thirteen rows below, Outlly and OpusClip give the same answer on three. OpusClip does more on three and Outlly does more on three. Four rows could not be confirmed on OpusClip's public pages, so they count for neither.");
  });
});

describe("R1369 Outlly's clipping column is the code", () => {
  test("numbers come from lib/clipper/settings-core", () => {
    expect(clip("Long-video import (file, URL)").outly).toEqual({ value: "partial", note: `An uploaded file only, ${MIN_SOURCE_SEC} seconds to ${MAX_SOURCE_SEC / 3600} hours long and up to ${MAX_SOURCE_BYTES / 1024 ** 3} GB. No import from a link.` });
    // R1508: a clip is 45 to 55 s, so a source shorter than 45 s has nothing to cut (it was 20 s).
    expect(clip("Long-video import (file, URL)").outly.note).toContain("45 seconds to 2 hours long and up to 2 GB");
    expect(clip("AI clip finding from a long video").outly.note).toContain(`up to ${CANDIDATES_MAX} moments, each with the reason it was picked`);
    expect(clip("Virality score").outly.value).toBe("no");
    expect(clip("Publishes to X").outly.value).toBe("partial");
    expect(clip("Comment inbox").outly.note).toContain("Direct messages for Instagram only");
    expect(clip("Clip analytics").outly.note).toContain("none for X");
    expect(clip("Free plan").outly.note).toContain("Clips made on Outlly's servers and X are on paid plans.");
  });
});

describe("R1369 the words", () => {
  test("rules shared with the first four pages", () => {
    for (const slug of NEW) {
      const p = compareBySlug(slug)!;
      const name = competitorOf(p).name;
      const all = words(slug);
      expect(p.title).toBe(`${name} alternative for short video: Outlly vs ${name}`);
      expect(p.title.length).toBeLessThanOrEqual(65);
      expect(p.description.length).toBeGreaterThanOrEqual(50);
      expect(p.description.length).toBeLessThanOrEqual(160);
      expect(p.searches).toContain(`${p.id} alternative`);
      expect(all).not.toMatch(/[\u2013\u2014]/);
      expect(all).not.toMatch(/[$€£₹]\s?\d|\d\s?(USD|EUR|INR)\b|per month\b/i);
      expect(all).not.toMatch(/\b(best|leading|number one|#1|unlike any|cheaper|cheapest)\b/i);
      // R1374: Threads, Facebook and LinkedIn are open (owner, 12-04); TikTok still waits on TikTok's approval.
      expect(all).not.toMatch(/Outlly (publishes|posts|connects) to TikTok/i);
      expect(all).toMatch(/X is on (Outlly's|its) paid plans/);
      expect(all).toMatch(/direct messages for Instagram only|Instagram direct messages next to them/);
      expect(all).not.toMatch(/sign up|signing up|pricing section/i);
    }
  });

  test("Publer: where it does more is said plainly", () => {
    const all = words("outlly-vs-publer");
    for (const s of ["bulk CSV scheduling", "recycles posts", "link in bio page", "Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app."]) expect(all).toContain(s);
    expect(all).toContain("Publer's public pages do not say how it handles this.");
    expect(all).toContain("Publer's pricing and feature pages list no inbox, so we could not confirm one.");
    expect(all).not.toMatch(/Publer (has|offers) no inbox|Publer does not have an inbox/i);
  });

  test("OpusClip: where it does more is said plainly, and nothing claims Outlly clips better", () => {
    const all = words("outlly-vs-opusclip");
    for (const s of ["imports from a link", "virality score", "animated captions", "B-roll", "TikTok"]) expect(all).toContain(s);
    expect(all).toContain("Outlly gives each moment a stated reason, and no score.");
    expect(all).not.toMatch(/Outlly('s)? (has|gives|shows) (a )?virality/i);
    expect(all).not.toMatch(/better clips|clips better|more accurate|smarter/i);
    expect(all).toContain("OpusClip's pricing and help pages list no comment inbox, so we could not confirm one.");
    expect(all).toMatch(/free plan covers any three platforms except X/);
  });
});

describe("R1369 Hootsuite's inbox", () => {
  test("Partly, from the Standard plan up, and the page says so", () => {
    const r = ROWS.find((x) => x.feature === "Unified inbox and comment replies")!;
    expect(r.cells.hootsuite.value).toBe("partial");
    expect(r.cells.hootsuite.note).toContain("from the Standard plan up");
    const all = words("outlly-vs-hootsuite");
    expect(all).toContain("answers messages from one inbox from its Standard plan up");
    expect(all).not.toMatch(/inbox on every plan/);
  });
});

describe("R1369 the pages as HTML", () => {
  test("every row renders, an unknown cell reads Unverified and never No, extras present", async () => {
    for (const slug of NEW) {
      const p = compareBySlug(slug)!;
      const c = competitorOf(p);
      const html = await render(slug);
      const body = text(html);
      const rows = rowSetOf(p.id).rows;
      expect(html.match(/<h1/g)?.length).toBe(1);
      expect(html.match(/<h4/g)?.length).toBe(rows.length);
      expect(body).toContain(tallySentence(p));
      const cards = html.split(/<li class="rounded-\[1\.25rem\] border border-border bg-card p-5">/).slice(1);
      expect(cards.length).toBe(rows.length);
      cards.forEach((card, i) => {
        const r = rows[i];
        expect(card).toContain(`>${r.feature.replace(/&/g, "&amp;")}</h4>`);
        const [, us, them] = card.split("<dd");
        expect([r.feature, us.includes(`>${CELL_LABEL[r.outly.value]}</span>`)]).toEqual([r.feature, true]);
        const cell = r.cells[p.id];
        expect([r.feature, them.includes(`>${CELL_LABEL[cell.value]}</span>`)]).toEqual([r.feature, true]);
        if (cell.value === "unknown") {
          expect(them).toContain(">Unverified</span>");
          expect(them).not.toContain(">No</span>");
        }
      });
      for (const s of c.sources) expect(html).toContain(`<a href="${s.url}" rel="nofollow noopener noreferrer" target="_blank">${s.label}</a>`);
      expect(body).toContain(`read on ${longDate("2026-12-04")}`);
      expect(body).toContain(`Outlly is not affiliated with ${c.name}.`);
      expect(body.split(" ").length).toBeGreaterThanOrEqual(600);
      expect(body).not.toMatch(/[\u2013\u2014]/);
      const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
      expect(ld.map((d) => d["@type"])).toEqual(["FAQPage", "BreadcrumbList"]);
      expect(ld[0].mainEntity.map((q: { name: string }) => q.name)).toEqual(compareFaq(p).map((f) => f.q));
      expect(ld[1].itemListElement.map((i: { item: string }) => i.item)).toEqual([`${process.env.APP_URL}/compare`, `${process.env.APP_URL}/compare/${slug}`]);
      for (const o of COMPARE_PAGES.filter((o) => o.slug !== slug)) expect(html).toContain(`href="/compare/${o.slug}"`);
    }
  });
});
