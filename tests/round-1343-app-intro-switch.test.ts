/**
 * R1343: the Android app's first-launch intro has an admin switch. It lives on the welcome setting (`appIntro`, default
 * on), saves through PUT /api/admin/welcome with its own audit line, shows as a second switch on the Welcome screen card,
 * and rides on the public status answer (/api/maintenance) the app reads at a cold start. Middleware and the web ignore it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { WELCOME_DEFAULT, normalizeWelcome } from "../lib/pwa-welcome";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("R1343 app intro switch", () => {
  test("appIntro defaults on and only a real boolean changes it", () => {
    expect(WELCOME_DEFAULT.appIntro).toBe(true);
    expect(normalizeWelcome(null).appIntro).toBe(true);
    expect(normalizeWelcome({ appIntro: false }).appIntro).toBe(false);
    expect(normalizeWelcome({ appIntro: "no" as unknown as boolean }).appIntro).toBe(true);
    // An older saved copy without the field keeps the intro on.
    expect(normalizeWelcome({ enabled: false, title: "Hi {name}." }).appIntro).toBe(true);
  });

  test("the admin route accepts the switch and audits it separately from the welcome", () => {
    const route = read("app/api/admin/welcome/route.ts");
    expect(route).toContain("appIntro: z.boolean().optional()");
    expect(route).toContain('`app intro ${b.appIntro ? "on" : "off"}`');
    expect(route).toContain('"Android app intro" : "Home Screen welcome"');
  });

  test("the public status answer carries appIntro and expires when the welcome setting saves", () => {
    const cfg = read("lib/startup-config.ts");
    expect(cfg).toContain('sharedSetting("status", ["site", "landing", "welcome"]');
    expect(cfg).toContain("appIntro: normalizeWelcome(welcome).appIntro");
    expect(cfg).toContain('import { normalizeWelcome } from "./pwa-welcome"');
    // Middleware picks its own fields; the new one never reaches the edge flags.
    expect(read("middleware.ts")).not.toContain("appIntro");
  });

  test("the admin Welcome screen card has the second switch", () => {
    const ui = read("components/admin/WelcomeScreenSettings.tsx");
    expect(ui).toContain("Show the Android app intro on a fresh install");
    expect(ui).toContain("save({ appIntro: v }");
    expect(ui).toContain("no app update needed");
    // Resetting the words never flips either switch.
    expect(ui).toContain("setDraft({ ...WELCOME_DEFAULT, enabled: cfg.enabled, appIntro: cfg.appIntro })");
  });
});
