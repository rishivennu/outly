import "server-only";
import { entitlements } from "../billing/entitlements";
import { autoRepliesOn, loadKeys, ownerIsSuperAdmin } from "../social/keys";

/** Why a studio cannot use keyword auto-replies: "switch" = not open on Outlly yet, "plan" = the Free plan. */
export type AutoRepliesLock = "switch" | "plan" | null;

export interface AutoRepliesAccess {
  allowed: boolean;
  lock: AutoRepliesLock;
  /** On a paid plan (any paid, gift, admin or referral plan that is not Free). */
  paid: boolean;
  /** Allowed only because the owner is a super admin while the switch is off (the real-account test). */
  preview: boolean;
}

/**
 * R1455: every paid plan, no monthly count. While the admin switch (Admin > Social platforms > Instagram) is off, only a
 * studio owned by a super admin may use them, whatever its plan, so the whole flow can be tried on a real account first.
 */
export async function autoRepliesAccess(ownerId: string): Promise<AutoRepliesAccess> {
  await loadKeys();
  const on = autoRepliesOn();
  const [superOwner, ent] = await Promise.all([ownerIsSuperAdmin(ownerId).catch(() => false), entitlements(ownerId)]);
  const paid = ent.source !== "free" && ent.planSlug !== "free";
  if (!on && !superOwner) return { allowed: false, lock: "switch", paid, preview: false };
  if (!paid && !superOwner) return { allowed: false, lock: "plan", paid, preview: false };
  return { allowed: true, lock: null, paid, preview: !on };
}

export const lockWords = (lock: AutoRepliesLock) =>
  lock === "plan" ? "Keyword auto-replies come with every paid plan." : lock === "switch" ? "Keyword auto-replies are not open on Outlly yet." : "";
