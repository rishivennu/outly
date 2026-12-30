import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { currentSessionId, getCurrentUser } from "@/lib/auth";
import { ACCT_COOKIE } from "@/lib/profiles";
import { UserProvider } from "@/components/shell/UserContext";
import { AvatarCursor } from "@/components/shell/AvatarCursor";
import { ToastProvider } from "@/components/shared/Toast";
import { MobileNav, MobileTopBar } from "@/components/shell/Nav";
import { NavFrame, NavStyleProvider } from "@/components/shell/NavStyleProvider";
import { NavIntro } from "@/components/shell/NavIntro";
import { UiStyleProvider } from "@/components/glass/UiStyleProvider";
import { GlassIntro } from "@/components/glass/GlassIntro";
import { uiFor } from "@/lib/ui-style-server";
import { navFor } from "@/lib/nav-style";
import { DOCK_MAIN_PAD, notifyIntroDue, parseUiPrefs } from "@/lib/nav-config";
import { Tour } from "@/components/onboarding/Tour";
import { PageGuide } from "@/components/onboarding/PageGuide";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { touchAll } from "@/lib/activity";
import { studioSettings } from "@/lib/startup-config";
import { autoRepliesOn, loadKeys, ownerIsSuperAdmin } from "@/lib/social/keys";
import { communityOn } from "@/lib/community/stats";
import { editorOpenFor } from "@/lib/editor/switch";
import { timingContent } from "@/lib/server-timing";
import { LivePlatformsProvider } from "@/components/shell/LivePlatforms";
import { FeaturesProvider } from "@/components/shell/Features";
import { release3 } from "@/lib/release3";
import { WorkspaceBar } from "@/components/shell/WorkspaceBar";
import { WorkspaceSwitcher } from "@/components/shell/WorkspaceSwitcher";
import { studioWorkspaces } from "@/lib/workspaces";
import { joinedBeforeMaintenance } from "@/lib/maintenance";
import { Countdown } from "@/components/maintenance/Countdown";
import { WhatsNew } from "@/components/shell/WhatsNew";
import { DockIntro } from "@/components/shell/DockIntro";
import { NotifyIntro } from "@/components/shell/NotifyIntro";
import { vapidKeys } from "@/lib/push/vapid";
import { dockIntroDue, parseDock } from "@/lib/client/dock-core";
import { FeedbackPrompt } from "@/components/shell/FeedbackPrompt";
import { shouldAsk } from "@/lib/feedback-core";
import { SendingPill } from "@/components/shell/SendingPill";
import { PrivacyNotice } from "@/components/shared/PrivacyNotice";
import { UpgradeDialog } from "@/components/shared/UpgradeDialog";
import { AppEffects, AppMoreSheet, AppNavBar, AppTabBar } from "@/components/shell/AppChrome";
import { NativeBridge } from "@/components/shell/NativeBridge";
import { PushBridge } from "@/components/shell/PushBridge";
import { WarmUp } from "@/components/shell/WarmUp";
import { PerfBeacon } from "@/components/shell/PerfBeacon";
import { MediaRefresh } from "@/components/shell/MediaRefresh";
import { ActivityTracker } from "@/components/shared/ActivityTracker";
import { InstallPrompt } from "@/components/shell/InstallPrompt";
import { normalizeInstall } from "@/lib/pwa-core";
import { PwaWelcome } from "@/components/shell/PwaWelcome";
import "@/app/(studio)/studio-mobile.css";
import { normalizeWelcome } from "@/lib/pwa-welcome";
import { PromoSheet } from "@/components/promo/PromoSheet";
import { PostHogIdentify } from "@/components/analytics/PostHogIdentify";
import { ViewAsBanner } from "@/components/shell/ViewAsBanner";
import { VIEW_AS_COOKIE } from "@/lib/view-as-core";
import { CloudKeysProvider } from "@/components/cloud/CloudContext";
import { cloudKeys } from "@/lib/cloud-keys";

