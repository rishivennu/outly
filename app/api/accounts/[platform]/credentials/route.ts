import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { saveConnectedAccount } from "@/lib/accounts";
import { getAdmin } from "@/lib/admin/auth";
import { checkAccounts, checkPlatforms, entitlements } from "@/lib/billing/entitlements";
import { isMultiAccount } from "@/lib/billing/plan-rules";
import { db } from "@/lib/db";
import { isCredentialPlatform } from "@/lib/domain";
import { invalidateDashboards } from "@/lib/live";
import { accountView } from "@/lib/services";
import { verifyBluesky, verifyTelegram, type CredentialResult } from "@/lib/social/credentials";
import { MockPublisher } from "@/lib/social/mock";
import { formConnectAllowed, isMock, loadKeys } from "@/lib/social/registry";

export const dynamic = "force-dynamic";

const replace = z.boolean().optional();
const Bluesky = z.object({ identifier: z.string().trim().min(1).max(320), appPassword: z.string().trim().min(1).max(64), service: z.string().trim().max(300).nullish(), replace });
const Telegram = z.object({ botToken: z.string().trim().min(1).max(120), chat: z.string().trim().min(1).max(300), replace });

/**
 * R1426/R1427: connect Bluesky (handle and app password) or Telegram (bot token and channel) with a form instead of
 * OAuth. The app password is used once to sign in and never stored; no secret is ever in a response or a log.
 */
export const POST = route(
  async (req, { user, params }) => {
    const platform = params?.platform ?? "";
    if (!isCredentialPlatform(platform)) throw new HttpError(404, "This platform connects through its own sign-in page, not a form.");
    await loadKeys();
    // Switched off: the platform doesn't exist for anyone but a super admin.
    if (!formConnectAllowed(platform, (await getAdmin())?.role === "super")) throw new HttpError(404, "Not found");
    // Inside a teammate's workspace `user` is the owner, so this would put the teammate's account on the owner's studio.
    if (user.role !== "owner") throw new HttpError(403, "Only the studio owner can connect accounts. Ask them to connect it.", "OWNER_ONLY");
    await assertRoom(user.id, platform);
    const raw = await req.json().catch(() => null);
    let result: CredentialResult;
    let wantsReplace: boolean | undefined;
    if (platform === "bluesky") {
      const b = Bluesky.safeParse(raw);
      if (!b.success) throw new HttpError(400, "Enter your Bluesky handle and an app password, then try again.", "BAD_CREDENTIALS");
      wantsReplace = b.data.replace;
      result = isMock(platform) ? await practice(platform) : await verifyBluesky(b.data);
    } else {
      const b = Telegram.safeParse(raw);
      if (!b.success) throw new HttpError(400, "Paste the bot token from BotFather and your channel's @username or link, then try again.", "BAD_CREDENTIALS");
      wantsReplace = b.data.replace;
      result = isMock(platform) ? await practice(platform) : await verifyTelegram(b.data);
    }
    if (!result.ok) {
      // `technical` never holds a secret (lib/social/credentials.ts); the person gets the plain message.
      console.warn(`[${platform} connect]`, result.code, result.technical ?? "");
      throw new HttpError(result.status, result.message, result.code);
    }
    const a = await saveConnectedAccount(user.id, platform, result.profile, { replace: wantsReplace });
    invalidateDashboards(user.id);
    return json({ account: accountView(a) }, { status: 201 });
  },
  { limit: [10, 60_000] },
);

/**
 * R1426 S6: a plan with no room is refused before anything goes to the platform (no sign-in, no token minted). Only
 * what holds whichever account the sign-in turns out to be is checked here; saveConnectedAccount checks again inside
 * its transaction, which is the race-safe check. Brands are left to it: a known account skips that cap there.
 */
async function assertRoom(userId: string, platform: "bluesky" | "telegram") {
  const e = await entitlements(userId);
  const live = await db.socialAccount.findMany({ where: { userId, status: { not: "disconnected" } }, select: { platform: true } });
  const here = live.filter((a) => a.platform === platform).length;
  // An account already on this platform may be the one being reconnected, and that is always allowed.
  if (e.platformLimit > 0 && here === 0) checkPlatforms(e, live.map((a) => a.platform), platform);
  if (isMultiAccount(e) && e.accountLimit > 0) checkAccounts(e, live.length - Math.min(here, 1));
}

/** Rehearsal mode: a practice account, no call to the platform. */
async function practice(platform: "bluesky" | "telegram"): Promise<CredentialResult> {
  return { ok: true, profile: await new MockPublisher(platform).completeConnect() };
}
