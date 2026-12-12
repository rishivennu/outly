import { Suspense } from "react";
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { Hero } from "@/components/marketing/Hero";
import { HowItWorks } from "@/components/marketing/HowItWorks";
import { Features } from "@/components/marketing/Features";
import { Platforms } from "@/components/marketing/Platforms";
import { TryIt } from "@/components/marketing/TryIt";
import { Pricing } from "@/components/marketing/Pricing";
import { Trust } from "@/components/marketing/Trust";
import { Faq } from "@/components/marketing/Faq";
import { Testimonials } from "@/components/marketing/Testimonials";
import { publicAppReviews } from "@/lib/marketing/app-reviews";
import { FAQS, HERO, STEPS, type Faq as FaqEntry } from "@/lib/marketing/content";
import { faqsFor, stepsFor } from "@/lib/marketing/plan-copy";
import { copyPlans } from "@/lib/billing/plans";
import { getConfig } from "@/lib/settings";
import { isBeta } from "@/lib/beta";
import { siteStatus, waitlistCounts } from "@/lib/site";
import { WaitlistJoin } from "@/components/marketing/WaitlistJoin";
import { shown } from "@/lib/landing";
import { Countdown } from "@/components/maintenance/Countdown";
import { ScrollScenes } from "@/components/marketing/ScrollScenes";
import { LandingFx } from "@/components/marketing/LandingFx";
// R1395: the landing's phone density pass (under 768px only; scoped to the landing's sheets).
import "./landing-mobile.css";
import { liveNow } from "@/lib/social/registry";
import { publicLive } from "@/lib/marketing/product";
import { JsonLd } from "@/components/blog/JsonLd";
import { softwareAppJsonLd } from "@/lib/marketing/site-jsonld";
import { siteUrl } from "@/lib/site-url";

// Rendered per request: prices follow the visitor's country, and the platform list follows the admin's keys.
export const dynamic = "force-dynamic";

// R1367: the positioning line first, then what the product does in the words of the feature pages. 139 characters,
// so the longest tail below still fits a search result (160).
const DESCRIPTION =
  "The content growth engine for creators, businesses and agencies. AI captions, clips from long videos, scheduling, publishing and analytics.";

export async function generateMetadata(): Promise<Metadata> {
  const [beta, site] = await Promise.all([isBeta(), siteStatus().catch(() => null)]);
  // R1357: in waitlist mode sign-up is closed, so the search snippet must not promise "Start free". When the site
  // state cannot be read (a database hiccup) the description goes out without a tail rather than guess.
  const tail = !site ? "" : site.waitlist ? "Join the waitlist." : beta ? "Free during beta." : "Start free.";
  return { ...metadata, description: tail ? `${DESCRIPTION} ${tail}` : DESCRIPTION };
}

const metadata: Metadata = {
  // The root layout appends " · Outlly" to every title, so the home title sets itself absolutely.
  // R1357: the name first. R1367: then the positioning (lib/marketing/product.ts TAGLINE) and who it is for, 56
  // characters. What each part of the product does is the job of /features and its pages now, each with a title
  // of its own. The brand line stays as the h1 and as the share title below.
  title: { absolute: "Outlly: The Content Growth Engine for Creators and Teams" },
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  keywords: [
    "publish to Instagram, YouTube, X and LinkedIn",
    "cross-post short video",
    "AI captions for creators",
    "schedule Reels Shorts X",
    "creator publishing workspace",
    "content intelligence",
    "content growth engine",
    // R1367: the product's parts, each with a page of its own under /features.
    "AI content creation",
    "AI shorts clipper",
    "social media scheduler",
    "multi-platform publishing",
    "social media analytics",
    "social media management for creators and agencies",
    // R1355: the searches people actually type (the /guides pages answer each one in full).
    "how to schedule instagram reels",
    "how to schedule youtube shorts",
    "how to post to instagram youtube and x at once",
    "how to write instagram captions with ai",
    "how to plan a week of content",
  ],
  openGraph: {
    type: "website",
    url: "/",
    siteName: "Outlly",
    title: "Your content deserves to be everywhere.",
    description: HERO.sub,
  },
  twitter: {
    card: "summary_large_image",
    title: "Your content deserves to be everywhere.",
    description: HERO.sub,
  },
};

