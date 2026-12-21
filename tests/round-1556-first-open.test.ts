/**
 * R1556 (phone first open): the welcome's 1.5 s count from when it first painted, not from hydration; Pip's chunk
 * waits for the welcome, the full load, PIP_SETTLE_MS and an idle moment; Analytics repaints the last accounts
 * answer at once on the way back; and the last in-app PNGs (the app icon in three places, the workshop stickers)
 * point at WebP copies, while every PNG a non-browser reader needs stays.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { WELCOME_MIN_MS, welcomeAutoLeft, welcomeScript } from "../lib/pwa-welcome";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("R1556 welcome timing", () => {
  test("counts from when it showed, keeps a minimum once the page answers, full time with no start", () => {
    expect(WELCOME_MIN_MS).toBe(700);
    expect(welcomeAutoLeft(1500, 10_000, 9_800)).toBe(1300);
    expect(welcomeAutoLeft(1500, 10_000, 6_000)).toBe(700);
    expect(welcomeAutoLeft(1500, 10_000, null)).toBe(1500);
    expect(welcomeAutoLeft(1500, 10_000, undefined)).toBe(1500);
    expect(welcomeAutoLeft(1500, 10_000, 12_000)).toBe(1500); // a clock that jumped back
    expect(welcomeAutoLeft(1500, 10_000, Number.NaN)).toBe(1500);
  });
  test("the head script marks the moment it shows the welcome", () => {
    expect(welcomeScript).toContain('d.setAttribute("data-welcome","");window.__owAt=Date.now();window.__owT=');
    const win: Record<string, unknown> = {};
    const root = { attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, removeAttribute() {} };
    const head = { appendChild() {} };
    new Function("document", "location", "sessionStorage", "setTimeout", "window", welcomeScript)(
      { documentElement: root, referrer: "", head, createElement: () => ({}) },
      { origin: "https://outlly.com", pathname: "/home" },
      { getItem: () => null },
      () => 1,
      win,
    );
    expect(typeof win.__owAt).toBe("number");
    expect(root.attrs["data-welcome"]).toBe("");
  });
  test("PwaWelcome uses the head script's start only when the head script showed it", () => {
    const w = src("components/shell/PwaWelcome.tsx");
    expect(w).toContain("const shownAt = useRef<number | null>(null);");
    expect(w).toContain("    } else if (seen) return done();\n    else shownAt.current = welcomeShownAt();");
    expect(w).toContain('const t = window.setTimeout(() => leaveRef.current("start"), welcomeAutoLeft(WELCOME_AUTO_MS, Date.now(), shownAt.current));');
    expect(w).toContain("export const WELCOME_AUTO_MS = 1_500;");
    const pw = src("lib/pwa-welcome.ts");
    expect(pw).toContain('performance.getEntriesByName("first-contentful-paint")[0]');
    expect(pw).toContain("return Math.max(at, paint);");
  });
});

describe("R1556 Pip waits its turn", () => {
  test("after the welcome, the load, PIP_SETTLE_MS and idle; asking still opens it at once", () => {
    const s = src("components/support/LazyChat.tsx");
    expect(s).toContain("export const PIP_SETTLE_MS = 3_000;");
    expect(s).toContain("const unwelcome = afterWelcome(() => (stop = whenSettled(go, PIP_SETTLE_MS)));");
    expect(s).toContain('window.addEventListener("outly:chat-open", open, { once: true });');
    expect(s).toContain("{ ssr: false }");
    expect(s).not.toContain("requestIdleCallback(go");
    expect(s).toContain("unwelcome();\n      stop();");
  });
});

describe("R1556 accounts answer kept in the tab", () => {
  test("kept per account for LIVE_KEEP_MS, then dropped; nothing kept without an account", async () => {
    const { LIVE_KEEP_MS, keepAnswer, keptAnswer } = await import("../components/analytics/LiveStrip");
    expect(LIVE_KEEP_MS).toBe(600_000);
    const r = { accounts: [], slots: [], fetchedAt: "x" } as never;
    keepAnswer("a", r, 1000);
    expect(keptAnswer("a", 1000 + LIVE_KEEP_MS - 1)).toBe(r);
    expect(keptAnswer("a", 1000 + LIVE_KEEP_MS)).toBeNull();
    expect(keptAnswer("b", 1000)).toBeNull();
    keepAnswer(null, r, 1000);
    expect(keptAnswer(null, 1000)).toBeNull();
  });
  test("paints the kept copy first, stores each answer, keeps the copy on a failed refetch", () => {
    const s = src("components/analytics/LiveStrip.tsx");
    expect(s).toContain("useState<AccountCard[] | null>(() => keptAnswer(who)?.accounts ?? null)");
    expect(s).toContain("keepAnswer(who, r);");
    expect(s).toContain("if (keptAnswer(who)) return;");
    expect(s).not.toMatch(/sessionStorage|localStorage/);
  });
});

describe("R1556 the last in-app PNGs are WebP", () => {
  test("the app icon in the install and notification screens, and the workshop stickers", () => {
    for (const f of ["components/shell/InstallPrompt.tsx", "components/pwa/InstallGuide.tsx", "components/settings/notifications/NotificationSettings.tsx"]) {
      expect(src(f)).toContain('<img src="/brand/app/icon-192.webp"');
      expect(src(f)).not.toContain("/brand/app/icon-192.png");
    }
    const ws = src("app/(marketing)/workshops/page.tsx");
    expect(ws).toContain('"/brand/platforms/youtube-192.webp"');
    expect(ws).toContain('"/brand/platforms/instagram-192.webp"');
    expect(ws).not.toMatch(/\.png"/);
    for (const [webp, png] of [["app/icon-192", 0.3], ["platforms/youtube-192", 1], ["platforms/instagram-192", 1]] as const) {
      const a = `public/brand/${webp}.webp`, b = `public/brand/${webp}.png`;
      expect(existsSync(a)).toBe(true);
      expect(statSync(a).size).toBeLessThan(statSync(b).size * png);
      const head = readFileSync(a).subarray(0, 12).toString("latin1");
      expect(head.slice(0, 4) + head.slice(8)).toBe("RIFFWEBP");
    }
  });
  test("PNGs that browsers do not read stay: manifest, push, email, JSON-LD, invoice", () => {
    for (const f of ["app/icon-192.png", "app/icon-512.png", "app/icon-512-maskable.png", "app/badge-96.png", "avatar-512.png", "founding/01-rocket-badge.png", "rocket/rocket-ink-256.png", "rocket/mark-anim.gif", ...["facebook", "instagram", "linkedin", "threads", "tiktok", "x", "youtube"].map((p) => `platforms/${p}-192.png`)])
      expect(existsSync(`public/brand/${f}`)).toBe(true);
    expect(src("public/sw.js")).toContain('const ICON = "/brand/app/icon-192.png";');
    expect(src("app/manifest.ts")).toContain('iconUrl("/brand/app/icon-192.png")');
    expect(src("lib/notify-events.ts")).toContain("`/brand/platforms/${p}-192.png`");
  });
});
