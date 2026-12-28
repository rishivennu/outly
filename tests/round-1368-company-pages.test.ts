/*
 * R1368: the company pages, /pricing, /integrations and /about.
 *
 * What is held here:
 *  1. Metadata: a title of 56 characters or fewer with the brand, a description of 110 to 160, the canonical path,
 *     and one h1 on the rendered page.
 *  2. /integrations groups the platforms from the live list (Supported, then Rolling out, then Not open yet), and a
 *     platform that is not supported shows its status note and no "what it publishes" detail.
 *  3. /pricing reuses the home page's pricing section, builds its table and questions from the live plan rows, and
 *     survives a database failure: the section and the table give way to a note, the questions stay.
 *  4. No price and no plan limit is typed in the three page files, and the copy avoids the words the brief rules out.
 *  5. /about says the entity definition word for word.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { Metadata } from "next";
import type { Platform } from "../lib/domain";
import * as realPlans from "../lib/billing/plans";
import * as realProduct from "../lib/marketing/product";
import * as realRegistry from "../lib/social/registry";

const g = globalThis as unknown as { __r1368live?: Platform[]; __r1368confirmed?: Platform[]; __r1368broken?: boolean };

// headers() needs a Next request; the pricing section reads the visitor's country from it.
let jar: Record<string, string> = {};
let waitlist = false;
let statusUnavailable = false;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: (key: string) => key in jar ? { value: jar[key] } : undefined }),
  headers: async () => new Headers(),
}));
mock.module("../lib/site", () => ({ siteStatus: async () => {
  if (statusUnavailable) throw new Error("database down");
  return { waitlist };
} }));

// The pricing cards' buttons use the app router, which only exists inside Next.
const realNav = require("next/navigation");
const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
mock.module("next/navigation", () => ({ ...realNav, useRouter: () => router, usePathname: () => "/pricing", useSearchParams: () => new URLSearchParams() }));

const realLiveNow = realRegistry.liveNow;
mock.module("../lib/social/registry", () => ({ ...realRegistry, liveNow: async () => g.__r1368live ?? realLiveNow() }));

const realStatus = realProduct.integrationStatus;
const realLine = realProduct.platformsLine;
const realAvailability = realProduct.platformAvailability;
const INTEGRATIONS = realProduct.INTEGRATIONS;
const STATUS_NOTE = realProduct.INTEGRATION_STATUS_NOTE;
const ENTITY_DEFINITION = realProduct.ENTITY_DEFINITION;
const PRODUCT_QA = realProduct.PRODUCT_QA;
const AUDIENCES = realProduct.AUDIENCES;
const PILLARS = realProduct.PILLARS;
mock.module("../lib/marketing/product", () => ({
  ...realProduct,
  integrationStatus: (p: Platform, live: readonly Platform[], c?: readonly Platform[]) => realStatus(p, live, c ?? g.__r1368confirmed ?? []),
  platformsLine: (live: readonly Platform[], c?: readonly Platform[]) => realLine(live, c ?? g.__r1368confirmed ?? []),
  platformAvailability: (p: Platform, live: readonly Platform[], c?: readonly Platform[]) => realAvailability(p, live, c ?? g.__r1368confirmed ?? []),
}));

const realList = realPlans.listPlans;
const realCopy = realPlans.copyPlans;
mock.module("../lib/billing/plans", () => ({
  ...realPlans,
  listPlans: async (o?: { includeHidden?: boolean }) => {
    if (g.__r1368broken) throw new Error("database down");
    return realList(o);
  },
  copyPlans: async () => (g.__r1368broken ? [] : realCopy()),
}));

type Page = { default: () => unknown; metadata: Metadata };
let pricing: Page, integrations: Page, about: Page;

beforeAll(async () => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  pricing = (await import("../app/(marketing)/pricing/page")) as unknown as Page;
  integrations = (await import("../app/(marketing)/integrations/page")) as unknown as Page;
  about = (await import("../app/(marketing)/about/page")) as unknown as Page;
}, 60_000);

const FILES = ["app/(marketing)/pricing/page.tsx", "app/(marketing)/integrations/page.tsx", "app/(marketing)/about/page.tsx"];
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const render = async (p: Page) => renderToStaticMarkup((await p.default()) as React.ReactElement);
const text = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const ld = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
const types = (html: string) => ld(html).map((d) => d["@type"]);
/** The groups on /integrations in page order, each with the platforms in it. */
const groupsOf = (html: string) =>
  [...html.matchAll(/data-group="([a-z-]+)"[\s\S]*?<\/ul>/g)].map((m) => ({ status: m[1], ids: [...m[0].matchAll(/<li id="([a-z]+)"/g)].map((x) => x[1]) }));
