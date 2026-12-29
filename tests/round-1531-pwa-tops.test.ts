import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * R1531: the rest of the studio's tops in the Home Screen app (PWA) only, after R1530 did Analytics and Inbox. The
 * `pwa:` variant (installed app, under 1024px) hides eyebrows and ledes that repeat the page title, the New post buttons
 * the bottom bar's + already covers, and the done steps of the setup list. The website (a browser tab) is unchanged.
 * Also fixes error 418 on /analytics/{platform}: "Updated 21s ago" read two different clocks on server and phone.
 */
const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1531 the platform dashboard hydrates with one clock", () => {
  const f = src("components/analytics/PlatformDashboardView.tsx");
  test("the first paint uses the server's time, the phone's clock starts in an effect", () => {
    expect(f).toContain("useState(() => renderedAt ?? new Date(initial.fetchedAt).getTime())");
    expect(f).not.toContain("useState(Date.now)");
    expect(f).not.toContain("useState(() => Date.now())");
    expect(f).toContain("setNow(Date.now());\n    const t = setInterval(() => setNow(Date.now()), 5_000);");
    expect(src("app/(studio)/analytics/[platform]/page.tsx")).toContain("renderedAt={Date.now()}");
  });
  test("its eyebrow goes and its subtitle stays for screen readers in the app", () => {
    expect(f).toContain('<p className="eyebrow mb-1 pwa:hidden">{name} dashboard</p>');
    expect(f).toContain('<p className="text-sm text-muted-foreground pwa:sr-only">');
  });
});

describe("R1531 Home in the app", () => {
  test("setup list: compact card, only the steps left, no notes", () => {
    const f = src("components/onboarding/SetupChecklist.tsx");
    expect(f).toContain('"glass rounded-[32px] p-5 sm:p-6 pwa:rounded-[24px] pwa:p-4"');
    expect(f).toContain('<p className="eyebrow mb-1.5 pwa:hidden">Getting started</p>');
    expect(f).toContain('s.done && "pwa:hidden"');
    expect(f).toContain('className="mt-0.5 text-sm text-muted-foreground pwa:hidden">{notes[s.id]}</p>');
    expect(f).toContain("pwa:min-h-[102px]");
  });
  test("the header New post goes (the bottom bar + is there)", () => {
    // R1617: phones drop it too (the tab bar has Create); it comes back from sm, never in the installed app.
    expect(src("components/dashboard/PulseHome.tsx")).toContain('className="pwa:hidden hidden h-11'); // R1606: lime, no glow
    expect(src("components/dashboard/PulseHome.tsx")).toMatch(/className="pwa:hidden hidden h-11[^"]* sm:inline-flex /);
  });
});

describe("R1531 Calendar in the app", () => {
  const f = src("components/calendar/CalendarView.tsx");
  const q = src("components/calendar/QuickActions.tsx");
  // R1558: the header became the sticky toolbar: no eyebrow and no empty-week art at all.
  test("no eyebrow or empty-week art", () => {
    expect(f).not.toContain("eyebrow");
    expect(f).toContain("<CalendarToolbar");
  });
  // R1558: New post (hidden in the app, as before) and Batch upload up front, the rest behind More.
  test("quick actions: New post hidden in the app, Batch upload up front, the rest under More", () => {
    expect(q).toContain('{ href: "/create", label: "New post", icon: Plus, lime: true }');
    expect(q).toContain('{ href: "/create/bulk", label: "Batch upload", icon: Layers }');
    expect(q).toContain("bg-[#B5FF00] font-semibold text-[#173A24] pwa:hidden");
    expect(q).toContain('label="More actions"');
  });
});

describe("R1531 Create in the app", () => {
  test("the upload card names the tap, not a drag", () => {
    const f = src("components/create/UploadCard.tsx");
    expect(f).toContain('<span className="pwa:hidden">{copy.heading}</span>');
    expect(f).toContain('<span className="hidden pwa:inline">Upload your video</span>');
    expect(f).toContain('pb-1 text-[13px] text-muted-foreground pwa:hidden">or</span>');
    expect(f).toContain('!meter.tight && !full && "pwa:hidden"');
  });
  test("the workspace lede and the video hint go", () => {
    expect(src("components/create/CreateWorkspace.tsx")).toContain("text-pretty text-[15px] leading-relaxed text-muted-foreground pwa:hidden");
    expect(src("components/create/PostKindSwitch.tsx")).toContain('<p className="text-[13px] leading-snug text-muted-foreground pwa:hidden">');
  });
});

describe("R1531 the other studio pages in the app", () => {
  const has = (p: string, s: string) => expect(src(p)).toContain(s);
  test("Content, Media Library and Vault", () => {
    has("components/content/ContentTabs.tsx", '<p className="eyebrow mb-2 pwa:hidden">{eyebrow}</p>');
    has("components/content/ContentLibrary.tsx", 'className="mt-2 max-w-xl text-sm text-muted-foreground pwa:hidden"');
    has("components/content/ContentLibrary.tsx", 'variant="lime" className="min-h-[44px] lg:hidden pwa:hidden"');
    has("components/content/MediaLibrary.tsx", 'className="mt-2 max-w-2xl text-sm text-muted-foreground pwa:hidden"');
    has("components/content/vault/ContentVault.tsx", 'lede={<p className="mt-2 max-w-2xl text-sm text-muted-foreground pwa:hidden">');
  });
  test("Intelligence and Profile review", () => {
    has("components/intelligence/IntelligenceView.tsx", 'text-muted-foreground pwa:hidden">Outlly Intelligence</p>');
    has("components/intelligence/IntelligenceView.tsx", 'pwa:hidden">Your saved objective lives in Settings');
    has("components/analytics/ProfileReview.tsx", '<p className="ai-kicker text-sm font-semibold pwa:hidden">Profile review</p>');
  });
  test("Approvals, Accounts, Settings and Help", () => {
    has("components/approvals/ApprovalsBoard.tsx", '<p className="eyebrow mb-3 pwa:hidden">Team approvals</p>');
    has("components/settings/AccountsView.tsx", '<p className="eyebrow mb-3 pwa:hidden">Connected accounts</p>');
    has("components/settings/SettingsShell.tsx", '<p className="eyebrow mb-3 pwa:hidden">Settings</p>');
    has("components/settings/SettingsShell.tsx", "mt-8 grid max-w-6xl gap-6 pwa:mt-5 lg:mt-10");
    has("components/support/HelpCenter.tsx", '<p className="eyebrow mb-3 pwa:hidden">{t.eyebrow}</p>');
  });
  test("Clipper, Auto-replies, Bio and Links ledes", () => {
    has("app/(studio)/clipper/page.tsx", 'text-muted-foreground pwa:hidden">Long video in');
    has("components/auto-replies/AutoRepliesView.tsx", 'text-muted-foreground pwa:hidden">Turn comments into conversations');
    has("components/bio/BioEditor.tsx", 'text-muted-foreground pwa:hidden">One page for every link');
    has("components/links/LinksView.tsx", 'text-muted-foreground pwa:hidden">Short links count');
  });
  test("pwa: stays the installed app under 1024px, so desktop and the website are unchanged", () => {
    expect(src("tailwind.config.ts")).toContain('addVariant("pwa", "@media (max-width: 1023.98px) { html[data-pwa] & }")');
  });
});
