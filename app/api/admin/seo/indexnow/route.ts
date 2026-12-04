import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { pingIndexNow, siteBase } from "@/lib/blog/indexnow";
import { publicPaths } from "@/lib/marketing/public-pages";
import { seoAudit } from "@/lib/seo/audit";

export const dynamic = "force-dynamic";

// The existing IndexNow client (R1357); the URLs use its own base so the host matches the key file.
export const POST = adminRoute("seo", async (_req, { admin }) => {
  if (!env.INDEXNOW_KEY.trim()) return json({ sent: false, count: 0, reason: "INDEXNOW_KEY is not set on the server." });
  const posts = await db.blogPost.findMany({ where: { status: "published" }, select: { slug: true } }).catch(() => [] as { slug: string }[]);
  const base = siteBase();
  const urls = [...new Set([...(await publicPaths()), ...posts.map((p) => `/blog/${p.slug}`)])].map((p) => `${base}${p === "/" ? "/" : p}`);
  const r = await pingIndexNow(urls);
  await seoAudit(admin, "seo.indexnow", { after: { sent: r.sent, status: r.status, count: urls.length } });
  return json({ ...r, count: urls.length });
}, [4, 60_000]);