const inOrder = (ids: string[]) => [...ids].sort((a, b) => INTEGRATIONS.findIndex((i) => i.platform === a) - INTEGRATIONS.findIndex((i) => i.platform === b));

const fullTitle = (m: Metadata) => {
  const t = m.title as string | { absolute: string };
  return typeof t === "string" ? `${t} · Outlly` : t.absolute;
};

describe("R1368 company pages: metadata", () => {
  test("each page: title of 56 or fewer naming Outlly, description of 110 to 160, its canonical path, one h1", async () => {
    g.__r1368live = ["instagram", "youtube", "x"];
    for (const [p, path] of [[pricing, "/pricing"], [integrations, "/integrations"], [about, "/about"]] as const) {
      const m = p.metadata;
      const title = fullTitle(m);
      expect(title.length).toBeLessThanOrEqual(56);
      expect(title).toContain("Outlly");
      expect(title).not.toContain("Outlly · Outlly");
      expect((m.description ?? "").length).toBeGreaterThanOrEqual(110);
      expect((m.description ?? "").length).toBeLessThanOrEqual(160);
      expect(m.alternates?.canonical).toBe(path);
      const html = await render(p);
      expect(html.match(/<h1/g)?.length).toBe(1);
    }
  });

  test("the pricing and integrations pages are rendered per request; /about is static", () => {
    expect(read(FILES[0])).toContain('export const dynamic = "force-dynamic"');
    expect(read(FILES[1])).toContain('export const dynamic = "force-dynamic"');
    expect(read(FILES[2])).not.toContain("force-dynamic");
    expect(read(FILES[2])).not.toMatch(/lib\/(settings|billing\/plans|social\/registry|db)/);
  });
});

describe("R1368 /integrations: grouped from the live list", () => {
  test("core only: the three core platforms are Supported, every other one is Not open yet", async () => {
    g.__r1368live = ["instagram", "youtube", "x"];
    g.__r1368confirmed = [];
    expect(groupsOf(await render(integrations))).toEqual([
      { status: "supported", ids: ["instagram", "youtube", "x"] },
      { status: "not-open", ids: inOrder(["tiktok", "threads", "facebook", "linkedin"]) },
    ]);
  });

  test("core plus two extras with keys saved: those two are Rolling out, between Supported and Not open yet", async () => {
    g.__r1368live = ["instagram", "youtube", "x", "tiktok", "linkedin"];
    g.__r1368confirmed = [];
    expect(groupsOf(await render(integrations))).toEqual([
      { status: "supported", ids: ["instagram", "youtube", "x"] },
      { status: "rolling-out", ids: inOrder(["tiktok", "linkedin"]) },
      { status: "not-open", ids: inOrder(["threads", "facebook"]) },
    ]);
  });

  test("an extra the owner confirmed joins Supported; one still unconfirmed stays Rolling out", async () => {
    g.__r1368live = ["instagram", "youtube", "x", "tiktok", "threads"];
    g.__r1368confirmed = ["threads"];
    try {
      expect(groupsOf(await render(integrations))).toEqual([
        { status: "supported", ids: inOrder(["instagram", "youtube", "x", "threads"]) },
        { status: "rolling-out", ids: ["tiktok"] },
        { status: "not-open", ids: inOrder(["facebook", "linkedin"]) },
      ]);
    } finally {
      g.__r1368confirmed = [];
    }
  });

  test("a platform that is not supported shows its status note and nothing that reads as available", async () => {
    g.__r1368live = ["instagram", "youtube", "x", "tiktok"];
    const html = await render(integrations);
    const card = (id: string) => text(html.match(new RegExp(`<li id="${id}"[\\s\\S]*?</li>`))![0]);
    for (const id of ["tiktok", "threads"]) {
      expect(card(id)).not.toContain("Publishes");
      expect(card(id)).not.toContain("How you connect");
    }
    // R1469: the label is "Waiting for approval" and the card gives the platform's own reason (PLATFORM_NOTE).
    expect(card("tiktok")).toContain("Waiting for approval");
    expect(card("tiktok")).toContain(realProduct.PLATFORM_NOTE.tiktok!);
    expect(card("threads")).toContain(STATUS_NOTE["not-open"]); // R1599: no Meta reason left in PLATFORM_NOTE
    expect(card("facebook")).not.toContain(STATUS_NOTE.supported);
    for (const k of ["Supported", "Publishes", "You need", "How you connect", "Comments in the inbox", "Analytics", "Business or Creator"]) expect(card("instagram")).toContain(k);
    expect(card("x")).toContain("paid Outlly plan");
  });

  test("the first question answers from the live list, the connection facts are there, and the data is WebPage, BreadcrumbList, FAQPage", async () => {
    g.__r1368live = ["instagram", "youtube", "x", "tiktok"];
    const html = await render(integrations);
    const body = text(html);
    expect(body).toContain(realLine(g.__r1368live, []));
    for (const k of ["official API", "AES-256-GCM", "Connected accounts", "never sent to your browser"]) expect(body).toContain(k);
    expect(types(html)).toEqual(["WebPage", "BreadcrumbList", "FAQPage"]);
    const faq = ld(html)[2] as { mainEntity: { name: string }[] };
    for (const q of faq.mainEntity) expect(body).toContain(q.name);
  });
});

