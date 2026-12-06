/** Shared email chrome: brand fonts, preheader, footer, escaping, and that every template renders. */
import { beforeAll, describe, expect, test } from "bun:test";
import type { WeeklyStats } from "../lib/reports/weekly-core";

let templates: typeof import("../lib/email").templates;

beforeAll(async () => {
  process.env.APP_URL = "https://outlly.test/";
  templates = (await import("../lib/email")).templates;
}, 60_000);

const stats = (over: Partial<WeeklyStats> = {}): WeeklyStats => ({
  published: 4,
  views: 12_400,
  likes: 310,
  comments: 42,
  byPlatform: [
    { platform: "instagram", posts: 2, views: 9000 },
    { platform: "youtube", posts: 1, views: 3400 },
  ],
  top: { title: "Cold brew in 60s", platform: "youtube", views: 3400 },
  upcoming: 2,
  ...over,
});

const all = () => ({
  invoice: templates.invoice({ name: "Tej", number: "INV-1", amount: "$19.00", plan: "Pro", url: "https://outlly.test/billing" }),
  ticketOpened: templates.ticketOpened({ name: "Tej", ref: "T-7", subject: "Upload stuck", url: "https://outlly.test/help" }),
  ticketReply: templates.ticketReply({ name: "Tej", ref: "T-7", body: "We fixed it.", status: "resolved" }),
  refund: templates.refund({ name: "Tej", amount: "$19.00", number: "INV-1" }),
  canceled: templates.canceled({ name: "Tej", plan: "Pro", until: "1 Nov 2026", url: "https://outlly.test/billing" }),
  waitlistInvite: templates.waitlistInvite({ url: "https://outlly.test/signup", name: "Tej" }),
  waitlistInviteAnon: templates.waitlistInvite({ url: "https://outlly.test/signup", name: null }),
  backOnline: templates.backOnline({ url: "https://outlly.test" }),
  weeklyReport: templates.weeklyReport({ name: "Tej", stats: stats(), url: "https://outlly.test/analytics", settingsUrl: "https://outlly.test/settings" }),
  weeklyReportQuiet: templates.weeklyReport({
    name: "Tej",
    stats: stats({ published: 0, views: 0, likes: 0, comments: 0, byPlatform: [], top: null, upcoming: 0 }),
    url: "https://outlly.test/analytics",
    settingsUrl: "https://outlly.test/settings",
  }),
  teamInvite: templates.teamInvite({ owner: "Ana", role: "editor", url: "https://outlly.test/invite" }),
  referralReward: templates.referralReward({ name: "Tej", friend: "Ana", plan: "Creator", length: "1 month", starts: "1 Nov 2026", until: "1 Dec 2026", url: "https://outlly.test/settings#referral" }),
  test: templates.test("resend"),
});