/** FAQPage structured data, straight from the same copy shown on the page (R1352: with the live plan numbers in it). */
const faqJsonLd = (faqs: FaqEntry[]) => ({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: faqs.map((f) => ({
    "@type": "Question",
    name: f.q,
    acceptedAnswer: { "@type": "Answer", text: f.a },
  })),
});

/** Retain the existing motion for the hero and product walkthrough. Short proof and FAQ sections stay in the normal flow. */
function Panel({ children }: { children: React.ReactNode }) {
  return <div className="lp-spacer"><div className="lp-panel" data-panel="pin">{children}</div></div>;
}

async function LandingTestimonials() {
  // Do not cache opted-in content across requests; withdraw or delete takes effect on the next read.
  const reviews = await publicAppReviews().catch(() => []);
  return reviews.length ? <Testimonials reviews={reviews} /> : null;
}

export default async function LandingPage() {
  // R1367: `live` is what a visitor can use today (publicLive), not every platform whose keys are saved.
  const [cfg, site, beta, keyed, plans] = await Promise.all([getConfig("landing"), siteStatus(), isBeta(), liveNow(), copyPlans()]);
  const live = publicLive(keyed);
  // R1352: the Free limits in How it works and the FAQ come from the plan rows (the same read Pricing makes, cached).
  const faqs = faqsFor(FAQS, plans);
  const faqLd = faqJsonLd(faqs);
  const on = (id: Parameters<typeof shown>[1]) => shown(cfg, id);
  // Waitlist mode (1137): the whole page stays, plus the sign-up section before the footer. Members (the readable
  // signed-in hint the middleware keeps in step) already have an account, so they don't get the form.
  const signedIn = (await cookies()).get("outlly_in")?.value === "1";
  const joinOpen = site.waitlist && !signedIn;
  const joined = joinOpen ? (await waitlistCounts()).total : 0;
  return (
    <>
      {/* R1367: the product itself (SoftwareApplication, one Offer per plan on sale, read from the live rows; no offers
          when the plans cannot be read). The brand nodes (Organization + WebSite, R1357) moved to the marketing layout,
          so every public page carries them, whatever sections the admin shows here. */}
      <JsonLd data={softwareAppJsonLd(siteUrl(), plans)} />
      {on("faq") && <script type="application/ld+json" nonce={(await headers()).get("x-nonce") ?? undefined} dangerouslySetInnerHTML={{ __html: JSON.stringify(faqLd).replace(/</g, "\\u003c") }} />}
      {/* Only members and admins reach the landing page during maintenance; they get the countdown here. */}
      {site.maintenance && site.endsAt && (
        <div className="mx-auto mt-4 w-fit max-w-[calc(100%-2.5rem)] rounded-[22px] bg-[hsl(var(--lime)/0.16)] px-4 py-2 hairline">
          <Countdown endsAt={site.endsAt} since={site.since} variant="bar" />
        </div>
      )}
      {(on("hero") || on("platforms")) && (
        <Panel>
          {on("hero") && <Hero showHow={on("how")} beta={beta} live={live} />}
          {on("platforms") && <Platforms configured={keyed} />}
        </Panel>
      )}
      {on("how") && <Panel><HowItWorks steps={stepsFor(STEPS, plans)} /></Panel>}
      {on("try") && <TryIt />}
      {on("features") && <Features />}
      {on("trust") && <Suspense fallback={null}><Trust /></Suspense>}
      {on("reviews") && <Suspense fallback={null}><LandingTestimonials /></Suspense>}
      {on("pricing") && <Pricing access={signedIn ? "member" : joinOpen ? "waitlist" : "open"} />}
      {on("faq") && <Faq items={faqs} />}
      {joinOpen && <WaitlistJoin beta={beta} total={joined} />}
      {/* A page with every section off still needs a heading for screen readers and a way in. */}
      {!on("hero") && <h1 className="sr-only">Outlly</h1>}
      <ScrollScenes />
      <LandingFx />
    </>
  );
}
