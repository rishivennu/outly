import type { Metadata } from "next";
import { pageMeta } from "@/lib/marketing/meta";
import { headers } from "next/headers";
import { listFaq, FAQ_CATEGORIES, FAQ_ANCHORS, MUSIC_FAQ } from "@/lib/support/faq";
import { getCurrentUser } from "@/lib/auth";
import { HelpCenter } from "@/components/support/HelpCenter";

export const dynamic = "force-dynamic";
// R1367: pageMeta writes the canonical, the Open Graph block with the page's share picture and a large card.
export const metadata: Metadata = pageMeta({ title: "Help centre", description: "Answers about Outlly billing, publishing and your account, plus a direct line to a person.", path: "/help" });

export default async function HelpPage(props: { searchParams: Promise<{ topic?: string; q?: string; faq?: string }> }) {
  const searchParams = await props.searchParams;
  const [faq, user] = await Promise.all([listFaq(), getCurrentUser().catch(() => null)]);
  const items = faq.map((f) => ({ id: f.id, category: f.category, q: f.question, a: f.answer }));
  // A link to one entry (/help?faq=music) opens it. The music entry ships by default; if its row is missing, the default shows.
  const anchor = searchParams.faq ? FAQ_ANCHORS[searchParams.faq] : undefined;
  if (anchor === MUSIC_FAQ.q && !items.some((i) => i.q === anchor)) items.push({ id: "default-music", category: MUSIC_FAQ.category, q: MUSIC_FAQ.q, a: MUSIC_FAQ.a });
  const openId = anchor ? items.find((i) => i.q === anchor)?.id : undefined;
  const cats = FAQ_CATEGORIES.filter((c) => items.some((i) => i.category === c));
  const jsonLd = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: items.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) };
  return (
    <>
      <script type="application/ld+json" nonce={(await headers()).get("x-nonce") ?? undefined} dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <HelpCenter items={items} categories={cats} initialTopic={cats.includes(searchParams.topic as never) ? searchParams.topic! : ""} initialQuery={openId ? "" : (searchParams.q ?? "")} initialOpen={openId} me={user ? { name: user.name, email: user.email } : null} />
    </>
  );
}
