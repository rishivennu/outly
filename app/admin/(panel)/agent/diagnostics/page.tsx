import Link from "next/link";
import { unstable_noStore as noStore } from "next/cache";
import { requireAdmin } from "@/lib/admin/guard";
import { SCAN, agentDiagnostics, type DiagTurn } from "@/lib/admin/agent-diagnostics";
import { AGENT_WINDOWS, WINDOW_LABEL, parseWindow } from "@/lib/agent/admin-core";
import { Card, CardTitle, Empty, PageHead, Pill } from "@/components/admin/ui";
import { FilterChips, SearchBox } from "@/components/admin/SearchBox";
import { LocalDate, LocalTime } from "@/components/admin/LocalTime";

export const metadata = { title: "Agent diagnostics" };
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const num = (n: number) => n.toLocaleString("en-IN");
const words = (k: string) => k.replace(/_/g, " ");
const show = (v: unknown) => (v === null || v === undefined ? "None" : JSON.stringify(v, null, 2));

function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0">
      <h4 className="mb-1 text-[12px] font-medium text-muted-foreground">{label}</h4>
      <pre tabIndex={0} aria-label={label} className="max-h-72 overflow-auto rounded-xl bg-secondary/40 p-2 text-[12px] leading-snug [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{show(value)}</pre>
    </div>
  );
}

function outcomeTone(o: Record<string, unknown> | null): "ok" | "warn" | "bad" | "muted" {
  const s = typeof o?.status === "string" ? o.status : "";
  return s === "done" ? "ok" : s === "failed" ? "bad" : s ? "warn" : "muted";
}

function Turn({ t }: { t: DiagTurn }) {
  const status = typeof t.outcome?.status === "string" ? t.outcome.status : "no outcome";
  const objective = typeof t.route?.objective === "string" ? t.route.objective : null;
  return (
    <Card className="mb-3" data-agent-diag-turn={t.correlationId}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-[13px] [overflow-wrap:anywhere]">{t.correlationId}</p>
          <p className="text-[12px] text-muted-foreground">
            <LocalDate at={t.startedAt} opts={{ day: "numeric", month: "short" }} /> <LocalTime at={new Date(t.startedAt)} seconds /> · {num(t.ms)} ms · {t.owner || "No email"} · {t.ownerId}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {objective && <Pill>{words(objective)}</Pill>}
          <Pill tone={outcomeTone(t.outcome)}>{words(status)}</Pill>
          {t.errors > 0 && <Pill tone="warn">{t.errors === 1 ? "1 problem" : `${num(t.errors)} problems`}</Pill>}
        </div>
      </div>
      {Object.keys(t.counts).length > 0 && (
        <p className="mt-2 text-[12.5px] tabular-nums">{Object.entries(t.counts).map(([k, v]) => `${words(k)} ${num(v)}`).join(" · ")}</p>
      )}
      <details className="mt-3">
        <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-lg text-[13px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Route, state, services and outcome</summary>
        <div className="mt-2 grid gap-3 lg:grid-cols-2">
          <Json label="Route output" value={t.route} />
          <Json label="Outcome" value={t.outcome} />
          <Json label="State before" value={t.stateBefore} />
          <Json label="State after" value={t.stateAfter} />
          <div className="lg:col-span-2">
            <Json label={`Service calls (${t.services.length})`} value={t.services} />
          </div>
          <div className="lg:col-span-2">
            <h4 className="mb-1 text-[12px] font-medium text-muted-foreground">Events ({t.events.length})</h4>
            <ol className="grid gap-1 text-[12px]">
              {t.events.map((e, i) => (
                <li key={i} className="flex min-w-0 flex-wrap gap-x-2">
                  <span className="font-mono text-muted-foreground">{e.type}</span>
                  {e.level !== "info" && <Pill tone={e.level === "error" ? "bad" : "warn"}>{e.level}</Pill>}
                  <span className="min-w-0 [overflow-wrap:anywhere]">{e.summary}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </details>
    </Card>
  );
}

/**
 * R1595 Admin > Agent > Diagnostics: each router v2 turn (one user message) by its correlation id. Only redacted
 * data: caption bodies are a length and a short hash, and tokens, emails and phone numbers never reach this page.
 */
export default async function AgentDiagnostics(props: { searchParams: Promise<{ window?: string; cid?: string; owner?: string }> }) {
  noStore();
  const sp = await props.searchParams;
  const admin = await requireAdmin("agent");
  const window = parseWindow(sp.window);
  const d = await agentDiagnostics({ window, role: admin.role, correlationId: sp.cid ?? null, ownerId: sp.owner ?? null });

  return (
    <>
      <PageHead
        tight
        eyebrow="Run"
        title="Agent diagnostics"
        body="What the agent understood and did on each message, by correlation id. Redacted: no captions, tokens, emails or phone numbers."
        actions={<FilterChips param="window" current={window} label="Window" options={AGENT_WINDOWS.map((w) => ({ value: w, label: WINDOW_LABEL[w] }))} />}
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SearchBox placeholder="Correlation id" param="cid" fit="chip" />
        <Link href="/admin/agent" className="inline-flex min-h-11 items-center text-[13px] font-medium underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Back to Agent</Link>
      </div>
      <Card className="mb-4">
        <CardTitle hint={`The latest ${d.turns.length} turns in the window, newest first, from the latest ${num(d.scanned)} log lines.`}>Turns</CardTitle>
        {d.capped && <p className="mb-2 text-[12.5px] text-warning-ink">Only the latest {num(SCAN)} log lines were read, so the oldest turn here may be missing its first steps. Narrow the window or search one correlation id.</p>}
        {d.turns.length === 0 && <Empty title="No agent turns in this window" body="Turns appear here once the router v2 logs them with a correlation id." />}
      </Card>
      {d.turns.map((t) => (
        <Turn key={t.correlationId} t={t} />
      ))}
    </>
  );
}
