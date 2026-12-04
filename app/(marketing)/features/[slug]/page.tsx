import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProductPageView } from "@/components/marketing/ProductPageView";
import { pageMeta } from "@/lib/marketing/meta";
import { FEATURE_PAGES, featurePage, productPagePath } from "@/lib/marketing/product-pages";

/*
 * R1368: one feature page, /features/<slug>, from lib/marketing/product-pages.ts. Static text built once per slug;
 * no database or cookie read, so the page is prerendered and cached.
 */

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export function generateStaticParams() {
  return FEATURE_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const p = featurePage(slug);
  if (!p) return { title: "Page not found", robots: { index: false } };
  return pageMeta({ title: p.title, description: p.description, path: productPagePath(p), keywords: p.keywords, modified: p.updated, absoluteTitle: /outlly/i.test(p.title) });
}

export default async function FeaturePage(props: Props) {
  const { slug } = await props.params;
  const p = featurePage(slug);
  if (!p) notFound();
  return <ProductPageView page={p} />;
}
