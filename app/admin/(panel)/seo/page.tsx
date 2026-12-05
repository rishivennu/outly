import { requireAdmin } from "@/lib/admin/guard";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { getConfig } from "@/lib/settings";
import { Card, PageHead } from "@/components/admin/ui";
import { FilterChips } from "@/components/admin/SearchBox";
import { ENTITY_DEFINITION, VALUE_PROP, PILLARS, PRODUCT_FEATURES, LIMITATIONS, PRODUCT_QA, AI_TEST_QUESTIONS } from "@/lib/marketing/product";
import { PUBLIC_PAGES, publicPaths } from "@/lib/marketing/public-pages";
import { GUIDES } from "@/lib/marketing/guides";
import { COMPARE_PAGES, compareUpdated } from "@/lib/marketing/compare";
import { normPath } from "@/lib/seo/page-check";
import { readSnapshot } from "@/lib/seo/snapshot";
import { blockedBots } from "@/lib/seo/crawlers";
import { contentFindings } from "@/lib/seo/content-audit";
import { gscReport } from "@/lib/seo/gsc-cache";
import { parseReferrals, referralQuery } from "@/lib/seo/ai-referrals";
import { latestGrid, mentionRate, toView } from "@/lib/seo/visibility";
import { posthogServerConfig, runHogQL } from "@/lib/analytics/posthog-report";
import { RunCheckButton } from "@/components/admin/seo/SeoActions";
import { AiTab, ContentTab, LastRun, PagesTab, ProductTab, SchemaTab, SearchTab, VisibilityTab } from "@/components/admin/seo/SeoTabs";

export const metadata = { title: "SEO and AI search" };
export const dynamic = "force-dynamic";

const TABS = [
  { value: "", label: "Pages" },
  { value: "product", label: "Product knowledge" },
  { value: "schema", label: "Structured data" },
  { value: "ai", label: "AI discovery" },
  { value: "content", label: "Content" },
  { value: "search", label: "Search and analytics" },
  { value: "ai-visibility", label: "AI visibility log" },
];
type Tab = "" | "product" | "schema" | "ai" | "content" | "search" | "ai-visibility";
const readTab = (v?: string): Tab => (TABS.some((t) => t.value === v) ? (v as Tab) : "");
const BLOG_SCHEMA = ["Article", "BreadcrumbList"] as const;

/**
 * R1370: one place for how the public site reads to search engines and AI assistants. Everything is read from the
 * code registries, the last stored page check, Search Console and PostHog; the only writes are the crawler switches
 * and the hand-entered AI visibility log.
 */
export default async function Seo(props: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await props.searchParams;
  const admin = await requireAdmin("seo");
  const tab = readTab(sp.tab);
  const needsSnap = tab === "" || tab === "schema" || tab === "ai" || tab === "content";
  const snap = needsSnap ? await readSnapshot() : null;
  const label = (path: string) => PUBLIC_PAGES.find((p) => normPath(p.path) === path)?.label ?? (path.startsWith("/blog/") ? "Article" : "");

  let body: React.ReactNode = null;
  if (tab === "") {
    const live = (await publicPaths()).map(normPath);
    const checked = new Set(snap?.pages.map((p) => p.path) ?? []);
    body = (
      <PagesTab
        pages={(snap?.pages ?? []).map((p) => ({ ...p, label: label(p.path) }))}
        unchecked={snap ? live.filter((p) => !checked.has(p)) : []}
        off={PUBLIC_PAGES.filter((p) => !live.includes(normPath(p.path))).map((p) => ({ path: p.path, label: p.label }))}
      />
    );
  } else if (tab === "product") {
    body = <ProductTab d={{ entity: ENTITY_DEFINITION, valueProp: VALUE_PROP, pillars: PILLARS, features: PRODUCT_FEATURES, limitations: LIMITATIONS, qa: PRODUCT_QA }} />;
  } else if (tab === "schema") {
    const rows = (snap?.pages ?? []).filter((p) => p.status === 200).map((p) => ({
      path: p.path,
      found: p.jsonLdTypes,
      expected: PUBLIC_PAGES.find((x) => normPath(x.path) === p.path)?.schema ?? (p.path.startsWith("/blog/") ? BLOG_SCHEMA : []),
      errors: p.schemaErrors,
      issues: p.schemaIssues,
    }));
    body = <SchemaTab rows={rows} />;
  } else if (tab === "ai") {
    const blocked = await getConfig("seo").then(blockedBots).catch(() => [] as string[]);
    body = <AiTab files={snap?.files ?? []} blocked={blocked} indexNow={!!env.INDEXNOW_KEY.trim()} ranAt={snap?.ranAt} />;
  } else if (tab === "content") {
    const posts = await db.blogPost.findMany({ where: { status: "published" }, select: { slug: true, metaDescription: true }, orderBy: { publishedAt: "desc" }, take: 500 }).catch(() => []);
    const compareAt = compareUpdated();
    const dated = [
      ...GUIDES.map((g) => ({ path: `/guides/${g.slug}`, label: "Guide", updated: g.updated })),
      ...COMPARE_PAGES.map((c) => ({ path: `/compare/${c.slug}`, label: "Comparison", updated: compareAt })),
    ];
    body = <ContentTab f={contentFindings({ pages: snap?.pages ?? [], posts, dated })} checked={!!snap} />;
  } else if (tab === "search") {
    const ph = posthogServerConfig();
    const [gsc, refs] = await Promise.all([
      gscReport(false, true),
      ph.missing.length
        ? Promise.resolve({ state: "off" as const, missing: ph.missing })
        : runHogQL(referralQuery(30), ph).then((rows) => ({ state: "ok" as const, ...parseReferrals(rows) })).catch((e: unknown) => ({ state: "error" as const, error: e instanceof Error ? e.message : "PostHog could not be read." })),
    ]);
    body = <SearchTab gsc={gsc} refs={refs} />;
  } else {
    const runs = (await db.aiVisibilityRun.findMany({ orderBy: [{ testedAt: "desc" }, { createdAt: "desc" }], take: 2000 })).map(toView);
    body = <VisibilityTab questions={AI_TEST_QUESTIONS} runs={runs.slice(0, 300)} grid={latestGrid(runs)} rate={mentionRate(runs)} canDelete={admin.role === "super"} />;
  }

  return (
    <>
      <PageHead eyebrow="Content Studio" title="SEO and AI search" body="How the public site reads to search engines and AI assistants, and what to fix."
        actions={needsSnap && tab !== "content" ? <RunCheckButton /> : undefined} />
      <Card className="mb-4">
        <FilterChips param="tab" options={TABS} current={tab} label="Section" />
        {needsSnap && <div className="mt-3"><LastRun snap={snap} /></div>}
      </Card>
      {body}
    </>
  );
}
