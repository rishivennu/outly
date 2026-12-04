import { Card, CardTitle, Empty, Pill, Table, Unavailable, ErrorState, fmtDate, ago } from "@/components/admin/ui";
import { AdminKpi } from "@/components/admin/motion/AdminKpi";
import { DESCRIPTION_MAX, TITLE_MAX, type PageResult } from "@/lib/seo/page-check";
import { missingTypes } from "@/lib/seo/schema-check";
import { CRAWLERS, CRAWLER_USE_LABEL } from "@/lib/seo/crawlers";
import { ENGINES, accuracyLabel, engineLabel, gridKey, type RunView } from "@/lib/seo/visibility";
import type { Finding } from "@/lib/seo/content-audit";
import type { FileStatus, Snapshot } from "@/lib/seo/snapshot";
import type { GscCache } from "@/lib/seo/gsc";
import type { ReferralRow } from "@/lib/seo/ai-referrals";
import { CrawlerSwitch, GscRefreshButton, IndexNowButton } from "./SeoActions";
import { DeleteRunButton, RecordRunButton } from "./VisibilityLog";

const LINK = "underline-offset-4 hover:underline";
const BTN = "inline-flex h-9 items-center rounded-full px-3.5 text-[13px] border border-border/60 hover:bg-secondary";
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const n = (v: number) => Math.round(v).toLocaleString("en-IN");

/** Where the words of a page are written, so the admin knows what to change and who reviews it. */
export function textSource(path: string): string {
  if (path === "/") return "app/(marketing)/page.tsx, copy in lib/marketing/content.ts";
  if (path.startsWith("/guides/")) return "lib/marketing/guides.ts";
  if (path.startsWith("/compare")) return "lib/marketing/compare.ts";
  if (path.startsWith("/blog/")) return "Admin > Blog library (title, SEO title and meta description per article)";
  return `The page file for ${path} under app/ (its metadata export)`;
}

export function LastRun({ snap }: { snap: Snapshot | null }) {
  if (!snap) return <p className="text-[12.5px] text-muted-foreground">No check has run yet. Run check loads each public page once, one at a time.</p>;
  return (
    <p className="text-[12.5px] text-muted-foreground">
      Last check <time dateTime={snap.ranAt}>{fmtDate(snap.ranAt, true)}</time> ({ago(snap.ranAt)}) against {snap.base}: {snap.pages.length} pages in {Math.round(snap.ms / 1000)} s.
      {snap.capped && " The list is longer than 80 pages; the newest articles past that were left out."}
      {snap.stopped && " The run stopped early to stay under the time limit; run it again for the rest."}
    </p>
  );
}

const Len = ({ text, max }: { text: string; max: number }) =>
  text ? <><div className="line-clamp-2 max-w-[22rem]">{text}</div><div className={`text-[12px] ${text.length > max ? "pill-ink-warn" : "text-muted-foreground"}`}>{text.length} characters</div></> : <Pill tone="warn">Missing</Pill>;

