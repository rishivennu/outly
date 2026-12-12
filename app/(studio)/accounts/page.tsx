import { Suspense } from "react";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getAdmin } from "@/lib/admin/auth";
import { accountView } from "@/lib/services";
import { entitlements } from "@/lib/billing/entitlements";
import { canConnectWithToken, formConnectAllowed, hasCredentials, liveNow, practiceAllowed } from "@/lib/social/registry";
import { linkedinPagesReady } from "@/lib/social/keys";
import { LINKEDIN_PAGES_NOTE, platformAvailability, type PlatformAvailability } from "@/lib/marketing/product";
import { isCredentialPlatform, isPlatform, PLATFORMS, type Platform } from "@/lib/domain";
import { AccountsView, type ConnectSetup } from "@/components/settings/AccountsView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connected accounts" };

export default async function AccountsPage() {
  const user = (await getCurrentUser())!;
  if (user.actor) redirect("/home"); // a member never manages the owner's connected accounts
  const [accounts, previous, ent, admin, platforms] = await Promise.all([
    db.socialAccount.findMany({ where: { userId: user.id, status: { not: "disconnected" } }, orderBy: { createdAt: "asc" } }),
    // 1095: disconnected accounts, by name only, so the page can offer to reconnect them.
    db.socialAccount.findMany({ where: { userId: user.id, status: "disconnected" }, orderBy: { updatedAt: "asc" }, select: { id: true, platform: true, username: true } }),
    entitlements(user.id),
    // R1426/R1427: while a credential platform is switched off, only a super admin may use its form, on their own studio.
    getAdmin(),
    // The page and its layout render concurrently; refresh the readiness snapshot here too.
    liveNow(),
  ]);
  const superAdmin = admin?.role === "super";
  return (
    <Suspense>
      <AccountsView
        initial={accounts.map(accountView)}
        previous={previous.filter((a): a is typeof a & { platform: Platform } => isPlatform(a.platform))}
        accountLimit={ent.accountLimit > 0 ? ent.accountLimit : ent.brandLimit + ent.extraBrands > 1 ? (ent.brandLimit + ent.extraBrands) * PLATFORMS.length : 0}
        brands={ent.brandLimit > 0 ? ent.brandLimit + ent.extraBrands : 0}
        platformLimit={ent.platformLimit}
        xPublishing={ent.xPostLimit >= 0}
        linkedinPages={linkedinPagesReady()}
        linkedinPagesNote={LINKEDIN_PAGES_NOTE}
        availability={Object.fromEntries(PLATFORMS.map((p) => [p, platformAvailability(p, platforms)])) as Record<Platform, PlatformAvailability>}
        setup={Object.fromEntries(PLATFORMS.map((p) => [p, { oauth: hasCredentials(p), token: canConnectWithToken(p), form: isCredentialPlatform(p) && formConnectAllowed(p, superAdmin), practice: practiceAllowed() }])) as ConnectSetup}
      />
    </Suspense>
  );
}
