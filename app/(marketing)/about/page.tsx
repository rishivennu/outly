import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs } from "@/components/blog/Breadcrumbs";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { breadcrumbJsonLd, faqJsonLd, webPageJsonLd } from "@/lib/marketing/jsonld";
import { pageMeta } from "@/lib/marketing/meta";
import { AUDIENCES, CORE_DESTINATIONS, ENTITY_DEFINITION, LIMITATIONS, PILLARS, PRODUCT_QA, TAGLINE, VALUE_PROP, WORKFLOW } from "@/lib/marketing/product";
import { COMPANY } from "@/lib/marketing/site-jsonld";
import { siteUrl } from "@/lib/site-url";

/*
 * R1368: /about, what Outlly is, in the words every other page and /llms.txt use (lib/marketing/product.ts).
 * Static: nothing here reads the database. Company facts are only those the legal and contact pages already
 * publish; nothing about the team is added here that those pages do not say.
 */

const PATH = "/about";
const TITLE = "About Outlly: the content growth engine";
const DESCRIPTION = "What Outlly is, who it is for, what it does and does not do, and the principles behind it: official APIs, editable drafts and numbers you can check.";

export const metadata: Metadata = pageMeta({ title: TITLE, description: DESCRIPTION, path: PATH, absoluteTitle: true });

const PRINCIPLES: readonly { name: string; text: string }[] = [
  { name: "Official APIs only", text: "Outlly connects to each platform through its official API, after you sign in on the platform's own page. Access tokens are encrypted and never sent to your browser." },
  { name: "Drafts are yours to edit", text: "AI writes a first draft of the caption, the hook, the hashtags and the subtitles. You change any word before it is saved, and nothing is posted or replied to until you say so." },
  { name: "Numbers are calculated, not invented", text: "Analytics show what the platform reports, and a number it does not return is shown as unavailable, never as zero. Intelligence works its figures out from your own posts; AI only rewrites the explanation." },
  { name: "Your content does not train AI", text: "Your videos, captions, comments and numbers are not used to train AI models. Sharing anonymised signals to improve Outlly's recommendations is opt-in and can be withdrawn." },
  { name: "Limits stated plainly", text: "The limits table on the pricing page is read from the limits the product enforces, and the list above says what Outlly does not do." },
];

const CTA = "inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none";

export default function AboutPage() {
  const base = siteUrl();
  const page = { ...webPageJsonLd(base, { name: TITLE, description: DESCRIPTION, path: PATH }), "@type": "AboutPage" };
  return (
    <section className="py-16 sm:py-24">
      <JsonLd data={page} />
      <JsonLd data={breadcrumbJsonLd(base, [{ name: "Home", path: "/" }, { name: "About", path: PATH }])} />
      <JsonLd data={faqJsonLd(PRODUCT_QA)} />
      <Shell>
        <Breadcrumbs trail={[{ name: "Home", href: "/" }, { name: "About" }]} />
        <div className="mt-6">
          <PageHead title={`Outlly, ${TAGLINE.toLowerCase()}`} lead={VALUE_PROP} />
        </div>

        <Prose>
          <h2>What is Outlly?</h2>
          <p>{ENTITY_DEFINITION}</p>
          <p>
            You upload a video once. Outlly drafts the captions, adapts them for each platform, can cut short clips from a long video, schedules and publishes to {CORE_DESTINATIONS}, and shows how each post performed. It is not only a scheduler, a caption generator or a video editor: it connects each piece of content to the next one.
          </p>

          <h2>Who it is for</h2>
          <ul>
            {AUDIENCES.map((a) => (
              <li key={a.id}>
                <Link href={a.path}>{a.name}</Link>: {a.summary}
              </li>
            ))}
          </ul>

          <h2>What it does</h2>
          {PILLARS.map((p) => (
            <div key={p.id}>
              <h3>
                <Link href={p.path}>{p.name}</Link>
              </h3>
              <p>{p.summary}</p>
            </div>
          ))}

          <h2>How the pieces connect</h2>
          <p>The parts are one workflow, not separate tools. Each step hands its work to the next:</p>
          <ol className="mb-4 list-decimal pl-5">
            {WORKFLOW.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ol>
          <p>What you publish is measured, and what is measured feeds the next recommendation, so every post is a starting point for the next one.</p>

          <h2>What Outlly does not do</h2>
          <ul>
            {LIMITATIONS.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>

          <h2>Principles</h2>
          {PRINCIPLES.map((p) => (
            <div key={p.name}>
              <h3>{p.name}</h3>
              <p>{p.text}</p>
            </div>
          ))}

          <h2>The team and how to reach it</h2>
          <p>
            Outlly was founded in {COMPANY.founded} and is based in {COMPANY.city}, {COMPANY.region}, {COMPANY.country}.
          </p>
          <p>
            Outlly is run by a small team, and every message lands in one support queue that is answered by email. The quickest route for each kind of message is on the <Link href="/contact">contact page</Link>. Signed-in accounts also have a support panel in Settings. Copyright notices go to <a href="mailto:support@outlly.com">support@outlly.com</a>.
          </p>
          <p>
            Outlly is for people aged 18 and over. Its terms are governed by the laws of India. How your data is handled is on the <Link href="/privacy">privacy page</Link>, and the rules of use are on the <Link href="/terms">terms page</Link>.
          </p>

          <h2>Questions about Outlly</h2>
          {PRODUCT_QA.map((f) => (
            <div key={f.q}>
              <h3>{f.q}</h3>
              <p>{f.a}</p>
            </div>
          ))}
        </Prose>

        <div className="mt-16 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">Try Outlly with your next video</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">The free plan connects any three platforms except X.</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className={CTA} />
            <Link href="/pricing" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              Pricing
            </Link>
          </div>
        </div>
      </Shell>
    </section>
  );
}
