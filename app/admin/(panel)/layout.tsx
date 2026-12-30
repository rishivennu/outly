import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { db } from "@/lib/db";
import { cached } from "@/lib/cache";
import { requireAdmin } from "@/lib/admin/guard";
import { usingDefaultPassword } from "@/lib/admin/auth";
import { can } from "@/lib/admin/perms";
import { sweeperHealth, type SweeperHealth } from "@/lib/queue/health";
import { AdminShell } from "@/components/admin/AdminShell";
import { AuroraShell } from "@/components/admin/aurora/AuroraShell";
import { ADMIN_DESIGN_COOKIE, readDesign } from "@/lib/admin/design";
import { ADMIN_UI_COOKIE, readAdminUi } from "@/lib/admin/ui-look";
import { AdminUiProvider } from "@/components/admin/AdminUiProvider";
import "@/components/admin/aurora/aurora.css";
import "@/app/admin/admin-mobile.css";
import { ToastProvider } from "@/components/shared/Toast";
import { adminAppMeta } from "@/lib/admin/app-meta";
import { THEME_COOKIE } from "@/lib/theme/colors";
import { ADMIN_VIEWPORT } from "@/lib/zoom-lock";
import { cookies, headers } from "next/headers";
import { AdminArea, WarmChunks } from "@/components/admin/AdminBoot";
import { AdminPushBridge } from "@/components/admin/AdminPushBridge";
import { ADMIN_AREA_SCRIPT } from "@/lib/admin/area";
import { AdminLoading } from "@/components/admin/AdminLoading";
import { waitingCount } from "@/lib/support/live";

export async function generateMetadata(): Promise<Metadata> {
  return { title: { default: "Admin", template: "%s · Outlly admin" }, robots: { index: false, follow: false }, ...adminAppMeta((await cookies()).get(THEME_COOKIE)?.value) };
}
/** R1290: the console is an app, not a page: no pinch zoom (the web pages keep it, 1192). */
export const viewport: Viewport = { ...ADMIN_VIEWPORT };
export const dynamic = "force-dynamic";

/** What to check when the sweep this deployment relies on has gone quiet. */
const SWEEP_FIX: Record<SweeperHealth["source"], string> = {
  cron: "Check the minute cron (Vercel Crons tab, or the external pinger): it should call /api/cron/sweep every minute with the CRON_SECRET bearer token.",
  worker: "Check that the queue worker (npm run worker) is running and can reach Redis.",
  inproc: "The app server runs the sweep itself here, so restart it if this stays.",
};

function ago(ms: number) {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  // R1304: which console design this admin picked (cookie, path /admin). Classic is the default; Aurora is the second
  // design (components/admin/aurora). Same pages, same loaders, same APIs: only the shell around them changes.
  const design = readDesign((await cookies()).get(ADMIN_DESIGN_COOKIE)?.value);
  // R1522: Classic or Liquid Glass, this admin's own pick (My account > Console look).
  const look = readAdminUi((await cookies()).get(ADMIN_UI_COOKIE)?.value);
  const Shell = design === "aurora" ? AuroraShell : AdminShell;
  const [weak, openTickets, sweep, liveWaiting] = await Promise.all([
    usingDefaultPassword(admin.id),
    // The sidebar badge can lag a few seconds; it should not cost a database trip on every click.
    can(admin.role, "tickets") ? cached("admin:open-tickets", 15_000, () => db.ticket.count({ where: { status: { not: "resolved" } } })) : Promise.resolve(0),
    // Only the people who can fix it (integrations) see it. A failed check never blocks the panel.
    can(admin.role, "integrations") ? cached("admin:sweeper-health", 30_000, () => sweeperHealth()).catch(() => null) : Promise.resolve(null),
    // R1184: customers waiting for a specialist right now (cached 10 s in lib/support/live.ts).
    can(admin.role, "live") ? waitingCount().catch(() => 0) : Promise.resolve(0),
  ]);
  const late = sweep?.latePosts ?? 0;
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <ToastProvider>
      {/* R1378: <html data-area="admin"> before the first paint (the script) and on a client move (AdminArea); the
          other pages' script files are fetched once the console is idle (WarmChunks). */}
      <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: ADMIN_AREA_SCRIPT }} />
      <AdminArea />
      <WarmChunks />
      {/* R1623: keeps this admin's alert device registered on every page, not only on System Health and Live Support. */}
      <AdminPushBridge adminId={admin.id} />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground">
        Skip to main content
      </a>
      <AdminUiProvider style={look}>
      <Shell admin={{ name: admin.name, role: admin.role }} badges={{ tickets: openTickets, live: liveWaiting }}>
        {weak && (
          <div role="alert" className="mb-6 flex flex-wrap items-center gap-3 rounded-[20px] bg-warning/12 px-4 py-3 text-[13.5px] hairline">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden />
            <span className="min-w-[12rem] flex-1">You're still on the starter password. Anyone who guesses 4 digits gets in, so change it before going live.</span>
            <Link href="/admin/account" className="inline-flex min-h-11 items-center rounded-full bg-foreground px-3.5 py-1.5 text-[12.5px] font-semibold text-background">Change password</Link>
          </div>
        )}
        {sweep?.stale && (
          <div role="alert" className="mb-6 flex flex-wrap items-start gap-3 rounded-[20px] bg-warning/12 px-4 py-3 text-[13.5px] hairline">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
            <span className="min-w-0 flex-1 sm:min-w-[16rem]">
              <strong className="font-semibold">Scheduled posts aren't going out on time.</strong>{" "}
              The minute sweep {sweep.lastAt === null ? "has no recorded run yet" : `last ran ${ago(Date.now() - sweep.lastAt)}`}
              {late > 0 ? `, and ${late} scheduled post${late === 1 ? " is" : "s are"} overdue` : ""}. {SWEEP_FIX[sweep.source]}
            </span>
          </div>
        )}
        {/* R1378: one boundary for the whole panel instead of a route loading.tsx. The first page of a visit still
            streams in behind the skeleton; a move between pages keeps the page on screen until the next is ready. */}
        <Suspense fallback={<AdminLoading />}>{children}</Suspense>
      </Shell>
      </AdminUiProvider>
    </ToastProvider>
  );
}
