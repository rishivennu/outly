import { requireAdmin } from "@/lib/admin/guard";
import { ERROR_KIND_FILTERS, ERROR_STATUSES, adminErrors, type ErrorKindFilter, type ErrorRow, type ErrorStatus } from "@/lib/errors/admin";
import { Card, Empty, MetricGrid, PageHead, Pill, ago, fmtDate } from "@/components/admin/ui";
import { AdminKpi } from "@/components/admin/motion/AdminKpi";
import { FilterChips, SearchBox } from "@/components/admin/SearchBox";
import { DataSwap } from "@/components/shared/DataSwap";
import { ResolveButton } from "@/components/admin/errors/ResolveButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Errors" };

const n = (x: number) => x.toLocaleString("en-IN");
const pick = <T extends string>(all: readonly T[], v: string | undefined, d: T): T => (all as readonly string[]).includes(v ?? "") ? (v as T) : d;

/** Fourteen days as small bars, oldest first; the tallest day is full height. */
function Bars({ bars }: { bars: number[] }) {
  const max = Math.max(1, ...bars);
  const total = bars.reduce((a, b) => a + b, 0);
  return (
    <span role="img" aria-label={`${n(total)} in the last 14 days`} className="flex h-7 items-end gap-[2px]">
      {bars.map((b, i) => (
        <span key={i} className={b ? "w-[5px] rounded-[2px] bg-destructive/70" : "w-[5px] rounded-[2px] bg-foreground/10"} style={{ height: `${b ? Math.max(18, Math.round((b / max) * 100)) : 12}%` }} />
      ))}
    </span>
  );
}

function Row({ r }: { r: ErrorRow }) {
  return (
    <li className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start" data-flip-id={r.id}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill tone={r.kind === "browser" ? "info" : "muted"}>{r.kind === "browser" ? "Browser" : "Server"}</Pill>
          <span className="font-mono text-[12px] text-muted-foreground">[{r.source}]</span>
          {r.backAgain && <Pill tone="bad">Back again</Pill>}
          {r.resolvedAt && <Pill tone="ok">Fixed</Pill>}
        </div>
        <p className="mt-1.5 break-words font-medium leading-snug">{r.title}</p>
        <p className="mt-1 text-[12.5px] text-muted-foreground">
          {r.path ? <span className="font-mono">{r.path}</span> : "No page"}
          {" · "}
          {n(r.count)} {r.count === 1 ? "time" : "times"}, last <span title={fmtDate(r.lastSeen, true)}>{ago(r.lastSeen)}</span>, first <span title={fmtDate(r.firstSeen, true)}>{ago(r.firstSeen)}</span>
        </p>
        {r.resolvedAt && (
          <p className="mt-1 text-[12px] text-muted-foreground">
            Fixed {fmtDate(r.resolvedAt, true)}{r.resolvedBy ? ` by ${r.resolvedBy}` : ""}{r.note ? `: ${r.note}` : ""}
          </p>
        )}
        <details className="mt-2 text-[12px]">
          <summary className="inline-flex min-h-9 cursor-pointer items-center text-muted-foreground underline-offset-2 hover:underline">Stack and last {r.hits.length === 1 ? "time" : `${r.hits.length} times`}</summary>
          {r.stack ? <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/60 p-3 text-[11px] leading-snug">{r.stack}</pre> : <p className="mt-2 text-muted-foreground">No stack was logged with this one.</p>}
          {r.hits.length > 0 && (
            <ul className="mt-2 space-y-1">
              {r.hits.map((h, i) => (
                <li key={i} className="flex flex-wrap gap-x-2 text-muted-foreground">
                  <span className="tabular-nums text-foreground">{fmtDate(h.at, true)}</span>
                  {h.path && <span className="font-mono">{h.path}</span>}
                  {h.digest && <span className="font-mono">Ref {h.digest}</span>}
                  {h.who && <span>{h.who.name} ({h.who.email})</span>}
                </li>
              ))}
            </ul>
          )}
        </details>
      </div>
      <div className="flex shrink-0 items-center gap-4 sm:flex-col sm:items-end sm:gap-2">
        <Bars bars={r.bars} />
        <span className="text-[12px] tabular-nums text-muted-foreground">{n(r.today)} today, {n(r.week)} this week</span>
        <ResolveButton id={r.id} title={r.title} resolved={!!r.resolvedAt} />
      </div>
    </li>
  );
}

/**
 * R1460: every error the servers logged and every error screen a browser showed, one row per bug, newest first.
 * Mark one fixed and it leaves Open; if it happens again after that it comes back, marked Back again.
 */
export default async function ErrorsAdmin(props: { searchParams: Promise<{ s?: string; k?: string; q?: string }> }) {
  await requireAdmin("health");
  const sp = await props.searchParams;
  const status = pick<ErrorStatus>(ERROR_STATUSES, sp.s, "open");
  const kind = pick<ErrorKindFilter>(ERROR_KIND_FILTERS, sp.k, "all");
  const q = sp.q?.trim().slice(0, 120) || "";
  const { rows, summary } = await adminErrors({ status, kind, q });
  return (
    <>
      <PageHead eyebrow="Run" title="Errors" body="What broke on servers and screens, one row per bug. Search the Ref from an error screen to find it." />
      <MetricGrid className="mb-4">
        <AdminKpi i={0} label="Open" value={n(summary.open)} tone={summary.open ? "bad" : undefined} hint="Bugs not marked fixed." />
        <AdminKpi i={1} label="New in 24 hours" value={n(summary.fresh)} hint="Bugs seen for the first time in the last 24 hours." />
        <AdminKpi i={2} label="Back again" value={n(summary.back)} tone={summary.back ? "bad" : undefined} hint="Marked fixed, then happened again." />
      </MetricGrid>
      <Card>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <FilterChips param="s" label="Status" current={status} options={[{ value: "open", label: "Open" }, { value: "resolved", label: "Resolved" }, { value: "all", label: "All" }]} />
            <FilterChips param="k" label="Where" current={kind} options={[{ value: "all", label: "Everywhere" }, { value: "server", label: "Server" }, { value: "browser", label: "Browser" }]} />
          </div>
          <SearchBox placeholder="Message, tag, page or Ref" />
        </div>
        <DataSwap k={`${status}|${kind}|${q}`}>
          {rows.length === 0 ? (
            <Empty
              title={q ? `No error matches "${q}"` : status === "open" ? "No open errors" : status === "resolved" ? "Nothing marked fixed yet" : "No errors recorded"}
              body={q ? "Try the message words, the [tag] or the page path." : "Errors show here a few seconds after they happen. Old ones are cleared after 90 days."}
            />
          ) : (
            <ul className="divide-y divide-border/60">
              {rows.map((r) => (
                <Row key={r.id} r={r} />
              ))}
            </ul>
          )}
        </DataSwap>
        <p className="mt-3 text-[12px] text-muted-foreground">Server errors come from the tagged error log lines and failed page loads; browser errors from the error screens. Keys, emails and card numbers are masked before saving. Occurrences are kept 14 days, day counts 30, rows 90.</p>
      </Card>
    </>
  );
}
