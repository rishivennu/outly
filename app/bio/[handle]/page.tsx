import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { publicBio } from "@/lib/bio";
import { bioPath, pageHandle, themeOf } from "@/lib/bio/core";
import { BioView } from "@/components/bio/BioView";
import { BioBeacon } from "@/components/bio/BioBeacon";

export const dynamic = "force-dynamic";

/**
 * R1457: a creator's link-in-bio page. Visitors open /@handle; middleware rewrites it here (lib/bio/core.ts bioRoute)
 * and sends a typed /bio/<handle> back to /@handle, so each page has one address.
 */
const load = cache(async (raw: string) => {
  let handle: string;
  try {
    handle = decodeURIComponent(raw).toLowerCase();
  } catch {
    return null;
  }
  return pageHandle(handle) ? publicBio(handle) : null;
});

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata(props: Props): Promise<Metadata> {
  const data = await load((await props.params).handle);
  if (!data) return { title: "Page not found", robots: { index: false, follow: false } };
  const title = `${data.name} (@${data.handle})`;
  const description = data.bio?.replace(/\s+/g, " ").slice(0, 160) || `Links from ${data.name}.`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: bioPath(data.handle) },
    openGraph: { title, description, type: "profile", url: bioPath(data.handle) },
    twitter: { card: "summary", title, description },
  };
}

export async function generateViewport(props: Props): Promise<Viewport> {
  const data = await load((await props.params).handle);
  const t = themeOf(data?.theme);
  return { themeColor: t.bg, colorScheme: t.dark ? "dark" : "light" };
}

export default async function BioPage(props: Props) {
  const data = await load((await props.params).handle);
  if (!data) notFound();
  return (
    // data-status-color: the phone's status bar takes the page's own colour (lib/theme/statusbar.ts), not the studio theme.
    <main className="min-h-dvh" style={{ background: themeOf(data.theme).bg }} data-status-color={themeOf(data.theme).bg}>
      <BioView data={data} className="min-h-dvh" />
      <BioBeacon handle={data.handle} />
    </main>
  );
}
