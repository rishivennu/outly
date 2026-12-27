import { unstable_noStore as noStore } from "next/cache";
import { requireAdmin } from "@/lib/admin/guard";
import { mbps, parseUploadWindow, uploadDiagnostics, UPLOAD_WINDOWS, type Speed, type UploadWindow } from "@/lib/admin/upload-diagnostics";
import { Card, CardTitle, Empty, PageHead, Table } from "@/components/admin/ui";
import { FilterChips } from "@/components/admin/SearchBox";
import { LocalDate, LocalTime } from "@/components/admin/LocalTime";

export const metadata = { title: "Uploads" };
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

const WINDOW_LABEL: Record<UploadWindow, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
const num = (n: number) => n.toLocaleString("en-IN");
const dash = <span className="text-muted-foreground">-</span>;
const rate = (v: number | null) => (v == null ? dash : `${v.toFixed(1)} Mbps`);
const pct = (v: number | null) => (v == null ? dash : `${(v * 100).toFixed(1)}%`);
const dur = (ms: number | null) => (ms == null ? dash : ms < 1000 ? `${Math.round(ms)} ms` : ms < 120_000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 60_000).toFixed(1)} min`);
const mb = (b: bigint | null) => (b == null ? dash : `${(Number(b) / 1_000_000).toFixed(1)} MB`);

const SPEED_HEAD = ["Uploads", "Finished", "Cancelled", "Success", "p50 speed", "p90 speed", "p50 time", "p90 time"];
function SpeedCells({ s }: { s: Speed }) {
  return (
    <>
      <td className="tabular-nums">{num(s.n)}</td>
      <td className="tabular-nums">{num(s.finished)}</td>
      <td className="tabular-nums">{num(s.aborted)}</td>
      <td className="tabular-nums">{pct(s.successRate)}</td>
      <td className="tabular-nums">{rate(s.p50Mbps)}</td>
      <td className="tabular-nums">{rate(s.p90Mbps)}</td>
      <td className="tabular-nums">{dur(s.p50Ms)}</td>
      <td className="tabular-nums">{dur(s.p90Ms)}</td>
    </>
  );
}

function Breakdown({ title, rows }: { title: string; rows: Array<{ key: string } & Speed> }) {
  return (
    <Card className="mb-4">
      <CardTitle>{title}</CardTitle>
      {rows.length ? (
        <Table label={`Uploads ${title.toLowerCase()}`} mobile="scroll" minWidth={820} head={[title.replace(/^By /, ""), ...SPEED_HEAD]}>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="text-left font-medium">{r.key}</th>
              <SpeedCells s={r} />
            </tr>
          ))}
        </Table>
      ) : (
        <Empty title="No uploads in this window" />
      )}
    </Card>
  );
}

/** R1596 Admin > Uploads: speed and reliability of real uploads, by size, device and network, with each job's correlation id. */
export default async function UploadsPage(props: { searchParams: Promise<{ window?: string }> }) {
  noStore();
  await requireAdmin("health");
  const window = parseUploadWindow((await props.searchParams).window);
  const d = await uploadDiagnostics(window);
  const s = d.summary;
  return (
    <>
      <PageHead
        eyebrow="Run"
        title="Uploads"
        body={`Speed is file size over the upload phase. Success leaves out uploads the user cancelled. ${num(s.open)} uploads have not finished yet.${d.capped ? " Showing the newest 20,000 only." : ""}`}
        actions={<FilterChips param="window" current={window} label="Window" options={(Object.keys(UPLOAD_WINDOWS) as UploadWindow[]).map((w) => ({ value: w, label: WINDOW_LABEL[w] }))} />}
      />
      <Card className="mb-4">
        <CardTitle>All uploads</CardTitle>
        <Table label="All uploads" mobile="scroll" minWidth={820} head={["", ...SPEED_HEAD, "Retries per GB"]}>
          <tr>
            <th scope="row" className="text-left font-medium">All</th>
            <SpeedCells s={s.total} />
            <td className="tabular-nums">{s.retriesPerGb == null ? dash : s.retriesPerGb.toFixed(2)}</td>
          </tr>
        </Table>
      </Card>
      <Card className="mb-4">
        <CardTitle hint="Finished uploads only. Processing is from upload complete to video ready, as the browser saw it.">Where the time goes</CardTitle>
        <Table label="Phase times" mobile="scroll" minWidth={520} head={["Phase", "p50", "p90"]}>
          <tr><th scope="row" className="text-left font-medium">Upload</th><td className="tabular-nums">{dur(s.phases.uploadP50)}</td><td className="tabular-nums">{dur(s.phases.uploadP90)}</td></tr>
          <tr><th scope="row" className="text-left font-medium">Server complete</th><td className="tabular-nums">{dur(s.phases.serverCompleteP50)}</td><td className="tabular-nums">{dur(s.phases.serverCompleteP90)}</td></tr>
          <tr><th scope="row" className="text-left font-medium">Processing</th><td className="tabular-nums">{dur(s.phases.processingP50)}</td><td className="tabular-nums">{dur(s.phases.processingP90)}</td></tr>
        </Table>
      </Card>
      <Breakdown title="By size" rows={s.bySize} />
      <Breakdown title="By platform" rows={s.byPlatform} />
      <Breakdown title="By browser" rows={s.byBrowser} />
      <Breakdown title="By network" rows={s.byNetwork} />
      <Card className="mb-4">
        <CardTitle hint="Failed uploads by code. Cancels are counted in the tables above.">Failures</CardTitle>
        {s.failures.length ? (
          <Table label="Failure codes" mobile="scroll" minWidth={360} head={["Code", "Uploads"]}>
            {s.failures.map((f) => (
              <tr key={f.code}>
                <th scope="row" className="text-left font-mono text-[12.5px] font-medium">{f.code}</th>
                <td className="tabular-nums">{num(f.n)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty title="No failed uploads in this window" />
        )}
      </Card>
      <Card>
        <CardTitle hint="Newest first. The correlation id is the x-upload-id the browser sends, or m:<media id> when it sent none.">Last 50 uploads</CardTitle>
        {d.recent.length ? (
          <Table label="Last 50 uploads" mobile="scroll" minWidth={1100} head={["When", "Correlation id", "Status", "Size", "Speed", "Upload", "Retries", "Platform", "Browser", "Network", "Mode"]}>
            {d.recent.map((r) => (
              <tr key={r.correlationId + r.createdAt.toISOString()}>
                <td className="whitespace-nowrap text-[12.5px]"><LocalDate at={r.createdAt} opts={{ day: "numeric", month: "short" }} /> <LocalTime at={r.createdAt} /></td>
                <th scope="row" className="text-left font-mono text-[12px] font-medium">{r.correlationId}</th>
                <td>{r.status}{r.failureCode ? ` (${r.failureCode})` : ""}</td>
                <td className="tabular-nums">{mb(r.bytes)}</td>
                <td className="tabular-nums">{r.status === "ok" ? rate(mbps(r)) : dash}</td>
                <td className="tabular-nums">{dur(r.uploadMs)}</td>
                <td className="tabular-nums">{r.retries ?? dash}</td>
                <td>{r.platform ?? dash}</td>
                <td>{r.browser ?? dash}</td>
                <td>{r.effectiveType ?? dash}</td>
                <td>{r.mode ?? dash}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty title="No uploads in this window" body="Rows arrive from every direct upload." />
        )}
      </Card>
    </>
  );
}