describe("R1368 /pricing: the home page's section plus the live table", () => {
  test("renders the pricing section, a limits row per plan from planLimits, the extras from the rows, and the structured data", async () => {
    g.__r1368broken = false;
    const plans = await realCopy();
    expect(plans.length).toBeGreaterThan(0);
    const html = await render(pricing);
    const body = text(html);
    expect(html).toContain('id="pricing"');
    expect(body).toContain("What each plan includes");
    const { planLimits, clipsOn } = await import("../lib/marketing/plan-copy");
    for (const p of plans) {
      expect(body).toContain(p.name);
      for (const l of planLimits(p, clipsOn(plans))) if (!l.startsWith("unlimited")) expect(body).toContain(l);
    }
    expect(text(html.replace(/<section id="pricing"[\s\S]*?<\/section>/, " "))).not.toMatch(/\bunlimited\b/i);
    expect(types(html)).toEqual(["WebPage", "BreadcrumbList", "FAQPage", "SoftwareApplication"]);
    const faq = ld(html)[2] as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
    expect(faq.mainEntity.map((q) => q.name)).toEqual(expect.arrayContaining(["Is there a free plan?", "Can I post to X on a paid plan?", "Can I get a refund?", "Can I pay yearly?", "What happens when I reach a limit?"]));
    for (const q of faq.mainEntity) expect(body).toContain(q.acceptedAnswer.text);
  });

  test("a database failure keeps the page up: a note instead of the cards, no table, no offers, the questions without numbers", async () => {
    g.__r1368broken = true;
    try {
      const html = await render(pricing);
      const body = text(html);
      expect(html).not.toContain('id="pricing"');
      expect(body).toContain("The plans could not be loaded just now");
      expect(body).not.toContain("What each plan includes");
      expect(types(html)).toEqual(["WebPage", "BreadcrumbList", "FAQPage"]);
      const faq = ld(html)[2] as { mainEntity: { acceptedAnswer: { text: string } }[] };
      for (const q of faq.mainEntity) expect(q.acceptedAnswer.text.replace(/\b30 days\b/, "")).not.toMatch(/\d/);
    } finally {
      g.__r1368broken = false;
    }
  });
});

