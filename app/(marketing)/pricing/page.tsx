import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Breadcrumbs } from "@/components/blog/Breadcrumbs";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { Pricing } from "@/components/marketing/Pricing";
import { SignupCta } from "@/components/marketing/SignupCta";
import { copyPlans } from "@/lib/billing/plans";
import { GUARANTEE_DAYS } from "@/lib/billing/guarantee-core";
import { PERKS, PERK_LABEL } from "@/lib/billing/plan-rules";
import type { PublicPlan } from "@/lib/billing/money";
import { breadcrumbJsonLd, faqJsonLd, webPageJsonLd, type QA } from "@/lib/marketing/jsonld";
import { pageMeta } from "@/lib/marketing/meta";
import { CLIPS_PLAN_LINE, CLIP_FAQ_Q, clipAnswer, clipsOn, freePlan, planLimits, publicLimit } from "@/lib/marketing/plan-copy";
import { PRODUCT_FEATURES, PRODUCT_QA, featureById, plansWithPerk } from "@/lib/marketing/product";
import { softwareAppJsonLd } from "@/lib/marketing/site-jsonld";
import { siteStatus } from "@/lib/site";
import { siteUrl } from "@/lib/site-url";

/*
 * R1368: /pricing as a page of its own (it used to jump to the home page's pricing section). The cards are the home
 * page's own section, unchanged, so the price, the visitor's currency and the first-time offer are worked out in one
 * place. Everything under the cards is built from the same live plan rows per request: no price and no limit is
 * typed here, so an edit in Admin > Pricing reaches this page on the next load. When the plans cannot be read the
 * cards give way to a short note and the table is left out, rather than the page failing.
 */

export const dynamic = "force-dynamic";

const PATH = "/pricing";
const TITLE = "Pricing: plans for creators and agencies";
const LEAD = "Compare Free and paid plans for scheduling, publishing and managing your content. Check each plan’s current limits and which platforms you can connect.";
const DESCRIPTION = "Compare Outlly’s Free and paid plans, with current limits for scheduled posts, inbox replies, connected accounts, AI tools and storage.";

export const metadata: Metadata = pageMeta({ title: TITLE, description: DESCRIPTION, path: PATH });

const and = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** planLimits says "unlimited" for a limit the plan does not set; the public copy never uses that word (one wording, shared with /llms-full.txt). */
const plain = publicLimit;
const freeQ = PRODUCT_QA.find((f) => f.q === "Is there a free plan?")!;

function pricingFaq(plans: readonly PublicPlan[]): QA[] {
  const free = freePlan(plans);
  const paid = plans.filter((p) => p !== free && p.state === "available" && p.priceMinor > 0);
  const clips = clipsOn(plans);
  const known = plans.length > 0;

  const freeA = free
    ? `Yes. The ${free.name} plan costs nothing. It includes ${and(planLimits(free, clips).map(plain))}. Upgrade from Billing whenever you need more.`
    : freeQ.a;

  const withX = paid.filter((p) => p.xPostLimit >= 0);
  const xA = withX.length
    ? `Yes. ${and(withX.map((p) => (p.xPostLimit > 0 ? `${p.name} includes ${p.xPostLimit} posts to X a month` : `${p.name} includes X with no monthly cap`)))}.${free && free.xPostLimit === -1 ? ` ${free.name} does not include X.` : ""} An X post can be text alone, a video or photos.`
    : "Check the limits table for the plans that include X. If the plans aren’t shown, refresh to see the current limits.";

  const clipA = clipAnswer(plans) || (known ? "" : CLIPS_PLAN_LINE);

  return [
    { q: "Is there a free plan?", a: freeA },
    { q: "Can I post to X on a paid plan?", a: xA },
    ...(clipA ? [{ q: CLIP_FAQ_Q, a: clipA }] : []),
    { q: "Can I get a refund?", a: `Yes. If Outlly is not for you, refund your first payment yourself from the Billing page within ${GUARANTEE_DAYS} days. It is one refund per account. A UPI payment that cannot be refunded automatically goes to the support team, and the guarantee still applies.` },
    { q: "Can I pay yearly?", a: "Yes, on the plans that offer it. Switch the cards above to Yearly to see each yearly price and what it saves, then choose monthly or yearly when you pick the plan in Billing." },
    { q: "What happens when I reach a limit?", a: "Outlly stops that one action and tells you which limit you reached. For posts, wait for the week or month to start again, or upgrade. For AI captions, type the caption yourself or upgrade. For posts to X, untick X for that post or upgrade. When storage is full, new uploads pause and your files stay safe: delete some or upgrade for more room." },
  ];
}