export function PagesTab({ pages, unchecked, off }: { pages: (PageResult & { label: string })[]; unchecked: string[]; off: { path: string; label: string }[] }) {
  const withProblems = pages.filter((p) => p.problems.length).length;
  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <AdminKpi i={0} label="Pages checked" value={n(pages.length)} hint="Static public pages plus the newest published articles, at most 80 a run." />
        <AdminKpi i={1} label="With problems" value={n(withProblems)} hint="Any line in the Problems column." />
        <AdminKpi i={2} label="Not answering 200" value={n(pages.filter((p) => p.status !== 200).length)} />
        <AdminKpi i={3} label="Thin pages" value={n(pages.filter((p) => p.status === 200 && p.words < 300).length)} hint="Under 300 words of visible text in the main area." />
      </div>
      <Card className="mb-4">
        <CardTitle hint={`Titles over ${TITLE_MAX} and descriptions over ${DESCRIPTION_MAX} characters may be cut in results. Editing page text is not part of this tab: static pages stay in code, each row says where.`}>Public pages</CardTitle>
        {pages.length === 0 ? <Empty title="Nothing checked yet" body="Run check reads every public page and stores what it found here." /> : (
          <Table label="Public pages" head={["Page", "Status", "Title", "Description", "Canonical and robots", "Structure", "Problems"]} lead={0} minWidth={1280}>
            {pages.map((p) => (
              <tr key={p.path}>
                <td>
                  <a className={`font-medium ${LINK}`} href={p.path} target="_blank" rel="noreferrer">{p.path}</a>
                  <div className="text-[12px] text-muted-foreground">{p.label}</div>
                  <div className="mt-1 text-[11.5px] text-muted-foreground">Text: {textSource(p.path)}</div>
                </td>
                <td><Pill tone={p.status === 200 ? "ok" : "bad"}>{p.status || "none"}</Pill>{p.error && <div className="text-[12px] text-muted-foreground">{p.error}</div>}</td>
                <td><Len text={p.title} max={TITLE_MAX} /></td>
                <td><Len text={p.description} max={DESCRIPTION_MAX} /></td>
                <td className="text-[12.5px]">
                  <div className="max-w-[16rem] break-all">{p.canonical || <Pill tone="warn">No canonical</Pill>}</div>
                  <div className="text-muted-foreground">robots: {p.robots || "not set (indexable)"}</div>
                </td>
                <td className="text-[12.5px] text-muted-foreground">
                  <div>{p.h1} h1 · {p.ogImage ? "og:image" : "no og:image"}</div>
                  <div>{n(p.words)} words · {p.linksOut} links out · {p.linksIn} in</div>
                  <div>JSON-LD: {p.jsonLdTypes.length ? p.jsonLdTypes.join(", ") : "none"}</div>
                </td>
                <td>{p.problems.length ? <ul className="grid gap-0.5 text-[12.5px]">{p.problems.map((x) => <li key={x}>{x}</li>)}</ul> : <Pill tone="ok">None</Pill>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {(unchecked.length > 0 || off.length > 0) && (
        <Card className="mb-4">
          <CardTitle>Not in the last check</CardTitle>
          <ul className="grid gap-1 text-[13px]">
            {unchecked.map((p) => <li key={p}><span className="font-medium">{p}</span> <span className="text-muted-foreground">added since the last run</span></li>)}
            {off.map((p) => <li key={p.path}><span className="font-medium">{p.path}</span> <span className="text-muted-foreground">{p.label}: switched off in <a className={LINK} href="/admin/landing">Admin &gt; Landing page</a>, so it is not public</span></li>)}
          </ul>
        </Card>
      )}
    </>
  );
}

export type ProductData = {
  entity: string;
  valueProp: string;
  pillars: readonly { id: string; name: string; summary: string }[];
  features: readonly { id: string; name: string; pillar: string; summary: string; status: "live" | "limited" | "gated"; plans: string; platforms: string; limits: readonly string[]; source: string }[];
  limitations: readonly string[];
  qa: readonly { q: string; a: string }[];
};
const STATUS_TONE = { live: "ok", limited: "warn", gated: "info" } as const;

export function ProductTab({ d }: { d: ProductData }) {
  const pillar = (id: string) => d.pillars.find((p) => p.id === id)?.name ?? id;
  return (
    <>
      <Card className="mb-4" tone="flat">
        <p className="text-[13px]">Read only. These facts live in <code>lib/marketing/product.ts</code> and feed the public pages, <a className={LINK} href="/llms.txt">llms.txt</a>, <a className={LINK} href="/llms-full.txt">llms-full.txt</a> and the structured data, so a change goes through code review. Plan numbers come from <a className={LINK} href="/admin/pricing">Admin &gt; Pricing</a> and platform switches from <a className={LINK} href="/admin/platforms">Admin &gt; Social platforms</a>.</p>
      </Card>
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card><CardTitle>Entity definition</CardTitle><p className="text-[14px] leading-relaxed">{d.entity}</p></Card>
        <Card><CardTitle>Value proposition</CardTitle><p className="text-[14px] leading-relaxed">{d.valueProp}</p></Card>
      </div>
      <Card className="mb-4">
        <CardTitle>Pillars</CardTitle>
        <ul className="grid gap-2 sm:grid-cols-2">{d.pillars.map((p) => <li key={p.id} className="rounded-2xl bg-secondary/40 p-3"><div className="font-medium">{p.name}</div><p className="text-[12.5px] text-muted-foreground">{p.summary}</p></li>)}</ul>
      </Card>
      <Card className="mb-4">
        <CardTitle hint="Live: works on the plans named. Limited: works with a cap or on some accounts. Gated: built, waiting on a platform's approval or a switch.">Features</CardTitle>
        <Table label="Features" head={["Feature", "Pillar", "Status", "Plans", "Platforms", "Limits"]} lead={0} minWidth={980}>
          {d.features.map((f) => (
            <tr key={f.id}>
              <td><div className="font-medium">{f.name}</div><div className="text-[12px] text-muted-foreground">{f.summary}</div></td>
              <td className="text-[12.5px]">{pillar(f.pillar)}</td>
              <td><Pill tone={STATUS_TONE[f.status]}>{f.status}</Pill></td>
              <td className="text-[12.5px]">{f.plans}</td>
              <td className="text-[12.5px]">{f.platforms}</td>
              <td className="text-[12.5px] text-muted-foreground">{f.limits.length ? f.limits.join("; ") : "None noted"}</td>
            </tr>
          ))}
        </Table>
      </Card>
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card><CardTitle>Limitations</CardTitle><ul className="grid list-disc gap-1 pl-5 text-[13.5px]">{d.limitations.map((l) => <li key={l}>{l}</li>)}</ul></Card>
        <Card><CardTitle>Questions and answers</CardTitle><dl className="grid gap-3 text-[13.5px]">{d.qa.map((x) => <div key={x.q}><dt className="font-medium">{x.q}</dt><dd className="text-muted-foreground">{x.a}</dd></div>)}</dl></Card>
      </div>
    </>
  );
}

export function SchemaTab({ rows }: { rows: { path: string; found: string[]; expected: readonly string[]; errors: string[]; issues: string[] }[] }) {
  return (
    <Card className="mb-4">
      <CardTitle hint="From the last check. Required fields follow Google's structured data docs for the types Outlly uses. Outlly publishes no ratings or reviews, so any found is flagged.">Structured data</CardTitle>
      {rows.length === 0 ? <Empty title="Nothing checked yet" body="Run check on the Pages tab reads the JSON-LD on every public page." /> : (
        <Table label="Structured data" head={["Page", "Found", "Expected but missing", "Errors and missing fields"]} lead={0} minWidth={900}>
          {rows.map((r) => {
            const missing = missingTypes(r.expected, r.found);
            const bad = [...r.errors, ...r.issues];
            return (
              <tr key={r.path}>
                <td className="font-medium">{r.path}</td>
                <td className="text-[12.5px]">{r.found.length ? r.found.join(", ") : <span className="text-muted-foreground">none</span>}</td>
                <td>{missing.length ? <span className="text-[12.5px] pill-ink-warn">{missing.join(", ")}</span> : <Pill tone="ok">None</Pill>}</td>
                <td>{bad.length ? <ul className="grid gap-0.5 text-[12.5px]">{bad.map((x) => <li key={x}>{x}</li>)}</ul> : <Pill tone="ok">Valid</Pill>}</td>
              </tr>
            );
          })}
        </Table>
      )}
      <p className="mt-3 text-[12.5px] text-muted-foreground">For Google's own reading of a page, use the <a className={LINK} href="https://search.google.com/test/rich-results" target="_blank" rel="noreferrer">Rich Results Test</a>.</p>
    </Card>
  );
}

export function AiTab({ files, blocked, indexNow, ranAt }: { files: FileStatus[]; blocked: string[]; indexNow: boolean; ranAt?: string }) {
  const kb = (b: number) => (b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`);
  return (
    <>
      <Card className="mb-4">
        <CardTitle hint={ranAt ? `As of the last check, ${fmtDate(ranAt, true)}. Run check on the Pages tab reads them again.` : "Run check on the Pages tab reads these files."}>Discovery files</CardTitle>
        {files.length === 0 ? <Empty title="Not checked yet" /> : (
          <Table label="Discovery files" head={["File", "Status", "Size", "URLs"]} lead={0} align={[undefined, undefined, "right", "right"]} minWidth={520}>
            {files.map((f) => (
              <tr key={f.path}>
                <td><a className={`font-medium ${LINK}`} href={f.path} target="_blank" rel="noreferrer">{f.path}</a></td>
                <td><Pill tone={f.status === 200 ? "ok" : "bad"}>{f.status ? (f.status === 200 ? "Reachable" : `Answers ${f.status}`) : f.error ?? "No answer"}</Pill></td>
                <td className="text-right tabular-nums">{kb(f.bytes)}</td>
                <td className="text-right tabular-nums">{f.urls ?? ""}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card className="mb-4">
        <CardTitle hint="Each switch writes robots.txt at once. A blocked crawler gets its own Disallow: / group; everyone else keeps the site-wide rule (only /api/ is closed). Search engines cannot be blocked from here. A crawler may ignore robots.txt; this is a request, not a lock.">Crawler policy</CardTitle>
        <Table label="Crawlers" head={["Crawler", "What it is for", "Allow"]} lead={0} minWidth={760}>
          {CRAWLERS.map((c) => (
            <tr key={c.id}>
              <td><div className="font-medium">{c.docs ? <a className={LINK} href={c.docs} target="_blank" rel="noreferrer">{c.id}</a> : c.id}</div><div className="text-[12px] text-muted-foreground">{c.owner}</div></td>
              <td><Pill tone={c.use === "search" ? "ok" : c.use === "answers" ? "info" : "muted"}>{CRAWLER_USE_LABEL[c.use]}</Pill><div className="mt-1 text-[12.5px] text-muted-foreground">{c.what}</div></td>
              <td><CrawlerSwitch bot={c.id} blocked={blocked.includes(c.id)} locked={c.locked} /></td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card className="mb-4">
        <CardTitle hint="Tells Bing, Yandex and the other IndexNow engines that the public pages changed. Uses the same client as article publishing.">IndexNow</CardTitle>
        {indexNow ? <IndexNowButton /> : <Unavailable reason="INDEXNOW_KEY is not set on the server." />}
      </Card>
    </>
  );
}

function FindingList({ title, hint, items, empty }: { title: string; hint?: string; items: Finding[]; empty: string }) {
  return (
    <Card>
      <CardTitle hint={hint}>{title}{items.length ? ` (${items.length})` : ""}</CardTitle>
      {items.length === 0 ? <Empty title={empty} /> : (
        <ul className="grid gap-1.5 text-[13px]">{items.map((i) => <li key={i.path + i.reason}><a className={`font-medium ${LINK}`} href={i.path} target="_blank" rel="noreferrer">{i.path}</a> <span className="text-muted-foreground">{i.reason}</span></li>)}</ul>
      )}
    </Card>
  );
}

export function ContentTab({ f, checked }: { f: { thin: Finding[]; unlinked: Finding[]; noFaq: Finding[]; blog: Finding[]; stale: Finding[] }; checked: boolean }) {
  return (
    <>
      {!checked && <Card className="mb-4" tone="flat"><p className="text-[13px]">Page lists need a check first: Run check on the Pages tab. The article and date lists below are read now.</p></Card>}
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <FindingList title="Thin pages" hint="Under 300 words of visible text." items={f.thin} empty="No thin pages in the last check" />
        <FindingList title="Weak internal links" hint="Counted among the checked pages only." items={f.unlinked} empty="Every checked page links and is linked" />
        <FindingList title="No questions answered" hint="No FAQ block and no heading phrased as a question. AI answers lean on question-and-answer text." items={f.noFaq} empty="Every checked page answers a question" />
        <FindingList title="Articles to finish" hint="Published articles without a meta description or a cover image. Fix them in Admin > Blog library." items={f.blog} empty="Every article has both" />
        <FindingList title="Oldest guides and comparison pages" hint="Sorted by their last updated date, oldest first. Comparison facts age fastest." items={f.stale} empty="No dated pages" />
      </div>
    </>
  );
}

type GscView = { connected: false; missing: string[]; problem?: string } | ({ connected: true } & GscCache);
type RefView = { state: "off"; missing: string[] } | { state: "error"; error: string } | { state: "ok"; ai: ReferralRow[]; search: ReferralRow[] };

export function SearchTab({ gsc, refs }: { gsc: GscView; refs: RefView }) {
  return (
    <>
      <Card className="mb-4">
        <CardTitle hint="Last 28 full days. Search Console data runs two to three days behind. Cached for six hours." action={gsc.connected ? <GscRefreshButton /> : undefined}>Google Search Console</CardTitle>
        {!gsc.connected ? (
          <div className="grid gap-3 text-[13.5px]">
            <Unavailable reason={gsc.problem ?? "Search Console is not connected. Nothing on this card is estimated."} />
            <ol className="grid list-decimal gap-1 pl-5">
              <li>In Google Cloud, create a service account in the project you use for Outlly, and turn on the Google Search Console API.</li>
              <li>Create a JSON key for the service account and download it.</li>
              <li>In Search Console, open the property, then Settings, Users and permissions, and add the service account's email with Restricted access.</li>
              <li>On the server, set <code>GSC_SERVICE_ACCOUNT_JSON</code> to the whole key file and <code>GSC_SITE_URL</code> to the property exactly as Search Console names it (for example <code>sc-domain:outlly.com</code>).</li>
              <li>Redeploy, then open this tab again.</li>
            </ol>
            {gsc.missing.length > 0 && <p className="text-[12.5px] text-muted-foreground">Missing: {gsc.missing.join(", ")}.</p>}
          </div>
        ) : (
          <>
            {gsc.error && <ErrorState title="Search Console did not answer" body={gsc.error} className="mb-4" />}
            {gsc.report ? (
              <>
                <p className="mb-3 text-[12.5px] text-muted-foreground">{gsc.report.range.startDate} to {gsc.report.range.endDate}, read {ago(gsc.fetchedAt)}.</p>
                <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <AdminKpi i={0} label="Clicks" value={n(gsc.report.totals.clicks)} />
                  <AdminKpi i={1} label="Impressions" value={n(gsc.report.totals.impressions)} />
                  <AdminKpi i={2} label="CTR" value={pct(gsc.report.totals.ctr)} />
                  <AdminKpi i={3} label="Average position" value={gsc.report.totals.position ? gsc.report.totals.position.toFixed(1) : "none"} />
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  {(["queries", "pages"] as const).map((k) => (
                    <div key={k}>
                      <h3 className="mb-2 text-[14px] font-medium">{k === "queries" ? "Top queries" : "Top pages"}</h3>
                      {gsc.report![k].length === 0 ? <Empty title="No rows yet" /> : (
                        <Table label={k === "queries" ? "Top queries" : "Top pages"} head={[k === "queries" ? "Query" : "Page", "Clicks", "Impressions", "CTR", "Position"]} lead={0} align={[undefined, "right", "right", "right", "right"]} minWidth={520}>
                          {gsc.report![k].map((r) => (
                            <tr key={r.key}><td className="max-w-[18rem] break-all">{r.key}</td><td className="text-right tabular-nums">{n(r.clicks)}</td><td className="text-right tabular-nums">{n(r.impressions)}</td><td className="text-right tabular-nums">{pct(r.ctr)}</td><td className="text-right tabular-nums">{r.position.toFixed(1)}</td></tr>
                          ))}
                        </Table>
                      )}
                    </div>
                  ))}
                </div>
              </>
            ) : !gsc.error && <Empty title="No numbers yet" />}
          </>
        )}
      </Card>
      <Card className="mb-4">
        <CardTitle hint="Pageviews in the last 30 days by referring site, from PostHog. Counts only visitors who accepted analytics cookies, so the real numbers are higher.">Visits from AI assistants and search</CardTitle>
        {refs.state === "off" ? <Unavailable reason={`PostHog is not configured for queries (${refs.missing.join(", ")}).`} /> : refs.state === "error" ? <ErrorState title="PostHog did not answer" body={refs.error} /> : (
          <div className="grid gap-4 lg:grid-cols-2">
            {([["AI assistants", refs.ai], ["Search engines", refs.search]] as const).map(([t, rows]) => (
              <div key={t}>
                <h3 className="mb-2 text-[14px] font-medium">{t}</h3>
                <Table label={t} head={["Source", "Visitors", "Pageviews"]} lead={0} align={[undefined, "right", "right"]} minWidth={360}>
                  {rows.map((r) => <tr key={r.label}><td>{r.label}</td><td className="text-right tabular-nums">{n(r.visitors)}</td><td className="text-right tabular-nums">{n(r.views)}</td></tr>)}
                </Table>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}

export function VisibilityTab({ questions, runs, grid, rate, canDelete }: { questions: readonly string[]; runs: RunView[]; grid: Map<string, RunView>; rate: { month: string; runs: number; mentioned: number; pct: number }[]; canDelete: boolean }) {
  const shown = [...new Set([...questions, ...runs.map((r) => r.question)])];
  const cellTone = (r?: RunView) => (!r ? "muted" : !r.mentioned ? "bad" : r.accuracy === "accurate" ? "ok" : "warn");
  return (
    <>
      <Card className="mb-4" tone="flat">
        <p className="text-[13px]">Entered by hand. No AI assistant offers an API for this that Outlly may use, so every row is a person asking a question and writing down the answer. Nothing here is collected or estimated.</p>
      </Card>
      <Card className="mb-4">
        <CardTitle hint="The newest result for each question and assistant. Red: not mentioned. Amber: mentioned, partly accurate or wrong. Green: mentioned and accurate." action={<div className="flex flex-wrap gap-2"><RecordRunButton questions={questions} /><a className={BTN} href="/api/admin/seo/visibility?format=csv">CSV</a></div>}>Latest results</CardTitle>
        <Table label="Latest results" head={["Question", ...ENGINES.map((e) => e.label)]} lead={0} minWidth={1100}>
          {shown.map((q) => (
            <tr key={q}>
              <td className="max-w-[18rem] font-medium">{q}</td>
              {ENGINES.map((e) => {
                const r = grid.get(gridKey(q, e.id));
                return (
                  <td key={e.id} className="text-[12.5px]">
                    {r ? <><Pill tone={cellTone(r)}>{r.mentioned ? accuracyLabel(r.accuracy) || "Mentioned" : "Not mentioned"}</Pill><div className="mt-0.5 text-muted-foreground">{r.testedAt}</div></> : <RecordRunButton questions={questions} preset={{ question: q, engine: e.id }} />}
                  </td>
                );
              })}
            </tr>
          ))}
        </Table>
      </Card>
      <Card className="mb-4">
        <CardTitle hint="Share of recorded answers that mentioned Outlly, by the month they were asked.">Mention rate</CardTitle>
        {rate.length === 0 ? <Empty title="No results recorded yet" /> : (
          <ul className="grid gap-2">
            {rate.map((m) => (
              <li key={m.month} className="grid grid-cols-[5rem_1fr_7rem] items-center gap-3 text-[13px]">
                <span className="tabular-nums">{m.month}</span>
                <span className="h-2 rounded-full bg-secondary" aria-hidden="true"><span className="block h-2 rounded-full bg-lime" style={{ width: `${m.pct}%` }} /></span>
                <span className="text-right tabular-nums">{m.pct}% of {m.runs}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="mb-4">
        <CardTitle>History</CardTitle>
        {runs.length === 0 ? <Empty title="No results recorded yet" body="Record a result after asking one of the test questions." /> : (
          <Table label="History" head={["Date", "Question", "Assistant", "Result", "Features named", "Sources cited", "Missing or wrong", ""]} lead={1} minWidth={1200}>
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="tabular-nums">{r.testedAt}</td>
                <td className="max-w-[16rem]">{r.question}</td>
                <td>{engineLabel(r.engine)}</td>
                <td><Pill tone={cellTone(r)}>{r.mentioned ? accuracyLabel(r.accuracy) || "Mentioned" : "Not mentioned"}</Pill></td>
                <td className="text-[12.5px]">{r.features.join(", ")}</td>
                <td className="text-[12.5px]">{r.sources.map((s) => <div key={s} className="max-w-[16rem] break-all"><a className={LINK} href={s} target="_blank" rel="noreferrer noopener">{s}</a></div>)}</td>
                <td className="text-[12.5px] text-muted-foreground">{r.missing}{r.note && <div>Note: {r.note}</div>}<div>By {r.recordedBy}</div></td>
                <td>{canDelete && <DeleteRunButton id={r.id} label={`${r.testedAt} ${engineLabel(r.engine)}`} />}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
