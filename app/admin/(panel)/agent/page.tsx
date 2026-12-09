import { requireAdmin } from "@/lib/admin/guard";
import { canChangeAgent } from "@/lib/admin/perms";
import { agentAdminConfig, agentAdminOverview } from "@/lib/agent/admin";
import { AGENT_WINDOWS, WINDOW_LABEL, parseWindow, type CountRow } from "@/lib/agent/admin-core";
import { Card, CardTitle, Empty, MetricGrid, PageHead, Pill, Table, fmtDate } from "@/components/admin/ui";
import { AdminKpi } from "@/components/admin/motion/AdminKpi";
import { FilterChips } from "@/components/admin/SearchBox";
import { LocalTime } from "@/components/admin/LocalTime";
import { AgentControls } from "@/components/admin/AgentControls";

export const metadata = { title: "Agent" };
export const dynamic = "force-dynamic";

const num = (n: number) => n.toLocaleString("en-IN");
const inr = (minor: number) => `₹${(minor / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const words = (k: string) => k.replace(/_/g, " ");
const countOf = (rows: CountRow[], key: string) => rows.find((r) => r.key === key)?.count ?? 0;

function Counts({ rows, label, empty }: { rows: CountRow[]; label: string; empty: string }) {
  if (rows.length === 0) return <Empty title={empty} />;
  return (
    <Table label={label} head={[label, "Count"]} align={[undefined, "right"]} minWidth={280}>
      {rows.map((r) => (
        <tr key={r.key}>
          <td className="font-medium capitalize">{words(r.key)}</td>
          <td className="text-right tabular-nums">{num(r.count)}</td>
        </tr>
      ))}
    </Table>
  );
}

/**
 * R1410 Admin > Agent: what the Outlly Agent did across every creator in a window, and the global switch. Counts,
 * statuses, scrubbed error reasons, cost and masked owner emails only: no message, reply, comment or caption text.
 */
export default async function AgentAdmin(props: { searchParams: Promise<{ window?: string }> }) {
  const sp = await props.searchParams;
  const admin = await requireAdmin("agent");
  const window = parseWindow(sp.window);
  const [o, cfg] = await Promise.all([agentAdminOverview(window, admin.role), agentAdminConfig()]);
  const done = countOf(o.steps.byStatus, "done");
  const failedRuns = countOf(o.runs.byStatus, "failed");

  return (
    <>
      <PageHead
        tight
        eyebrow="Run"
        title="Agent"
        body="What the agent did, where it failed and what it cost. Counts only: no message or reply text."
        actions={<FilterChips param="window" current={window} label="Window" options={AGENT_WINDOWS.map((w) => ({ value: w, label: WINDOW_LABEL[w] }))} />}
      />
      <p className="mb-4 text-[12.5px] text-muted-foreground">
        {WINDOW_LABEL[window]}, from {fmtDate(o.from, true)} IST · loaded <LocalTime at={new Date(o.to)} />
      </p>

      <AgentControls initial={cfg} canChange={canChangeAgent(admin.role)} />

      <MetricGrid className="mb-4">
        <AdminKpi i={0} label="Runs started" value={num(o.runs.total)} sub={`${num(o.runs.active)} active now · ${num(failedRuns)} failed`} hint="Agent runs created in the window. Active counts every run still planning, queued, running or waiting on the creator, whenever it started." />
        <AdminKpi i={1} label="Steps done" value={num(done)} sub={`of ${num(o.steps.total)} steps touched`} hint="A step is done only when the platform or the database confirmed it." />
        <AdminKpi i={2} label="Approvals waiting" value={num(o.approvals.pending)} sub={`${num(o.approvals.decided)} decided · ${num(o.approvals.expired)} expired`} hint="Pending is right now; decided and expired are in the window." />
        <AdminKpi i={3} label="Automatic replies" value={num(o.replies.automatic)} sub={`${num(o.replies.replied)} replies sent in all · ${num(o.replies.escalations)} escalated`} hint="Automatic = sent on autopilot (counted against the plan's monthly agent replies). Replies sent in all includes ones a person approved." />
        <AdminKpi i={4} label="AI cost" value={inr(o.ai.costInrMinor)} sub={`${num(o.ai.calls)} AI calls · ${num(o.ai.costEvents)} cost entries`} hint="Estimated from the cost ledger (feature agent). AI calls are counted on the runs started in the window." />
        <AdminKpi i={5} label="Creators with the agent on" value={num(o.owners.enabled)} sub={`${num(o.owners.withSettings)} set it up · ${num(o.owners.active)} ran it in the window`} hint="On = the creator's own agent switch is on and they have not pressed Stop. Their plan still decides whether it can run." />
      </MetricGrid>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle hint="Runs created in the window, by where they are now.">Runs by status</CardTitle>
          <Counts rows={o.runs.byStatus} label="Status" empty="No runs in this window" />
        </Card>
        <Card>
          <CardTitle hint="Steps updated in the window, by what the tool reported. Only ok means confirmed.">Steps by outcome</CardTitle>
          <Counts rows={o.steps.byOutcome} label="Outcome" empty="No steps in this window" />
        </Card>
      </div>

      <Card className="mb-4">
        <CardTitle hint="Failed and blocked steps in the window, grouped by their error. Links, emails, handles, quoted text and ids are replaced before they reach this page.">Failure reasons</CardTitle>
        {o.failures.length === 0 ? <Empty title="No failed or blocked steps" /> : (
          <Table label="Failure reasons" head={["Reason", "Steps"]} align={[undefined, "right"]} minWidth={420}>
            {o.failures.map((f) => (
              <tr key={f.reason}>
                <td className="max-w-[40rem] text-[13px] [overflow-wrap:anywhere]">{f.reason}</td>
                <td className="text-right tabular-nums">{num(f.count)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle hint="Approval requests created in the window, by kind.">Approvals by kind</CardTitle>
          <Counts rows={o.approvals.byKind} label="Kind" empty="No approval requests in this window" />
        </Card>
        <Card>
          <CardTitle hint="Creators who pressed Stop. Stopped now counts every creator whose agent is still stopped.">Emergency stops</CardTitle>
          <Table label="Emergency stops" head={["", "Count"]} align={[undefined, "right"]} minWidth={280}>
            <tr><td className="font-medium">Stopped now</td><td className="text-right tabular-nums">{num(o.stops.stoppedNow)}</td></tr>
            <tr><td className="font-medium">Stopped in the window</td><td className="text-right tabular-nums">{num(o.stops.stoppedInWindow)}</td></tr>
            <tr><td className="font-medium">Stop events in the window</td><td className="text-right tabular-nums">{num(o.stops.stopEvents)}</td></tr>
          </Table>
        </Card>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle hint="Failed replies by platform, plus the platform named on the latest 200 failed steps.">Errors by platform</CardTitle>
          <Counts rows={o.platformErrors} label="Platform" empty="No platform errors in this window" />
        </Card>
        <Card>
          <CardTitle hint="Estimated cost of the agent's AI calls, by provider, from the cost ledger.">AI cost by provider</CardTitle>
          {o.ai.byProvider.length === 0 ? <Empty title="No agent AI cost recorded in this window" /> : (
            <Table label="AI cost by provider" head={["Provider", "Entries", "Cost"]} align={[undefined, "right", "right"]} minWidth={320}>
              {o.ai.byProvider.map((p) => (
                <tr key={p.provider}>
                  <td className="font-medium capitalize">{p.provider}</td>
                  <td className="text-right tabular-nums">{num(p.events)}</td>
                  <td className="text-right tabular-nums">{inr(p.inrMinor)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>

      <Card>
        <CardTitle hint="The ten owners with the most runs in the window. Emails are masked unless you are a super admin.">Top owners by runs</CardTitle>
        {o.topOwners.length === 0 ? <Empty title="Nobody ran the agent in this window" /> : (
          <Table label="Top owners by runs" head={["Owner", "Runs", "Failed"]} align={[undefined, "right", "right"]} minWidth={420}>
            {o.topOwners.map((t) => (
              <tr key={t.id}>
                <td><div className="font-medium">{t.email || "No email"}</div><div className="text-[12px] text-muted-foreground">{t.id}</div></td>
                <td className="text-right tabular-nums">{num(t.runs)}</td>
                <td className="text-right tabular-nums">{t.failed ? <Pill tone="warn">{num(t.failed)}</Pill> : "0"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
