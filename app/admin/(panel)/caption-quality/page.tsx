import { requireAdmin } from "@/lib/admin/guard";
import { db } from "@/lib/db";
import { Card, CardTitle, Empty, MetricGrid, PageHead, Pill, Table } from "@/components/admin/ui";
import { FilterSelect } from "@/components/admin/SearchBox";
import { goldenReport, summarize } from "@/lib/ai/quality-core";
import { clicheHits } from "@/lib/ai/cliche-core";
import { REDO_REASONS } from "@/lib/ai/redo-core";

export const metadata = { title: "Caption quality" };
export const dynamic = "force-dynamic";

const RANGES = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

const REASON_LABEL: Record<string, string> = { ...Object.fromEntries(REDO_REASONS.map((r) => [r.id, r.label])), none: "Just a new one" };
const show = (n: number | null, unit = "%") => (n === null ? "None yet" : `${n}${unit}`);

/**
 * R1547: how good Outlly's captions are, from what creators did with them (CaptionSignal): kept as written, edited,
 * replaced or regenerated, per model, why they were turned down, and the cliches still slipping through. R1546: the
 * golden set run against today's guard.
 */
export default async function CaptionQuality(props: { searchParams: Promise<{ days?: string }> }) {
  const sp = await props.searchParams;
  await requireAdmin("users");
  const days = RANGES.some((r) => r.value === sp.days) ? Number(sp.days) : 30;
  const since = new Date(Date.now() - days * 86_400_000);
  const [rows, slipped] = await Promise.all([
    db.captionSignal.findMany({ where: { createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 20_000, select: { kind: true, model: true, aiKey: true, reason: true, editRatio: true, cliches: true, surface: true } }),
    db.captionSignal.findMany({ where: { createdAt: { gte: since }, kind: "generated", cliches: { gt: 0 } }, orderBy: { createdAt: "desc" }, take: 300, select: { aiText: true } }),
  ]);
  const s = summarize(rows);
  const golden = goldenReport();
  const cliches = new Map<string, number>();
  for (const r of slipped) for (const c of clicheHits(r.aiText ?? "")) cliches.set(c, (cliches.get(c) ?? 0) + 1);
  const topCliches = [...cliches.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const tiles = [
    { label: "Kept as written", value: show(s.kept), hint: `${s.launched} launch${s.launched === 1 ? "" : "es"} with an Outlly caption` },
    { label: "Edited", value: show(s.edited), hint: s.avgEdit === null ? "No edits yet" : `${s.avgEdit}% of words changed on average` },
    { label: "Replaced", value: show(s.replaced), hint: "They wrote their own instead" },
    { label: "Regenerated", value: show(s.redo), hint: `${s.regenerated} of ${s.generated} captions written` },
    { label: "With a cliche", value: show(s.cliche), hint: "Written captions the guard let through" },
  ];
  return (
    <>
      <PageHead eyebrow="Run" title="Caption quality" body="What creators do with Outlly's captions: kept, edited, replaced or regenerated, by model, and why." />
      <Card className="mb-4">
        <FilterSelect param="days" label="Range" current={String(days)} options={RANGES} />
      </Card>

      <MetricGrid className="mb-4">
        {tiles.map((t) => (
          <Card key={t.label} className="h-full p-4 sm:p-5">
            <p className="ad-tile-label text-[12px] font-medium text-muted-foreground" title={t.label}>
              {t.label}
            </p>
            <p className="ad-tile-value mt-1 font-display text-[1.6rem] font-bold tabular-nums">{t.value}</p>
            <p className="ad-tile-sub text-[12px] text-muted-foreground" title={t.hint}>
              {t.hint}
            </p>
          </Card>
        ))}
      </MetricGrid>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="lg:col-span-2">
          <CardTitle hint="A launch counts for the model that wrote the caption it started from.">By model</CardTitle>
          {s.byModel.length === 0 ? (
            <Empty title="No captions yet" body="Rows show here once Outlly writes captions from videos or photos." />
          ) : (
            <Table label="Caption quality by model" head={["Model", "Written", "Launched", "Kept", "Edited", "Replaced", "Regenerated", "Cliche"]} minWidth={760}>
              {s.byModel.map((m) => (
                <tr key={m.model}>
                  <td className="max-w-[260px] truncate font-medium">{m.model}</td>
                  <td className="tabular-nums">{m.generated}</td>
                  <td className="tabular-nums">{m.launched}</td>
                  <td className="tabular-nums">{m.kept === null ? "None yet" : <Pill tone={m.kept >= 50 ? "ok" : m.kept >= 25 ? "warn" : "bad"}>{m.kept}%</Pill>}</td>
                  <td className="tabular-nums">{show(m.edited)}</td>
                  <td className="tabular-nums">{show(m.replaced)}</td>
                  <td className="tabular-nums">{show(m.redo)}</td>
                  <td className="tabular-nums">{show(m.cliche)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <Card>
          <CardTitle hint="What creators picked when they asked for a new caption.">Why captions were turned down</CardTitle>
          {s.reasons.length === 0 ? (
            <Empty title="No regenerates yet" body="Reasons show here once creators ask for a new caption." />
          ) : (
            <ul className="grid gap-2 text-[13.5px]">
              {s.reasons.map((r) => (
                <li key={r.reason} className="flex items-baseline justify-between gap-2">
                  <span>{REASON_LABEL[r.reason] ?? r.reason}</span>
                  <span className="tabular-nums text-muted-foreground">{r.n}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardTitle hint="In captions written in this range (the newest 300 with one).">Cliches that slipped through</CardTitle>
          {topCliches.length === 0 ? (
            <Empty title="None found" body="No written caption in this range has a phrase from the cliche list." />
          ) : (
            <ul className="grid gap-2 text-[13.5px]">
              {topCliches.map(([c, n]) => (
                <li key={c} className="flex items-baseline justify-between gap-2">
                  <span>&ldquo;{c}&rdquo;</span>
                  <span className="tabular-nums text-muted-foreground">{n}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="lg:col-span-2">
          <CardTitle hint="Made-up posts with a good caption and the generic ones models write. Runs on every page load against the guard that is live now.">Golden set</CardTitle>
          <ul className="grid gap-2 text-[13.5px]">
            <li className="flex items-baseline justify-between gap-2">
              <span>Generic captions turned down</span>
              <Pill tone={golden.caught === golden.generic ? "ok" : "bad"}>
                {golden.caught} of {golden.generic}
              </Pill>
            </li>
            <li className="flex items-baseline justify-between gap-2">
              <span>Good captions let through</span>
              <Pill tone={golden.passed === golden.good ? "ok" : "bad"}>
                {golden.passed} of {golden.good}
              </Pill>
            </li>
            <li className="flex items-baseline justify-between gap-2">
              <span>Good scored above generic</span>
              <Pill tone={golden.ranked === golden.generic ? "ok" : "warn"}>
                {golden.ranked} of {golden.generic}
              </Pill>
            </li>
          </ul>
          {golden.misses.length > 0 && (
            <ul className="mt-3 grid gap-1 text-[12.5px] text-muted-foreground">
              {golden.misses.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