describe("email wrapper", () => {
  test("every template renders a complete document with the brand chrome", () => {
    for (const [name, html] of Object.entries(all())) {
      expect(html.startsWith("<!doctype html"), name).toBe(true);
      expect(html.endsWith("</html>"), name).toBe(true);
      expect(html, name).toContain('<meta name="color-scheme" content="light only">');
      expect(html, name).toContain('role="presentation"');
      expect(html, name).toContain("max-width:600px");
      expect(html, name).toContain("/brand/email/daily/logo-dark.png");
      expect(html, name).toContain('alt="Outlly"');
      expect(html, name).toContain("@media only screen and (max-width:600px)");
      expect(html.includes("undefined"), name).toBe(false);
      expect(/[\u2014\u2013]/.test(html), name).toBe(false);
    }
  });

  test("loads both brand fonts and keeps a safe fallback stack inline", () => {
    const html = templates.test("resend");
    // Self-hosted (1058): nothing in an email may load from Google.
    expect(html).toContain('<link rel="stylesheet" href="https://outlly.test/brand/email/fonts/fonts.css">');
    expect(html).toContain("@import url('https://outlly.test/brand/email/fonts/fonts.css');");
    expect(html).not.toMatch(/googleapis|gstatic/);
    expect(html).toContain("'Bricolage Grotesque','Segoe UI',Helvetica,Arial,sans-serif");
    expect(html).toContain("'DM Sans',Helvetica,Arial,sans-serif");
    for (const m of html.matchAll(/font-family:([^;"]+)/g)) {
      expect(m[1]).toContain("Arial,sans-serif");
    }
  });

  test("title is live caps text in the display font, inside the lime card, escaped (R1405: no title image)", () => {
    const html = templates.refund({ name: "Tej", amount: "$1", number: "INV-9" });
    expect(html).not.toContain("/api/email/title");
    expect(html).toMatch(/<h1 class="h1" style="margin:0;font-family:'Bricolage Grotesque'[^"]*text-transform:uppercase;color:#131720[^"]*">Your refund is on its way<\/h1>/);
    expect(html).toContain("font-size:16px;line-height:1.6");
    const inv = templates.teamInvite({ owner: "Ana & Co", role: "editor", url: "https://outlly.test/invite" });
    expect(inv).toContain(">Ana &amp; Co invited you to their workspace</h1>");
    const hindi = templates.teamInvite({ owner: "\u0905\u0928\u093e", role: "editor", url: "https://outlly.test/invite" });
    expect(hindi).toContain(">\u0905\u0928\u093e invited you to their workspace</h1>");
  });

  test("the title route still verifies signatures for emails already in inboxes", async () => {
    const { verifyTitleSig, titleSigInput, SIG_LEN, titleLayout } = await import("../lib/email/title-layout");
    const { hmac } = await import("../lib/crypto");
    const title = "Your refund is on its way";
    const sig = hmac(titleSigInput(title)).slice(0, SIG_LEN);
    expect(await verifyTitleSig(title, sig, process.env.AUTH_SECRET)).toBe(true);
    expect(await verifyTitleSig("Your account is locked, call us", sig, process.env.AUTH_SECRET)).toBe(false);
    expect(await verifyTitleSig(title, sig, undefined)).toBe(false);
    expect(await verifyTitleSig(title, sig.slice(0, 10), process.env.AUTH_SECRET)).toBe(false);
    // The route still lays out old titles: short ones take one line; long ones wrap; text Pacifico lacks is refused.
    expect(titleLayout("We're on it")!.lines).toEqual(["We're on it"]);
    expect(titleLayout("Adding WhatsApp to your account")!.lines.length).toBe(2);
    expect(titleLayout("Hi \u{1F680}")).toBeNull();
  });

  test("hidden preheader defaults to the title and can be overridden", () => {
    const plain = templates.backOnline({ url: "https://outlly.test" });
    expect(plain).toMatch(/<span style="display:none[^"]*mso-hide:all">We're back online<\/span>/);

    const invoice = templates.invoice({ name: "Tej", number: "INV-42", amount: "$19.00", plan: "Pro", url: "https://outlly.test/billing" });
    expect(invoice).toContain(">Invoice INV-42 for Pro</span>");
    const evilInvoice = templates.invoice({ name: "x", number: "<script>", amount: "$1", plan: "<b>", url: "https://outlly.test" });
    expect(evilInvoice).not.toContain("<script>");
    expect(invoice).toContain("Payment received. Thank you!");
  });

  test("bulletproof button is an ink pill with a lime caps label, padding on the cell", () => {
    const html = templates.backOnline({ url: "https://outlly.test/go" });
    expect(html).toContain('<td align="center" bgcolor="#131720" style="background:#131720;border-radius:999px;padding:17px 36px;');
    expect(html).toMatch(/<a href="https:\/\/outlly\.test\/go"[^>]+text-transform:uppercase;color:#aef50a[^>]*>Open Outlly<\/a>/);
  });

  test("daily cast: ink band with the app lockup, lime card with a cast scene, lavender band of cards, no retro art", () => {
    const html = templates.invoice({ name: "Tej", number: "INV-1", amount: "$19.00", plan: "Pro", url: "https://outlly.test/billing" });
    expect(html).toContain("background:#e9ecf1");
    expect(html).toContain('bgcolor="#131720" style="background-color:#131720;background-image:url(\'https://outlly.test/brand/email/daily/band.png\')');
    expect(html).toContain('<img class="logo" src="https://outlly.test/brand/email/daily/logo-dark.png" width="116" height="34" alt="Outlly"');
    expect(html).toContain('class="card" bgcolor="#aef50a" style="background:#aef50a;border:2px solid #131720;border-radius:30px');
    expect(html).toContain('src="https://outlly.test/brand/email/daily/peep-approved.png" width="508" height="293" alt=""');
    expect(html).toContain("text-transform:uppercase;color:#5720b6\">Billing</div>");
    expect(html).toContain("background-image:url('https://outlly.test/brand/email/daily/sky.png')");
    expect(html).toContain("background-image:url('https://outlly.test/brand/email/daily/swash.png')");
    expect(html).toContain(">Your receipt</td>");
    expect(html).toContain("$19.00");
    expect(html).toContain('class="stack"');
    // Security changes: a quiet lavender card and the reviewing figure, never the celebration.
    const sec = templates.security({ name: "Tej", change: "off", url: "https://outlly.test/settings", at: new Date(0) });
    expect(sec).toContain('class="card" bgcolor="#ece2fd"');
    expect(sec).toContain("/brand/email/daily/peep-reviewing.png");
    expect(templates.backOnline({ url: "https://outlly.test" })).not.toContain("daily/sky.png"); // no cards, no band
    for (const [name, h] of Object.entries(all())) {
      expect(/brand\/email\/retro\/|hero-(lime|cream|white)\.png|mark-anim\.gif|\/api\/email\/title/.test(h), name).toBe(false);
      expect(/#f2542d|#23170f|#ffb800|#efe6cf/i.test(h), name).toBe(false);
      expect(/peep-(creator|growing|established|relax|cheers|reviewing|question|approved|working|ended|numbers)\.png/.test(h), name).toBe(true);
    }
  });

  test("footer carries the help line, wordmark, tagline, links, reason line and copyright", () => {
    for (const [name, html] of Object.entries(all())) {
      expect(html, name).toContain("Questions? Just reply. A real person from the team reads every one");
      expect(html, name).toContain('src="https://outlly.test/brand/email/daily/logo-light.png" width="164" height="48" alt="Outlly"');
      expect(html, name).toContain("Create once. Publish everywhere.");
      expect(html, name).toContain('href="https://outlly.test/help"');
      expect(html, name).toContain('href="https://outlly.test/privacy"');
      expect(html, name).toContain('href="https://outlly.test/terms"');
      expect(html, name).toContain('href="https://outlly.test/settings"');
      expect(html, name).toContain("You are receiving this because you have an Outlly account.");
      expect(html, name).toContain(`&copy; ${new Date().getFullYear()} Outlly`);
      expect(html, name).toContain("border-top:2px dashed #d9dde3");
    }
  });

  test("escapes user input everywhere it is interpolated", () => {
    const evil = "<script>alert(1)</script>";
    const htmls = [
      templates.invoice({ name: evil, number: evil, amount: evil, plan: evil, url: "https://outlly.test" }),
      templates.ticketOpened({ name: evil, ref: evil, subject: evil, url: "https://outlly.test" }),
      templates.ticketReply({ name: evil, ref: evil, body: evil, status: evil }),
      templates.teamInvite({ owner: evil, role: evil, url: "https://outlly.test" }),
      templates.waitlistInvite({ url: "https://outlly.test", name: evil }),
      templates.weeklyReport({
        name: evil,
        stats: stats({ byPlatform: [{ platform: evil, posts: 1, views: 1 }], top: { title: evil, platform: evil, views: 1 } }),
        url: "https://outlly.test",
        settingsUrl: "https://outlly.test/settings",
      }),
      templates.test(evil),
    ];
    for (const html of htmls) {
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    }
  });

  test("weekly report shows stats when there are posts and a quiet note when there are none", () => {
    const busy = templates.weeklyReport({ name: "Tej", stats: stats(), url: "https://outlly.test/a", settingsUrl: "https://outlly.test/settings" });
    expect(busy).toContain("Your week on Outlly");
    expect(busy).toContain("posts out");
    expect(busy).toContain("Instagram");
    expect(busy).toContain("YouTube");
    expect(busy).toContain("Best performer");
    expect(busy).toContain("2 posts are scheduled for this week.");

    const quiet = templates.weeklyReport({
      name: "Tej",
      stats: stats({ published: 0, views: 0, likes: 0, comments: 0, byPlatform: [], top: null, upcoming: 0 }),
      url: "https://outlly.test/a",
      settingsUrl: "https://outlly.test/settings",
    });
    expect(quiet).toContain("A quiet week");
    expect(quiet).toContain("nothing went out last week");
    expect(quiet).not.toContain("posts out");
  });
});
