import { requireAdmin } from "@/lib/admin/guard";
import { PageHead, Unavailable } from "@/components/admin/ui";

export const metadata = { title: "Blog SEO" };

export default async function BlogSeo() {
  await requireAdmin("content");
  return (
    <>
      <PageHead eyebrow="Content Studio" title="SEO performance" body="Clicks, impressions and position per article once Search Console is connected." />
      <Unavailable reason="Search Console is not connected yet. This page fills in once it is; nothing here is estimated." />
      <p className="mt-4 text-[13px] text-muted-foreground">Search Console, AI referrals and page checks for the whole site are in <a className="underline-offset-4 hover:underline" href="/admin/seo?tab=search">SEO and AI search</a>.</p>
    </>
  );
}
