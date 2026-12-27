import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { canChangeAgent } from "@/lib/admin/perms";
import { agentAdminConfig, agentAdminOverview } from "@/lib/agent/admin";
import { AGENT_WINDOWS, WINDOW_LABEL, fmtSeconds, parseWindow, type CountRow } from "@/lib/agent/admin-core";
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
const pct = (n: number | null) => (n === null ? "No data" : `${n}%`);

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
 * R1565: the same for work on existing posts (tasks, bulk changes, undo) and its trace: request kind, tools and
 * counts, never the creator's words or a caption.
 */
export default async function AgentAdmin(props: { searchParams: Promise<{ window?: string }> }) {
  const sp = await props.searchParams;
  const admin = await requireAdmin("agent");
  const window = parseWindow(sp.window);
  const [o, cfg] = await Promise.all([agentAdminOverview(window, admin.role), agentAdminConfig()]);
  const done = countOf(o.steps.byStatus, "done");
  const failedRuns = countOf(o.runs.byStatus, "failed");
  const t = o.tasks;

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

      <p className="mb-4 text-[13px]">
        <Link href="/admin/agent/diagnostics" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Diagnostics: each message by correlation id</Link>
      </p>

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

      <h2 className="mb-3 mt-8 text-[15px] font-semibold">Work on existing posts</h2>
      <p className="mb-4 text-[12.5px] text-muted-foreground">Requests to find, change or undo posts that already exist (bulk captions, hashtags, titles, times). Request kinds, tools and counts only.</p>

      <MetricGrid className="mb-4">
        <AdminKpi i={0} label="Requests" value={num(t.total)} sub={`${num(countOf(t.byStatus, "completed"))} completed · ${num(countOf(t.byStatus, "partial"))} partial · ${num(countOf(t.byStatus, "failed"))} failed`} hint="Tasks about existing posts started in the window. A follow-up message (this week, yes, undo) belongs to its task and is not counted again." />
        <AdminKpi i={1} label="Clarification rate" value={pct(t.clarificationRate)} sub={`${num(t.clarified)} of ${num(t.total)} asked a question`} hint="Share of tasks where the agent had to ask at least one question before it could go on." />
        <AdminKpi i={2} label="Average duration" value={fmtSeconds(t.avgSeconds)} sub="start to finish, finished tasks" hint="From the first message of a task to its end, over the latest 1,000 tasks in the window that finished. Includes the time the creator took to approve." />
        <AdminKpi i={3} label="Approval rate" value={pct(t.operations.approvalRate)} sub={`${num(t.operations.approved)} approved · ${num(t.operations.declined)} cancelled or replaced`} hint="Previews the creator approved, out of the previews that were approved, cancelled or replaced by a new one. Previews still waiting are left out." />
        <AdminKpi i={4} label="Changes written" value={num(t.operations.changed)} sub={`${num(t.operations.failed)} failed · ${num(t.operations.undone)} changes undone`} hint="Posts changed by approved bulk changes started in the window, the posts that failed, and how many bulk changes were undone in the window." />
        <AdminKpi i={5} label="AI calls to understand" value={num(t.aiCalls)} sub={`${num(countOf(t.bySource, "rules"))} by rules · ${num(countOf(t.bySource, "model"))} by a model`} hint="Most requests are understood by rules with no AI call. A model is asked only when the rules do not recognise the message; its cost is in the AI cost card above." />
        <AdminKpi i={6} label="Task AI cost" value={inr(t.costInrMinor)} sub={`${num(t.tokensIn)} tokens in · ${num(t.tokensOut)} tokens out`} hint="Estimated from the cost ledger for the model calls made during task turns in the window: understanding a message and writing captions. Part of the AI cost card above, not on top of it." />
        <AdminKpi i={7} label="Ran without asking" value={num(t.operations.auto)} sub="small reversible edits" hint="Changes applied without a yes because the creator chose Auto-run reversible edits in their agent settings. Each one was previewed, is listed in the trace and can be undone." />
      </MetricGrid>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle hint="Tasks started in the window, by where they are now.">Tasks by status</CardTitle>
          <Counts rows={t.byStatus} label="Status" empty="No tasks in this window" />
        </Card>
        <Card>
          <CardTitle hint="What the creator asked for, as the agent understood it.">Tasks by request</CardTitle>
          <Counts rows={t.byIntent} label="Request" empty="No tasks in this window" />
        </Card>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle hint="Tools named in the plans of the latest 1,000 tasks in the window.">Top tools</CardTitle>
          <Counts rows={t.topTools} label="Tool" empty="No tool ran in this window" />
        </Card>
        <Card>
          <CardTitle hint="Bulk changes prepared in the window, by where they are now. Preview means the creator has not answered yet.">Bulk changes by status</CardTitle>
          <Counts rows={t.operations.byStatus} label="Status" empty="No bulk changes in this window" />
        </Card>
      </div>

      <Card className="mb-4">
        <CardTitle hint="Posts a bulk change could not write, grouped by reason. Links, emails, handles, quoted text and ids are replaced before they reach this page.">Tool failures</CardTitle>
        {t.toolFailures.length === 0 ? <Empty title="No failed changes" /> : (
          <Table label="Tool failures" head={["Reason", "Posts"]} align={[undefined, "right"]} minWidth={420}>
            {t.toolFailures.map((f) => (
              <tr key={f.reason}>
                <td className="max-w-[40rem] text-[13px] [overflow-wrap:anywhere]">{f.reason}</td>
                <td className="text-right tabular-nums">{num(f.count)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card>
        <CardTitle hint="The latest 30 tasks in the window: the kind of request, the tools that ran and the counts. The creator's words, captions and post titles are never loaded here.">Trace</CardTitle>
        {t.trace.length === 0 ? <Empty title="No tasks in this window" /> : (
          <Table label="Task trace" head={["Started", "Owner", "Request", "Status", "Tools", "Result", "Turns", "Tokens", "Cost", "Took"]} align={[undefined, undefined, undefined, undefined, undefined, undefined, "right", "right", "right", "right"]} minWidth={1120}>
            {t.trace.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap text-[13px]">{fmtDate(r.createdAt, true)}</td>
                <td><div className="font-medium">{r.owner || "No email"}</div><div className="text-[12px] text-muted-foreground">{r.id}</div></td>
                <td className="text-[13px] capitalize">{words(r.intent)}<div className="text-[12px] normal-case text-muted-foreground">understood by {r.source === "model" ? "a model" : "rules"}</div></td>
                <td><Pill tone={r.status === "failed" ? "bad" : r.status === "partial" || r.status === "paused" ? "warn" : r.status === "completed" ? "ok" : "muted"}>{words(r.status)}</Pill>{r.error && <div className="mt-1 max-w-[16rem] text-[12px] text-muted-foreground [overflow-wrap:anywhere]">{r.error}</div>}</td>
                <td className="max-w-[16rem] text-[12px] [overflow-wrap:anywhere]">{r.tools.length ? r.tools.join(" > ") : "None"}</td>
                <td className="text-[12px] tabular-nums">
                  {r.operation ? (
                    <>
                      {num(r.operation.matched)} matched · {num(r.operation.changed)} changed
                      {r.operation.already > 0 && ` · ${num(r.operation.already)} already`}
                      {r.operation.skipped > 0 && ` · ${num(r.operation.skipped)} skipped`}
                      {r.operation.flagged > 0 && ` · ${num(r.operation.flagged)} over a limit`}
                      {r.operation.failed > 0 && ` · ${num(r.operation.failed)} failed`}
                      {r.operation.undone && " · undone"}
                      {r.operation.auto && " · ran without asking"}
                    </>
                  ) : "No change"}
                </td>
                <td className="text-right tabular-nums">{num(r.turns)}{r.clarifications > 0 && <span className="text-[12px] text-muted-foreground"> ({num(r.clarifications)} asked)</span>}</td>
                <td className="whitespace-nowrap text-right text-[13px] tabular-nums">{r.tokensIn + r.tokensOut > 0 ? <>{num(r.tokensIn)} in<div className="text-[12px] text-muted-foreground">{num(r.tokensOut)} out</div></> : "0"}</td>
                <td className="whitespace-nowrap text-right tabular-nums">{r.costInrMinor > 0 ? inr(r.costInrMinor) : "₹0"}</td>
                <td className="whitespace-nowrap text-right tabular-nums">{fmtSeconds(r.seconds)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