describe("/pricing calls to action are correct in the first HTML", () => {
  test("invite-only visitors see the waitlist, not sign-up or checkout", async () => {
    waitlist = true;
    try {
      const html = await render(pricing);
      expect(text(html)).toContain("New accounts are invite-only.");
      expect(text(html)).toContain("Compare plans");
      const joinLinks = [...html.matchAll(/<a\b[^>]*\bhref="\/#join"[^>]*>([\s\S]*?)<\/a>/g)];
      expect(joinLinks.length).toBeGreaterThan(1);
      expect(joinLinks.every(([, label]) => label.includes('<span class="sr-only">Join the waitlist</span>'))).toBe(true);
      expect(html).toContain('href="/login"');
      expect(html).not.toMatch(/href="\/(signup|billing)\b/);
      expect(text(html)).not.toContain("30-day money-back guarantee");
      expect(text(html)).not.toMatch(/Start free|Start on the free plan/);
    } finally { waitlist = false; }
  });

  test("open signup retains its sign-up and checkout links even with an old waitlist hint", async () => {
    jar = { outlly_wl: "1" };
    try {
      const html = await render(pricing);
      expect(text(html)).toContain("Start on the free plan");
      expect(html).not.toContain('href="/#join"');
      expect(html.match(/href="\/signup"/g)?.length).toBeGreaterThan(1);
      expect(html).toContain('href="/billing?plan=');
      expect(text(html)).toContain("30-day money-back guarantee");
    } finally { jar = {}; }
  });

  test("members retain their dashboard and paid plan links while sign-up is invite-only", async () => {
    waitlist = true;
    jar = { outlly_in: "1" };
    try {
      const html = await render(pricing);
      expect(text(html)).toContain("Manage your plan");
      expect(html).toContain('href="/home"');
      expect(html).toContain('href="/billing?plan=');
      expect(html).toContain('href="/billing"');
      expect(html).not.toMatch(/href="(?:\/#join|\/signup)"/);
    } finally { jar = {}; waitlist = false; }
  });

  test("when status and pricing cannot load, the existing waitlist hint still works", async () => {
    statusUnavailable = true;
    g.__r1368broken = true;
    jar = { outlly_wl: "1" };
    try {
      const html = await render(pricing);
      expect(text(html)).toContain("The plans could not be loaded just now");
      expect(html).toContain('href="/#join"');
      expect(html).not.toContain('href="/signup"');
    } finally { jar = {}; statusUnavailable = false; g.__r1368broken = false; }
  });
});

describe("R1368 copy rules", () => {
  test("no price or plan limit is typed in the three page files", () => {
    for (const f of FILES) {
      const src = read(f)
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/^\s*\/\/.*$/gm, " ")
        .replace(/className=(\{`[^`]*`\}|"[^"]*")/g, " ")
        .replace(/const CTA = "[^"]*";/, " ")
        .replace(/<\/?h\d/g, "<h");
      expect(src).not.toMatch(/(₹|\$|Rs\.?|INR|USD)\s?\d/);
      expect(src).not.toMatch(/\d+\s?(posts|minutes|GB|MB|seats|days|AI requests|videos)\b/);
      for (const n of new Set(src.match(/\d+/g) ?? [])) expect(["0", "1", "2", "18", "36", "256"]).toContain(n);
    }
  });

  test("the pages avoid the words the brief rules out", async () => {
    g.__r1368live = ["instagram", "youtube", "x"];
    g.__r1368broken = false;
    // The cards' own text is the admin's (Admin > Pricing), so the pricing check reads everything around them.
    const pricingHtml = (await render(pricing)).replace(/<section id="pricing"[\s\S]*?<\/section>/, " ");
    const bodies = [text(pricingHtml), text(await render(integrations)), text(await render(about))];
    // "multiple workspaces" and "shared media library" left this list in R1373, when both were built.
    const banned = [/cheapest/i, /#1\b/, /\bunlimited\b/i, /\u2014|\u2013/, /AI video editor/i, /trained on your voice/i, /watches your whole video/i, /Play Store/i, /testimonial/i, /\bbest (tool|platform|app|choice|scheduler)\b/i];
    for (const b of bodies) for (const re of banned) expect(b).not.toMatch(re);
    const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const f of FILES) expect(code(f)).not.toMatch(/\bbest\b|\bDMs?\b/i);
    // The page files name no extra platform themselves (their status comes from lib/marketing/product.ts); the one
    // Facebook mention says Instagram needs no Facebook Page.
    for (const f of FILES) expect(read(f)).not.toMatch(/TikTok|Threads|LinkedIn|Facebook(?! Page needed)/);
  });

  test("/about uses the entity definition unchanged, with AboutPage, BreadcrumbList and FAQPage from PRODUCT_QA", async () => {
    const src = read(FILES[2]);
    expect(src).toContain("{ENTITY_DEFINITION}");
    expect(src).not.toContain(ENTITY_DEFINITION.slice(0, 40));
    const html = await render(about);
    expect(text(html)).toContain(ENTITY_DEFINITION);
    expect(types(html)).toEqual(["AboutPage", "BreadcrumbList", "FAQPage"]);
    const faq = ld(html)[2] as { mainEntity: { name: string }[] };
    expect(faq.mainEntity.map((q) => q.name)).toEqual(PRODUCT_QA.map((q) => q.q));
    for (const a of AUDIENCES) expect(html).toContain(`href="${a.path}"`);
    for (const p of PILLARS) expect(html).toContain(`href="${p.path}"`);
    expect(html).toContain('href="/contact"');
  });
});
