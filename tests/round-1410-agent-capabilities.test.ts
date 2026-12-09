/**
 * R1410: the capability matrix: what the platform offers x the account's state x the creator's agent settings.
 */
import { describe, expect, test } from "bun:test";
import { capabilityCell, capabilityRow, PLATFORM_CAPS, type CapAccount, type CapEnv } from "../lib/agent/capabilities-core";
import { DEFAULT_PERMISSIONS, type AgentPermissions } from "../lib/agent/types";
import { CAPABILITIES } from "../lib/agent/views";
import { PLATFORMS, type Platform } from "../lib/domain";

const acct = (platform: Platform, over: Partial<CapAccount> = {}): CapAccount => ({ id: `a-${platform}`, platform, status: "connected", tokenExpired: false, practice: false, ...over });
const env = (over: Partial<CapEnv> = {}): CapEnv => ({ creditsOut: false, dmsOn: true, onPlan: true, planName: "Creator", ...over });
const perms = (over: Partial<AgentPermissions> = {}): AgentPermissions => ({ ...DEFAULT_PERMISSIONS, dmReplies: true, ...over });

describe("PLATFORM_CAPS", () => {
  test("every platform has every capability, each with a reason when it is not a plain yes", () => {
    for (const p of PLATFORMS)
      for (const c of CAPABILITIES) {
        const s = PLATFORM_CAPS[p][c];
        expect(["yes", "partial", "no"]).toContain(s.level);
        if (s.level !== "yes" || c === "publish_text") expect(s.note.length).toBeGreaterThan(0);
      }
  });

  test("Facebook, TikTok and LinkedIn comments are unavailable, with the platform's reason", () => {
    for (const p of ["facebook", "tiktok", "linkedin"] as const) {
      for (const c of ["read_comments", "reply_comments"] as const) {
        const cell = capabilityCell(c, acct(p), env(), perms());
        expect(cell.state).toBe("unavailable");
        expect(cell.reason).toMatch(/can't|doesn't/);
      }
    }
  });

  test("DMs exist only on Instagram and Facebook; text-only posts nowhere", () => {
    for (const p of PLATFORMS) {
      const dm = capabilityCell("reply_dms", acct(p), env(), perms()).state;
      expect(dm).toBe(p === "instagram" || p === "facebook" ? "enabled" : "unavailable");
      expect(capabilityCell("publish_text", acct(p), env(), perms()).state).toBe("unavailable");
    }
  });
});

describe("capabilityCell", () => {
  test("X out of credits: billed actions say so, a practice X account still works", () => {
    const out = capabilityCell("publish_video", acct("x"), env({ creditsOut: true }), perms());
    expect(out.state).toBe("out_of_credits");
    expect(out.reason).toContain("credits");
    expect(capabilityCell("reply_comments", acct("x"), env({ creditsOut: true }), perms()).state).toBe("out_of_credits");
    const practice = capabilityCell("publish_video", acct("x", { practice: true }), env({ creditsOut: true }), perms());
    expect(practice.state).toBe("enabled");
    expect(practice.reason).toContain("Practice");
  });

  test("reconnect: needs_reconnect, or an expired token with no refresh token", () => {
    expect(capabilityCell("publish_video", acct("instagram", { status: "needs_reconnect" }), env(), perms()).state).toBe("reconnect");
    expect(capabilityCell("analytics", acct("youtube", { tokenExpired: true }), env(), perms()).state).toBe("reconnect");
    expect(capabilityCell("publish_video", acct("youtube", { status: "disconnected" }), env(), perms()).reason).toContain("disconnected");
  });

  test("practice accounts are enabled but always labelled", () => {
    const row = capabilityRow(acct("instagram", { practice: true }), env(), perms());
    expect(row.publish_video.state).toBe("enabled");
    expect(row.publish_video.reason).toContain("Practice account");
  });

  test("settings: accounts, platforms, publishing, comment and DM replies", () => {
    expect(capabilityCell("publish_video", acct("instagram"), env(), perms({ accounts: ["other"] })).state).toBe("blocked_by_settings");
    expect(capabilityCell("publish_video", acct("instagram"), env(), perms({ platforms: ["youtube"] })).state).toBe("blocked_by_settings");
    expect(capabilityCell("schedule", acct("instagram"), env(), perms({ publishing: false })).state).toBe("blocked_by_settings");
    expect(capabilityCell("reply_comments", acct("instagram"), env(), perms({ commentReplies: false })).state).toBe("blocked_by_settings");
    expect(capabilityCell("reply_dms", acct("instagram"), env(), perms({ dmReplies: false })).state).toBe("blocked_by_settings");
    // Reading is never blocked by the reply switches.
    expect(capabilityCell("read_comments", acct("instagram"), env(), perms({ commentReplies: false })).state).toBe("enabled");
  });

  test("plan: no X posting on a plan without X; DMs switched off by the admin", () => {
    const x = capabilityCell("publish_video", acct("x"), env({ onPlan: false, planName: "Free" }), perms());
    expect(x).toEqual({ state: "not_on_plan", reason: "Posting to X isn't part of Free." });
    expect(capabilityCell("read_dms", acct("instagram"), env({ dmsOn: false }), perms()).state).toBe("permission_required");
  });

  test("a platform limit wins over everything else (no reconnect advice for a thing that can't exist)", () => {
    expect(capabilityCell("reply_comments", acct("tiktok", { status: "needs_reconnect" }), env({ creditsOut: true }), perms({ platforms: ["x"] })).state).toBe("unavailable");
  });
});
