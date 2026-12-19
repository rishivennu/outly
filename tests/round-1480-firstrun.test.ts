/**
 * R1480 first run: Home holds the plan pitch until setup is done or a post went out, Pip and "one platform is
 * enough" are said up front, Content says where posts live, the reply claim matches Agent Autopilot, the team
 * invite can go out on WhatsApp, and the weekly report says why it was sent.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EXPLORE } from "../components/onboarding/steps/ExploreStep";
import { GUIDES } from "../components/onboarding/guides";
import { LIMITATIONS } from "../lib/marketing/product";
import { PRODUCT_PAGES } from "../lib/marketing/product-pages";
import { DEFAULT_SETTINGS } from "../lib/agent/settings-core";
import { MODE_COPY } from "../components/agent/agent-core";
import { inviteShareUrl } from "../components/settings/TeamCard";
import { htmlToText } from "../lib/email/text";
import type { WeeklyStats } from "../lib/reports/weekly-core";

const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8").replace(/\r\n/g, "\n");
const LONG_DASH = /[\u2013\u2014]/;

let templates: typeof import("../lib/email").templates;
beforeAll(async () => {
  process.env.APP_URL = "https://outlly.test/";
  templates = (await import("../lib/email")).templates;
}, 60_000);

describe("R1480 Home first run", () => {
  const s = read("app/(studio)/home/page.tsx");
  test("the pitch waits for a finished setup or a first post, and shows when setup could not be read", () => {
    expect(s).toContain("const pitchReady = (onboarding: { finished: boolean } | null, published: number) => !onboarding || onboarding.finished || published > 0;");
    const pitchReady = (onboarding: { finished: boolean } | null, published: number) => !onboarding || onboarding.finished || published > 0;
    expect(pitchReady({ finished: false }, 0)).toBe(false);
    expect(pitchReady({ finished: true }, 0)).toBe(true);
    expect(pitchReady({ finished: false }, 1)).toBe(true);
    expect(pitchReady(null, 0)).toBe(true);
  });
  test("both the pulse and the classic views gate the founding and the subscribe pitch", () => {
    expect(s.match(/\{pitchReady\(onboarding, published\) && \(promo \? \(\n\s*<FoundingWelcome promo=\{promo\} trial=\{promoTrial\(founding, welcome\)\} \/>/g)?.length).toBe(2);
    expect(s.match(/<WelcomeSubscribe /g)?.length).toBe(2);
    expect(s).toContain('db.post.count({ where: { userId: user.id, status: { in: ["published", "partial"] } } }),\n  ]);\n  const tCards');
    expect(s.indexOf("<SetupChecklist")).toBeLessThan(s.indexOf("pitchReady(onboarding, published) &&"));
  });
});

describe("R1480 Pip and connecting", () => {
  test("the create step introduces Pip with only what the composer does", () => {
    const line = EXPLORE.create.points.find((p) => p.text.startsWith("Pip"));
    expect(line?.text).toBe("Pip writes a caption for each platform. You accept or skip every suggestion.");
    expect(read("components/create/Assistant.tsx")).toContain("Accept, edit or skip them on its card.");
  });
  test("the accounts guide says one platform is enough", () => {
    expect(GUIDES["/accounts"].intro).toBe("Connect the platforms you post to. One is enough to start.");
  });
});

describe("R1480 Content says where posts live", () => {
  test("one line under the title, sized for a phone", () => {
    const s = read("components/content/ContentLibrary.tsx");
    expect(s).toContain("Drafts, scheduled and published posts all live here. Scheduled ones also show on the Calendar.");
    // R1504: the line sits left under the compact heading, no longer centred. R1531: not in the Home Screen app.
    expect(s).toMatch(/<p data-content-where className="[^"]*max-w-xl text-sm text-muted-foreground pwa:hidden">/);
  });
});

describe("R1480 the reply claim matches Agent Autopilot", () => {
  test("no public line says Outlly never replies on its own", () => {
    const text = JSON.stringify({ LIMITATIONS, PRODUCT_PAGES });
    expect(text).not.toContain("never posts or replies on its own");
    expect(text).not.toContain("nothing goes out on its own");
    expect(LIMITATIONS).toContain("AI reply drafts wait for you by default. Agent Autopilot is opt-in and only sends simple, low-risk replies with a verified answer; everything else waits for you.");
    expect(LONG_DASH.test(text)).toBe(false);
  });
  test("the copy matches the agent: Suggest is the default, Autopilot sends only simple low-risk replies", () => {
    expect(DEFAULT_SETTINGS.replyMode).toBe("suggest");
    expect(read("prisma/schema.prisma")).toContain('replyMode     String    @default("suggest")');
    expect(MODE_COPY.autopilot.line).toContain("Simple low-risk replies with a verified answer");
    expect(read("components/agent/SettingsSheet.tsx")).toContain("Autopilot is off by default. Publishing and scheduling always wait for your approval.");
  });
});

describe("R1480 team invite on WhatsApp", () => {
  test("the message carries the link and the email it is bound to", () => {
    const u = inviteShareUrl("https://outlly.test/invite/abc?x=1&y=2", "sam@example.com");
    expect(u.startsWith("https://wa.me/?text=")).toBe(true);
    const text = decodeURIComponent(u.slice("https://wa.me/?text=".length));
    expect(text).toBe("Join my team on Outlly. Sign in with sam@example.com to accept: https://outlly.test/invite/abc?x=1&y=2");
    expect(u).not.toContain("&y=");
  });
  test("the card opens it in a new tab with a 44px target, and says which email to use", () => {
    const s = read("components/settings/TeamCard.tsx");
    expect(s).toContain('<a href={inviteShareUrl(link.url, link.email)} target="_blank" rel="noopener noreferrer">');
    expect(s).toContain("Share on WhatsApp<span className=\"sr-only\"> (opens in a new tab)</span>");
    expect(s).toContain("They sign in with {link.email} to join.");
    expect(s).toContain("setLink({ url: r.inviteUrl, email: email.trim().toLowerCase() });");
    expect(read("lib/team/service.ts")).toContain("Sign in with that email to accept it.");
    expect(read("components/ui/button.tsx")).toContain('md: "h-11 px-5 text-sm"');
  });
});

describe("R1480 weekly report says why it came", () => {
  const stats = (over: Partial<WeeklyStats> = {}): WeeklyStats => ({ published: 2, views: 900, likes: 30, comments: 4, byPlatform: [], top: null, upcoming: 0, ...over });
  const REASON = "You get this because your Outlly account has scheduled or published posts and the weekly report is on.";
  test("in the HTML and the text part, for a busy and a quiet week", () => {
    for (const s of [stats(), stats({ published: 0, views: 0, likes: 0, comments: 0 })]) {
      const html = templates.weeklyReport({ name: "Sam", stats: s, url: "https://outlly.test/analytics", settingsUrl: "https://outlly.test/settings" });
      expect(html).toContain(REASON);
      expect(html).toContain('href="https://outlly.test/settings"');
      const text = htmlToText(html);
      expect(text).toContain(REASON);
      expect(text).toContain("or unsubscribe below.");
      expect(LONG_DASH.test(text)).toBe(false);
    }
  });
  test("the reason matches the send rule: weekly report on and a post that is not a draft", () => {
    const w = read("lib/reports/weekly.ts");
    expect(w).toContain('weeklyReport: true, OR: [');
    expect(w).toContain('posts: { some: { status: { not: "draft" } } }');
  });
});