export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  const t0 = performance.now();
  // Perf (startup): the only per-person read that may hold the first byte.
  const user = await getCurrentUser();
  const tUser = performance.now();
  // Signed cookie the database refuses: clear it on the way to sign-in, or middleware bounces /login back here (1042).
  // R1459: a View as cookie that no longer holds (the admin signed out, or 30 minutes passed) is cleared first, or every
  // write here would be refused for no reason.
  const viewCookie = !!(await cookies()).get(VIEW_AS_COOKIE)?.value;
  if (viewCookie && !user?.viewAs) redirect("/api/admin/view-as/end");
  if (!user) redirect(`/api/auth/expired?next=${encodeURIComponent((await headers()).get("x-path") ?? "/home")}`);
  const viewing = user.viewAs;
  // Site-wide admin settings (live platforms, maintenance, the notice, install and welcome cards) come from the shared
  // cache (lib/startup-config.ts), expired the moment an admin saves one, so a cold instance does not wait on them.
  // R1373: the workspaces this person can switch into (one small query, started here so it runs alongside the
  // reads below; the bar is not rendered for none).
  const spacesP = studioWorkspaces(user).catch(() => ({ list: [], canSwitch: false }));
  // R1479: whether the Live tab shows (its switch, 30 s cached; or a super admin owner trying it, memoised).
  const liveTabP = communityOn().then((on) => on || ownerIsSuperAdmin(user.id)).catch(() => false);
  // R1562: whether the Editor tab shows (its switch, 30 s cached; or a super admin owner trying it).
  const editorTabP = editorOpenFor(user.id).catch(() => false);
  const [{ live, site, notice, install, welcome }, h, jar, sid, nav, autoReplies, r3, ui] = await Promise.all([
    studioSettings(),
    headers(),
    cookies(),
    currentSessionId().catch(() => null),
    // R1290: sidebar or dock on desktop (Settings > Personalization, the quick switcher, Admin > Dashboard style).
    // Never throws; reads the cached user, so it costs no extra query.
    navFor(),
    // Platform app keys (Admin > Social platforms) into this instance's snapshot, so every studio page can read
    // creds() as before; a shared-cache hit above would otherwise skip it. 15 s cached, runs alongside the others.
    // R1464: then whether the Auto-replies section shows (the switch, or a super admin owner; memoised, no query while on).
    loadKeys()
      .catch(() => null)
      .then(() => autoRepliesOn() || ownerIsSuperAdmin(user.id))
      .catch(() => false),
    // R1446: the Release 3 switches the editor needs (Threads threads), 30 s cached.
    release3().catch(() => null),
    // R1501: classic or Liquid Glass (Settings > Personalization, the intro card, Admin > Dashboard style). Never throws;
    // the cached user again, plus the 15 s config cache.
    uiFor(),
  ]);
  const spaces = await spacesP;
  // R1620: the phone dock as the account has it, so the first paint has the right order (no swap after hydration).
  const prefs = parseUiPrefs(user.uiPrefs);
  // R1623: the owner's own alerts, so never inside someone else's studio. The key is held in memory after the first read.
  const notifyDue = !viewing && !user.actor && notifyIntroDue(prefs, user.joinedAt);
  const pushKey = notifyDue ? await vapidKeys().then((v) => v.publicKey).catch(() => null) : null;
  const liveTab = await liveTabP;
  const editorTab = await editorTabP;
  const tCfg = performance.now();
  const welcomeCfg = normalizeWelcome(welcome);
  // Maintenance: members who joined before it started carry on; anyone newer waits on the maintenance page.
  if (site.maintenance && !joinedBeforeMaintenance({ createdAt: user.joinedAt }, site.since)) redirect("/maintenance?preview");
  // Daily active, network place (1053), online now (1037) and the session's last active (1080): after the page is
  // sent, never during the render. cookies() and headers() are off limits inside after(), so they are read above.
  const actorId = user.actor?.id ?? user.id;
  const seen = new Headers(h);
  // R1459: an admin viewing as the creator leaves no trace on them: not active, not online, no session, no place.
  if (!viewing) after(() => touchAll({ userId: user.id, actorId, sid, header: (n) => seen.get(n) }));
  return (
    <UserProvider user={{ id: user.id, name: user.name, email: user.email, avatar: user.avatar, timezone: user.timezone, workspace: user.actor ? { ownerName: user.name, role: user.role === "manager" ? "manager" : "editor", me: { name: user.actor.name, email: user.actor.email } } : null, view: viewing ? null : (jar.get(ACCT_COOKIE)?.value ?? null), ws: user.ws }}>
      {/* Perf: how long this layout waited on the account and on the settings, read by the perf collector. No personal data. */}
      <meta name="x-timing" content={timingContent({ user: tUser - t0, cfg: tCfg - tUser })} />
      <LivePlatformsProvider value={live}>
      <FeaturesProvider value={{ threadChains: !!r3?.threadChains, linkedinPdf: !!r3?.linkedinPdf, recycling: !!r3?.recycling, autoReplies, editor: editorTab, live: liveTab }}>
      {/* R1461: Drive and Dropbox import buttons, when their keys are set. Public keys only. */}
      <CloudKeysProvider value={cloudKeys()}>
      <ToastProvider>
      {/* R1501: Liquid Glass, opt-in. Classic renders exactly as before; the glass code only loads for people who pick it. */}
      <UiStyleProvider initial={ui}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground">
        Skip to main content
      </a>
      {/* R1291: the navigation is client state from here down (one source for the frame, Settings and the switcher). */}
      <NavStyleProvider initial={nav}>
      <NavFrame>
        {/* A column that is exactly the screen when the page is short: no empty scroll below the content (1053). */}
        <div className="studio-col flex min-h-dvh min-w-0 flex-1 flex-col overflow-x-clip">
          {viewing && <ViewAsBanner name={user.name} email={user.email} admin={viewing.adminName} exp={viewing.exp} />}
          <WorkspaceBar />
          <WorkspaceSwitcher list={spaces.list} canSwitch={spaces.canSwitch} />
          {site.maintenance && site.endsAt && (
            <div className="mtop-pre border-b border-border/60 bg-[hsl(var(--lime)/0.14)] px-4 py-2">
              <Countdown endsAt={site.endsAt} since={site.since} variant="bar" />
            </div>
          )}
          <MobileTopBar />
          <AppNavBar />
          {/* R1487: on desktop, the page column's header row for the Everywhere status bar while a post sends (SendingPill
              portals into it), so it never covers a page's first line; no height the rest of the time, hidden on phones. */}
          <div className="dtop-slot" data-status-slot="" />
          {/* Room for the floating tab bar (60px, 12px over the home indicator's safe area) and 24px of air (R1403),
              so the last card always scrolls fully clear of it. It was 11rem plus each page's own. A page that opts out of the
              tab bar (MobileNav renders data-tabbar-off; none does since 11-16) keeps only the safe area. On desktop
              the dock's room comes from the frame's data-nav (DOCK_MAIN_PAD), so a switch needs no server render. */}
          <main id="main" tabIndex={-1} className={`mmain relative flex-1 outline-none pb-[calc(var(--sa-b)+96px)] max-lg:[body:has([data-tabbar-off])_&]:pb-[var(--sa-b)] ${DOCK_MAIN_PAD}`}>
            {children}
          </main>
        </div>
      </NavFrame>
      {/* R1291: "meet your new dock", for people on the sidebar who have not met it. Desktop only; once per visit. */}
      <NavIntro />
      {/* R1501: "try Liquid Glass", once, for people on classic; never on the same visit as the dock card. */}
      {!viewing && <GlassIntro />}
      </NavStyleProvider>
      <MobileNav who={user.actor?.id ?? user.id} dock={parseDock(prefs.dock)} />
      {/* R1620: "Your navigation. Your way.", once per release per person; phones, tab pages, calm moments only. */}
      {!viewing && <DockIntro due={dockIntroDue(prefs.dockIntro)} />}
      {/* R1623: "Never miss a milestone.", once per person; after the dock's card, never on the same visit. */}
      {notifyDue && <NotifyIntro due={notifyDue} publicKey={pushKey} />}
      <AppTabBar />
      <AppMoreSheet />
      <AppEffects />
      <NativeBridge />
      {/* R1459: none of these run while an admin views as the creator: they would subscribe this browser to the
          creator's pushes, tie it to them in analytics, or save their onboarding and notice state. */}
      {!viewing && <PushBridge owner={!user.actor} />}
      {/* Before the other popups: it decides in a layout effect, so they already see it pending (1100). Off in
          Admin = not rendered at all, so a head-script flag has nothing to show and nothing waits on it. */}
      {welcomeCfg.enabled && !viewing && <PwaWelcome config={welcomeCfg} />}
      <SendingPill />
      <PrivacyNotice />
      <UpgradeDialog />
      {!viewing && <Tour />}
      {!viewing && <PageGuide />}
      <CommandPalette />
      {!viewing && <WhatsNew notice={notice} userId={user.actor?.id ?? user.id} joinedAt={new Date(user.joinedAt).toISOString()} />}
      {/* R1475: the private day-1 feedback card, for the account owner only. Decided from the account read above (no
          extra query); the card asks the server again before it shows. */}
      {shouldAsk({ joinedAt: user.joinedAt, prefs, viewing, actor: user.actor }) && <FeedbackPrompt />}
      {/* 1122: the promo offer, once per fresh app entry; it fetches its own offer, so this layout stays fast. */}
      {!user.actor && !viewing && <PromoSheet />}
      <AvatarCursor />
      {!viewing && <PostHogIdentify id={user.actor?.id ?? user.id} joinedAt={new Date(user.joinedAt).toISOString()} />}
      {/* 1114: preloads every primary tab in the background; the server's clock lets pages judge their age. */}
      <WarmUp serverNow={Date.now()} />
      {/* Perf: one startup timing beacon per load (no PII); read-out in Admin > Startup speed. */}
      {!viewing && <PerfBeacon />}
      {/* R1387: a video whose short preview link lapsed loads a fresh one and carries on. */}
      <MediaRefresh />
      {/* R1308: page views, heartbeats and the installed-web-app signal for Admin > App Analytics (no PII). */}
      {!viewing && <ActivityTracker />}
      <InstallPrompt config={normalizeInstall(install)} />
      </UiStyleProvider>
      </ToastProvider>
      </CloudKeysProvider>
      </FeaturesProvider>
      </LivePlatformsProvider>
    </UserProvider>
  );
}
