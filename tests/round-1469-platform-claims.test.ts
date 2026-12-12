/*
 * R1469: the public platform claims follow the providers' own review status, from one registry.
 *  1. The rule: Instagram, YouTube, X and LinkedIn (personal profile) are Supported. Threads and Facebook publish but
 *     Meta's reviews are open, so they read "Access may be limited", never Supported. TikTok waits for approval.
 *     LinkedIn company Pages are never promised unconditionally.
 *  2. One helper (platformAvailability) answers every surface: /integrations, /llms-full.txt and the account picker.
 *  3. The cards say what the composer really sends (lib/formats.ts), not "video only".
 *  4. No public copy owned by this round calls Threads or Facebook open to every account or counts six destinations.
 *  5. Without provider keys (local SQLite) the page still renders: the core three, the rest Not open yet.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { Platform } from "../lib/domain";
import * as realRegistry from "../lib/social/registry";

const g = globalThis as unknown as { __r1469live?: Platform[] };
mock.module("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
const realLiveNow = realRegistry.liveNow;
mock.module("../lib/social/registry", () => ({ ...realRegistry, liveNow: async () => g.__r1469live ?? realLiveNow() }));

const { PLATFORMS } = await import("../lib/domain");
const product = await import("../lib/marketing/product");
const content = await import("../lib/marketing/content");
const { ROWS, CLIP_ROWS } = await import("../lib/marketing/comparison");
const { llmsFullText, llmsText } = await import("../lib/marketing/llms");
const { supportsFormat, TEXT_PLATFORMS } = await import("../lib/formats");

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const text = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const groupsOf = (html: string) =>
  [...html.matchAll(/data-group="([a-z-]+)"[\s\S]*?<\/ul>/g)].map((m) => ({ status: m[1], ids: [...m[0].matchAll(/<li id="([a-z]+)"/g)].map((x) => x[1]) }));
const ALL7 = PLATFORMS.filter((p) => p !== "bluesky" && p !== "telegram") as Platform[];
const CORE3: Platform[] = ["instagram", "youtube", "x"];

let integrations: { default: () => Promise<unknown> };
beforeAll(async () => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  integrations = (await import("../app/(marketing)/integrations/page")) as unknown as typeof integrations;
}, 60_000);
afterAll(() => {
  delete g.__r1469live;
});
const render = async (live: Platform[]) => {
  g.__r1469live = live;
  return renderToStaticMarkup((await integrations.default()) as React.ReactElement);
};

describe("R1469 the rule", () => {
  test("only LinkedIn is a confirmed extra; Threads and Facebook are limited; TikTok is neither", () => {
    expect([...product.CONFIRMED_EXTRA]).toEqual(["linkedin"]);
    expect([...product.LIMITED_EXTRA]).toEqual(["threads", "facebook"]);
    for (const list of [product.CONFIRMED_EXTRA, product.LIMITED_EXTRA]) expect(list).not.toContain("tiktok");
  });

  test("with every key saved: four supported, two limited, TikTok waiting; keys alone never mean supported", () => {
    const status = Object.fromEntries(ALL7.map((p) => [p, product.integrationStatus(p, ALL7)]));
    expect(status).toEqual({ instagram: "supported", youtube: "supported", x: "supported", linkedin: "supported", threads: "limited", facebook: "limited", tiktok: "rolling-out" });
    expect(product.publicLive(ALL7)).toEqual(["instagram", "youtube", "x", "linkedin"]);
    for (const p of ["threads", "facebook", "linkedin", "tiktok"] as Platform[]) expect([p, product.integrationStatus(p, CORE3)]).toEqual([p, "not-open"]);
  });

  test("platformAvailability gives one status, label and reason per platform, with no ids or dates", () => {
    expect(product.platformAvailability("threads", ALL7)).toEqual({ status: "limited", label: "Access may be limited", note: product.PLATFORM_NOTE.threads! });
    expect(product.platformAvailability("facebook", ALL7).label).toBe("Access may be limited");
    expect(product.platformAvailability("tiktok", ALL7)).toEqual({ status: "rolling-out", label: "Waiting for approval", note: product.PLATFORM_NOTE.tiktok! });
    expect(product.platformAvailability("linkedin", ALL7)).toEqual({ status: "supported", label: "Supported", note: product.INTEGRATION_STATUS_NOTE.supported });
    expect(product.platformAvailability("linkedin", CORE3).status).toBe("not-open");
    const all = JSON.stringify([product.PLATFORM_NOTE, product.INTEGRATION_STATUS_NOTE, product.INTEGRATION_STATUS_LABEL]);
    expect(all).not.toMatch(/\d{4}|\b\d{1,2}[-/]\d{1,2}\b|\b\d{8,}\b|soon|this week|next month/i);
    // a limited platform is never said to be blocked for everyone
    expect(product.INTEGRATION_STATUS_NOTE.limited).toContain("some accounts may not");
    expect(JSON.stringify(product.PLATFORM_NOTE)).not.toMatch(/cannot connect|no account|not available to anyone/i);
  });

  test("the platforms sentence puts each platform in its own group", () => {
    expect(product.platformsLine(ALL7)).toBe(
      "Supported for publishing: Instagram, YouTube, X and LinkedIn. Publishing, but access may be limited while the platform reviews the Outlly app: Threads and Facebook. Waiting for approval (the connection is built; it opens once the platform approves the Outlly app): TikTok.",
    );
    expect(product.platformsLine(CORE3)).toBe("Supported for publishing: Instagram, YouTube and X. Built but not open yet: TikTok, Threads, Facebook and LinkedIn.");
  });

  test("the fixed lists agree with the registry", () => {
    const names = (ps: readonly Platform[]) => product.INTEGRATIONS.filter((i) => ps.includes(i.platform)).map((i) => i.name);
    expect(product.PUBLISH_NAMES).toBe("Instagram, YouTube, X and LinkedIn");
    expect(names(product.publicLive(ALL7)).join(", ").replace(/, (?=[^,]*$)/, " and ")).toBe(product.PUBLISH_NAMES);
    expect(product.CORE_DESTINATIONS).toBe("Instagram Reels, YouTube Shorts, X and LinkedIn");
    expect(product.ACCESS_LIMITED_LINE).toBe("Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app.");
    expect(product.PLATFORMS_SENTENCE).toBe(`Outlly publishes to ${product.CORE_DESTINATIONS}. ${product.ACCESS_LIMITED_LINE} ${product.TIKTOK_PENDING}`);
  });
});

describe("R1469 /integrations", () => {
  test("every key saved: Supported, Access may be limited, Waiting for approval, in that order", async () => {
    const html = await render(ALL7);
    expect(groupsOf(html)).toEqual([
      { status: "supported", ids: ["instagram", "youtube", "x", "linkedin"] },
      { status: "limited", ids: ["threads", "facebook"] },
      { status: "rolling-out", ids: ["tiktok"] },
    ]);
    const card = (id: string) => text(html.match(new RegExp(`<li id="${id}"[\\s\\S]*?</li>`))![0]);
    for (const id of ["threads", "facebook"]) {
      expect(card(id)).toContain("Access may be limited");
      expect(card(id)).toContain("Publishes");
      expect(card(id)).not.toContain(product.INTEGRATION_STATUS_NOTE.supported);
    }
    expect(card("threads")).toContain(product.PLATFORM_NOTE.threads!);
    expect(card("facebook")).toContain(product.PLATFORM_NOTE.facebook!);
    expect(card("tiktok")).toContain("Waiting for approval");
    expect(card("tiktok")).not.toContain("Publishes");
    expect(card("linkedin")).toContain(product.LINKEDIN_PAGES_NOTE);
    expect(card("linkedin")).not.toMatch(/company Pages? (are|is) supported/i);
    const body = text(html);
    expect(body).toContain("Why may access to Threads and Facebook be limited?");
    expect(body).toContain("When will TikTok open?");
    expect(body).not.toMatch(/Rolling out/);
  });

  test("no provider keys (local SQLite): the core three render, the rest are Not open yet", async () => {
    const html = await render(CORE3);
    expect(groupsOf(html)).toEqual([
      { status: "supported", ids: CORE3 },
      { status: "not-open", ids: ["tiktok", "threads", "facebook", "linkedin"] },
    ]);
    expect(text(html)).toContain("When will TikTok, Threads, Facebook and LinkedIn open?");
  });

  test("the cards name what the composer really sends (lib/formats.ts)", () => {
    const by = Object.fromEntries(product.INTEGRATIONS.map((i) => [i.platform, i.destination]));
    for (const p of TEXT_PLATFORMS.filter((x) => ALL7.includes(x))) expect([p, /^Text posts/.test(by[p])]).toEqual([p, true]);
    for (const p of ["x", "threads", "facebook", "linkedin"] as Platform[]) {
      expect([p, supportsFormat(p, "text") && supportsFormat(p, "photo")]).toEqual([p, true]);
      expect([p, /photos/.test(by[p])]).toEqual([p, true]);
    }
    expect(by.x).toContain("up to 4 photos");
    expect(by.facebook).toContain("Reels on a Page");
  });
});

describe("R1469 the words", () => {
  const owned = () =>
    [
      JSON.stringify([product.PRODUCT_FEATURES, product.LIMITATIONS, product.PRODUCT_QA, product.INTEGRATIONS, product.PILLARS]),
      JSON.stringify([content.FEATURES, content.DIFFERENTIATION, content.PLATFORM_PITCH, content.PUBLISH_FAQ_A, content.FINAL_CTA]),
      JSON.stringify([ROWS.map((r) => [r.feature, r.outly]), CLIP_ROWS.map((r) => [r.feature, r.outly])]),
      llmsText("https://www.outlly.com/", { live: ALL7 }),
      llmsFullText("https://www.outlly.com/", { live: ALL7 } as never),
      read("app/(marketing)/integrations/page.tsx"),
    ].join("\n");

  test("nothing says six destinations, or that Threads, Facebook or LinkedIn company Pages are open to everyone", () => {
    const all = owned();
    for (const bad of [
      /\bsix (platforms|destinations|places)\b/i,
      /Six destinations/,
      /X, Threads, Facebook (Pages )?and LinkedIn (are|is) supported/,
      /Supported for publishing: [^.]*(Threads|Facebook)/,
      /company Pages? (are|is) (now )?supported/i,
      /Outlly (publishes|posts|connects) to TikTok/i,
      /Rolling out/,
    ]) expect([String(bad), bad.test(all)]).toEqual([String(bad), false]);
  });

  test("every list that names Threads or Facebook as a destination carries the limited note", () => {
    const f = (id: string) => product.featureById(id)!;
    for (const id of ["photo-captions", "platform-versions", "formats", "text-posts", "publishing"]) {
      const words = JSON.stringify([f(id).plans, f(id).limits]);
      expect([id, /access may be limited|where access allows/i.test(words)]).toEqual([id, true]);
    }
    for (const id of ["threads", "facebook"] as const) expect(content.PLATFORM_PITCH.find((p) => p.id === id)!.needs).toContain("Access may be limited");
    for (const rows of [ROWS, CLIP_ROWS]) {
      const r = rows.find((x) => x.feature === "Publishes to Threads, Facebook and LinkedIn")!;
      expect(r.outly.value).toBe("partial");
      expect(r.outly.note).toMatch(/access (may be limited|allows)/);
    }
    expect(content.PUBLISH_FAQ_A).toContain(`${product.CORE_DESTINATIONS} are supported today. ${product.ACCESS_LIMITED_LINE}`);
    expect(content.PUBLISH_FAQ_A_1374).toContain("X, Threads, Facebook Pages and LinkedIn are supported today.");
  });

  test("/llms-full.txt gives the reason next to a platform that is not open to every account", () => {
    const full = llmsFullText("https://www.outlly.com/", { live: ALL7 } as never);
    expect(full).toContain(`- Threads (Access may be limited. ${product.PLATFORM_NOTE.threads})`);
    expect(full).toContain(`- TikTok (Waiting for approval. ${product.PLATFORM_NOTE.tiktok})`);
    expect(full).toContain("- LinkedIn (Supported)");
  });

  test("the registry stays client-safe: no server import, no keys, no account ids", () => {
    const src = read("lib/marketing/product.ts");
    expect(src).not.toMatch(/^import [^\n]*(server-only|\.\.\/db|\/registry|\/keys|process\.env)/m);
    expect(src).not.toMatch(/\b\d{12,}\b/);
  });
});
