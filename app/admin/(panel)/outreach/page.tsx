import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/guard";
import { MetricGrid, PageHead, Pill, ago, fmtDate } from "@/components/admin/ui";
import { OutreachView } from "@/components/admin/OutreachView";
import { ENGINE_KEY, readEngine, totals } from "@/lib/outreach/shape";

export const metadata = { title: "Outreach inbox" };
export const dynamic = "force-dynamic";

const pct = (r: number | null) => (r === null ? "No sends yet" : `${Math.round(r * 100)}% reply rate`);

/** R1498: every outreach email and every reply in one place, newest replies first. */
export default async function Outreach() {
  await requireAdmin("growth");
  const [rows, groups, unread, setting] = await Promise.all([
    db.outreachLead.findMany({
      orderBy: [{ unread: "desc" }, { lastAt: "desc" }],
      take: 1000,
      select: { id: true, email: true, name: true, brand: true, kind: true, country: true, status: true, subject: true, snippet: true, unread: true, lastAt: true, _count: { select: { messages: true } } },
    }),
    db.outreachLead.groupBy({ by: ["status"], _count: { _all: true } }),
    db.outreachLead.count({ where: { unread: true } }),
    db.setting.findUnique({ where: { key: ENGINE_KEY } }),
  ]);
  const t = totals(Object.fromEntries(groups.map((g) => [g.status, g._count._all])), unread);
  const engine = readEngine(setting?.value);
  const tiles: [string, string | number, string?][] = [
    ["Contacted", t.contacted, pct(t.replyRate)],
    ["Replied", t.replied],
    ["Said no", t.saidNo],
    ["Bounced", t.bounced],
    ["Waiting to send", t.waiting],
  ];
  return (
    <>
      <PageHead
        eyebrow="Insights"
        title="Outreach inbox"
        live
        aside={engine ? <Pill tone={engine.enabled ? "ok" : "warn"}>{engine.enabled ? "Sending on" : "Sending paused"}</Pill> : undefined}
        body={
          engine
            ? `${engine.sentToday} of ${engine.cap} sent today. Last update from the outreach job ${ago(engine.ranAt)} (${fmtDate(engine.ranAt, true)}).${!engine.enabled && engine.pausedReason ? ` Paused: ${engine.pausedReason}.` : ""} Reply from your own mailbox; your reply shows here after the next run.`
            : "Nothing has arrived from the outreach job yet. Emails and replies show here after its next run."
        }
      />
      <MetricGrid as="dl" className="mb-6">
        {tiles.map(([k, v, sub]) => (
          <div key={k} className="h-full min-w-0 rounded-2xl bg-secondary/50 p-3">
            <dt className="ad-tile-label text-[12px] font-semibold text-muted-foreground" title={k}>{k}</dt>
            <dd className="ad-tile-value mt-1 font-display text-[1.9rem] font-bold leading-none tabular">{v}</dd>
            {sub && <dd className="mt-1.5 text-[12px] text-muted-foreground">{sub}</dd>}
          </div>
        ))}
      </MetricGrid>
      <OutreachView rows={rows.map((r) => ({ ...r, messages: r._count.messages, lastAt: r.lastAt.toISOString(), _count: undefined }))} />
    </>
  );
}
