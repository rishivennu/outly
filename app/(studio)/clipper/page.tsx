import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { listJobs } from "@/lib/clipper/jobs";
import { accountView } from "@/lib/services";
import { entitlements } from "@/lib/billing/entitlements";
import { exportMaxP } from "@/lib/editor/doc-core";
import { safeTz } from "@/lib/pip/range";
import { ClipperStudio } from "@/components/clipper/ClipperStudio";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Clipper" };
}

/**
 * R1322: the AI Shorts Clipper. The job list comes with the first paint; this tab transcribes, the server renders
 * (R1361), and both report through /api/clipper. `?job=<id>` opens one job.
 */
export default async function ClipperPage(props: { searchParams: Promise<{ job?: string }> }) {
  const search = await props.searchParams;
  const user = (await getCurrentUser())!;
  // R1590: the plan's largest export (the parts are made up to it), and where a series can be scheduled to: every
  // account this person may post to (a member only theirs), as the batch planner reads them.
  const [jobs, e, accounts] = await Promise.all([
    listJobs(user.id, { limit: 20 }).catch(() => []),
    entitlements(user.id),
    db.socialAccount.findMany({ where: { userId: user.id, status: { not: "disconnected" }, ...(user.scope ? { id: { in: user.scope } } : {}) }, orderBy: { createdAt: "asc" } }),
  ]);
  const openId = typeof search.job === "string" && search.job.length <= 64 ? search.job : null;
  return (
    // R1406: the same page frame as every other studio page (gutter, top space, foot room); it had none, so the
    // content sat on the screen edge on phones and the videos column ran into the right edge on the desk.
    <div className="page-frame space-y-5 pb-16 pt-8 lg:pt-14">
      {/* R1509: the studio lays the heading out beside its New video action, so it comes in as a prop. */}
      <ClipperStudio
        initialJobs={jobs}
        openId={openId}
        maxP={exportMaxP(e.planSlug, e.editorExportP)}
        accounts={accounts.map(accountView)}
        tz={safeTz(user.timezone)}
        noX={e.xPostLimit < 0 ? e.planName : null}
        header={
          <header className="min-w-0 max-w-2xl">
            <h1 className="display st-title">Clipper</h1>
            <p className="mt-1 text-[14px] text-muted-foreground pwa:hidden">Long video in, ranked short clips out, each with a reason. You keep, trim and reframe them; posting goes through Create.</p>
          </header>
        }
      />
    </div>
  );
}