function PlanTable({ plans }: { plans: readonly PublicPlan[] }) {
  const clips = clipsOn(plans);
  // R1455b: listed only while the admin switch is on (listPlans sets keywordReplies on the paid plans then).
  const keyword = and(plans.filter((p) => p.keywordReplies && p.state === "available").map((p) => p.name));
  return (
    <>
      <h2>What each plan includes</h2>
      <p>These are the limits Outlly enforces on each plan. Check <Link href="/integrations">which platforms and account types you can connect</Link>.</p>
      <p>The weekly inbox allowance covers comment and message replies, including replies sent by Outlly Agent. It resets at midnight UTC as Monday begins. Automatic Agent replies also have a separate monthly allowance. Instagram keyword auto-replies do not use the weekly allowance.</p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[15px]">
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="py-3 pr-4 font-semibold">Plan</th>
              <th scope="col" className="py-3 font-semibold">Limits</th>
            </tr>
          </thead>
          <tbody>
            {plans.map((p) => (
              <tr key={p.slug} className="border-b border-border align-top">
                <th scope="row" className="py-4 pr-4 font-semibold">
                  {p.name}
                  {p.state === "soon" && <span className="block text-[13px] font-normal text-muted-foreground">Coming soon</span>}
                </th>
                <td className="py-4">
                  <ul className="!mb-0">
                    {planLimits(p, clips).map((l) => (
                      <li key={l} className="!mb-1">{plain(l)}</li>
                    ))}
                  </ul>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3>Extras and the plans that include them</h3>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[15px]">
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="py-3 pr-4 font-semibold">Extra</th>
              <th scope="col" className="py-3 font-semibold">Plans</th>
            </tr>
          </thead>
          <tbody>
            {PERKS.map((perk) => (
              <tr key={perk} className="border-b border-border align-top">
                <th scope="row" className="py-3 pr-4 font-medium">{PERK_LABEL[perk]}</th>
                <td className="py-3 text-muted-foreground">{plansWithPerk(plans, perk) || "Not on a plan on sale today"}</td>
              </tr>
            ))}
            {PRODUCT_FEATURES.filter((f) => f.id === "text-posts" || f.id === "api").map((f) => (
              <tr key={f.id} className="border-b border-border align-top">
                <th scope="row" className="py-3 pr-4 font-medium">{f.name}</th>
                <td className="py-3 text-muted-foreground">{f.plans}</td>
              </tr>
            ))}
            {keyword && (
              <tr className="border-b border-border align-top">
                <th scope="row" className="py-3 pr-4 font-medium">{featureById("keyword-replies")?.name ?? "Keyword auto-replies"}</th>
                <td className="py-3 text-muted-foreground">{keyword}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

const CTA = "inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none";

export default async function PricingPage() {
  const [site, jar] = await Promise.all([siteStatus().catch(() => null), cookies()]);
  // These hints affect public copy and links only. Billing and sign-up still check access themselves.
  const waitlist = site?.waitlist ?? (jar.get("outlly_wl")?.value === "1");
  const signedIn = jar.get("outlly_in")?.value === "1";
  const access = signedIn ? "member" : waitlist ? "waitlist" : "open";
  // A failed price read should leave the rest of the page up.
  const [plans, cards] = await Promise.all([copyPlans(), Pricing({ access }).catch(() => null)]);
  const base = siteUrl();
  const faq = pricingFaq(plans);
  const tableOn = cards !== null && plans.length > 0;
  return (
    <section className="py-16 sm:py-24">
      <JsonLd data={webPageJsonLd(base, { name: `${TITLE} · Outlly`, description: DESCRIPTION, path: PATH })} />
      <JsonLd data={breadcrumbJsonLd(base, [{ name: "Home", path: "/" }, { name: "Pricing", path: PATH }])} />
      <JsonLd data={faqJsonLd(faq)} />
      {plans.length > 0 && <JsonLd data={softwareAppJsonLd(base, plans)} />}
      <Shell>
        <Breadcrumbs trail={[{ name: "Home", href: "/" }, { name: "Pricing" }]} />
        <div className="mt-6">
          <PageHead title="Outlly pricing" lead={access === "waitlist" ? `New accounts are invite-only. ${LEAD}` : LEAD} />
        </div>
      </Shell>

      {cards ?? (
        <Shell>
          <div className="mt-12 max-w-2xl rounded-2xl border border-border p-7">
            <h2 className="text-[1.2rem] font-semibold tracking-tight">The plans could not be loaded just now</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">Refresh the page in a moment to see the current prices.</p>
          </div>
        </Shell>
      )}

      <Shell>
        <Prose>
          {tableOn && <PlanTable plans={plans} />}

          <h2>Pricing questions</h2>
          {faq.map((f) => (
            <div key={f.q}>
              <h3>{f.q}</h3>
              <p>{f.a}</p>
            </div>
          ))}

          <p>
            See where each plan can publish on the <Link href="/integrations">integrations page</Link>, or read <Link href="/about">what Outlly is</Link>.
          </p>
        </Prose>

        <div className="mt-16 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">{access === "member" ? "Manage your plan" : access === "waitlist" ? "Join the waitlist" : "Start on the free plan"}</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">{access === "waitlist" ? "Join the waitlist to request an invitation. Already have an account? You can still log in." : "Upgrade from Billing when you need X, more posts or a team."}</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            {access === "member" ? <Link href="/billing" className={CTA} rel="nofollow">Open Billing</Link> : <SignupCta className={CTA} waitlist={waitlist} />}
            {access === "waitlist" && <Link href="/login" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">Log in</Link>}
            <Link href="/help" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              Help centre
            </Link>
          </div>
        </div>
      </Shell>
    </section>
  );
}
