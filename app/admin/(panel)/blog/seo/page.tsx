import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { Card, CardTitle, Empty, ErrorState, PageHead, Pill, Table, Unavailable, ago, fmtDate } from "@/components/admin/ui";
import { AdminKpi } from "@/components/admin/motion/AdminKpi";
import { GscRefreshButton } from "@/components/admin/seo/SeoActions";
import { loadBlogSeo } from "@/lib/seo/blog-seo";
import { inspectionTone } from "@/lib/seo/blog-table";
import { INSPECT_MAX } from "@/lib/seo/gsc";

export const metadata = { title: "Blog SEO" };
export const dynamic = "force-dynamic";

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const n = (v: number) => Math.round(v).toLocaleString("en-IN");

/*
 * R1375: per-article numbers from Google Search Console (same service account as SEO and AI search), plus
 * Google's index status for the newest articles, so an article with no impressions says why. Nothing is estimated.
 */
export default async function BlogSeo() {
  await requireAdmin("content");
  const { gsc, table } = await loadBlogSeo();
  return (
    <>
      <PageHead eyebrow="Content Studio" title="SEO performance" body="Clicks, impressions, position and index status for each published article, from Google Search Console." />
      {!gsc.connected ? (
        <Card className="mb-4">
          <Unavailable reason={gsc.problem ?? "Search Console is not connected. Nothing here is estimated."} />
          <p className="mt-3 text-[13px] text-muted-foreground">The steps to connect it are on <a className="underline underline-offset-4" href="/admin/seo?tab=search">SEO and AI search</a>.</p>
        </Card>
      ) : (
        <Card className="mb-4">
          <CardTitle hint="Last 28 full days. Search Console data runs two to three days behind. Cached for six hours." action={<GscRefreshButton endpoint="/api/admin/blog/seo" />}>Articles in Google Search</CardTitle>
          {gsc.error && <ErrorState title="Search Console did not answer" body={gsc.error} className="mb-4" />}
          {table && gsc.report ? (
            <>
              <p className="mb-3 text-[12.5px] text-muted-foreground">{gsc.report.range.startDate} to {gsc.report.range.endDate}, read {ago(gsc.fetchedAt)}.</p>
              <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <AdminKpi i={0} label="Articles shown in search" value={`${table.totals.inSearch} of ${table.totals.published}`} />
                <AdminKpi i={1} label="Clicks" value={n(table.totals.clicks)} />
                <AdminKpi i={2} label="Impressions" value={n(table.totals.impressions)} />
                <AdminKpi i={3} label="Average position" value={table.totals.position ? table.totals.position.toFixed(1) : "none"} />
              </div>
              {table.articles.length === 0 ? (
                <Empty title="No published articles yet" body="Articles show here once they are published." />
              ) : (
                <>
                  <Table label="Articles" head={["Article", "Clicks", "Impressions", "CTR", "Position", "Google index"]} lead={0} align={[undefined, "right", "right", "right", "right", undefined]} minWidth={860}>
                    {table.articles.map((a) => {
                      const i = a.inspection;
                      return (
                        <tr key={a.id}>
                          <td className="max-w-[22rem]">
                            <Link href={`/admin/blog/review/${a.id}`} className="font-medium underline-offset-4 hover:underline">{a.title}</Link>
                            <div className="text-[12px] text-muted-foreground">
                              {a.publishedAt ? `Published ${fmtDate(a.publishedAt)}` : "Published"} · <a className="underline-offset-4 hover:underline" href={a.url} target="_blank" rel="noopener noreferrer">Open page</a>
                            </div>
                          </td>
                          <td className="text-right tabular-nums">{n(a.clicks)}</td>
                          <td className="text-right tabular-nums">{n(a.impressions)}</td>
                          <td className="text-right tabular-nums">{a.impressions ? pct(a.ctr) : "none"}</td>
                          <td className="text-right tabular-nums">{a.position ? a.position.toFixed(1) : "none"}</td>
                          <td className="max-w-[16rem]">
                            {!i ? (
                              <span className="text-[12.5px] text-muted-foreground">Not checked</span>
                            ) : "error" in i ? (
                              <span className="text-[12.5px] text-muted-foreground">Not checked: {i.error}</span>
                            ) : (
                              <>
                                <Pill tone={inspectionTone(i)}>{i.coverage}</Pill>
                                <div className="text-[12px] text-muted-foreground">{i.lastCrawl ? `Crawled ${ago(i.lastCrawl)}` : "Not crawled yet"}</div>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </Table>
                  <p className="mt-3 text-[12.5px] text-muted-foreground">An article with no impressions had no row in Search Console for these 28 days. Google index is Search Console&apos;s URL Inspection for the {INSPECT_MAX} newest articles.</p>
                </>
              )}
              {table.other.length > 0 && (
                <div className="mt-5">
                  <h3 className="mb-2 text-[14px] font-medium">Blog list and category pages</h3>
                  <Table label="Blog list and category pages" head={["Page", "Clicks", "Impressions", "CTR", "Position"]} lead={0} align={[undefined, "right", "right", "right", "right"]} minWidth={520}>
                    {table.other.map((r) => (
                      <tr key={r.path}><td className="max-w-[18rem] break-all">{r.path}</td><td className="text-right tabular-nums">{n(r.clicks)}</td><td className="text-right tabular-nums">{n(r.impressions)}</td><td className="text-right tabular-nums">{r.impressions ? pct(r.ctr) : "none"}</td><td className="text-right tabular-nums">{r.position ? r.position.toFixed(1) : "none"}</td></tr>
                    ))}
                  </Table>
                </div>
              )}
            </>
          ) : !gsc.error && <Empty title="No numbers yet" />}
        </Card>
      )}
      <p className="mt-4 text-[13px] text-muted-foreground">Search Console, AI referrals and page checks for the whole site are in <a className="underline-offset-4 hover:underline" href="/admin/seo?tab=search">SEO and AI search</a>.</p>
    </>
  );
}
