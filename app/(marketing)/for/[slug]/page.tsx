import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProductPageView } from "@/components/marketing/ProductPageView";
import { pageMeta } from "@/lib/marketing/meta";
import { SOLUTION_PAGES, productPagePath, solutionPage } from "@/lib/marketing/product-pages";

/*
 * R1368: one solution page, /for/<slug> (creators, agencies, small businesses), from
 * lib/marketing/product-pages.ts. Static text built once per slug; no database or cookie read.
 */

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export function generateStaticParams() {
  return SOLUTION_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const p = solutionPage(slug);
  if (!p) return { title: "Page not found", robots: { index: false } };
  return pageMeta({ title: p.title, description: p.description, path: productPagePath(p), keywords: p.keywords, modified: p.updated, absoluteTitle: /outlly/i.test(p.title) });
}

export default async function SolutionPage(props: Props) {
  const { slug } = await props.params;
  const p = solutionPage(slug);
  if (!p) notFound();
  return <ProductPageView page={p} />;
}
