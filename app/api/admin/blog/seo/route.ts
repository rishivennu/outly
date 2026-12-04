import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { loadBlogSeo } from "@/lib/seo/blog-seo";

export const dynamic = "force-dynamic";

/** R1375: the Refresh button on Content Studio > SEO performance. Inspection has a daily quota, so the limit is tight. */
export const POST = adminRoute("content", async () => {
  const { gsc } = await loadBlogSeo(true);
  return json({ connected: gsc.connected, error: gsc.connected ? gsc.error ?? null : null });
}, [4, 60_000]);
