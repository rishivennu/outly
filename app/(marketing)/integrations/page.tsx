import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs } from "@/components/blog/Breadcrumbs";
import { JsonLd } from "@/components/blog/JsonLd";
import { AppIcon } from "@/components/brand/brands";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import type { Platform } from "@/lib/domain";
import { breadcrumbJsonLd, faqJsonLd, webPageJsonLd, type QA } from "@/lib/marketing/jsonld";
import { pageMeta } from "@/lib/marketing/meta";
import {
  INTEGRATIONS,
  INTEGRATION_STATUS_LABEL,
  PUBLISH_NAMES,
  integrationStatus,
  platformAvailability,
  platformsLine,
  type Integration,
  type IntegrationStatus,
} from "@/lib/marketing/product";
import { liveNow } from "@/lib/social/registry";
import { siteUrl } from "@/lib/site-url";

/*
 * R1368: /integrations, where Outlly publishes and how each connection works. The list follows Admin > Social
 * platforms per request (liveNow), and every status comes from integrationStatus(): a platform that is only rolling
 * out or not open yet shows its status note and nothing that reads as available.
 * R1374: the description names the open platforms from PUBLISH_NAMES, so this file names no extra platform itself.
 * R1469: a platform whose review is open ("limited") still shows what it publishes, under its own heading and reason.
 * R1599: PUBLISH_NAMES grew by two names, so the description's second sentence is shorter to stay within 160.
 */

export const dynamic = "force-dynamic";

const PATH = "/integrations";
const TITLE = "Integrations: Instagram, YouTube, X and more";
const LEAD = "Where Outlly publishes today, what each platform needs from you, and how a connection works. Every connection goes through the platform's official API.";
const DESCRIPTION = `Outlly publishes to ${PUBLISH_NAMES} through each platform's official API. See what each needs and which are still waiting.`;

export const metadata: Metadata = pageMeta({ title: TITLE, description: DESCRIPTION, path: PATH });

const ORDER: readonly IntegrationStatus[] = ["supported", "limited", "rolling-out", "not-open"];
const and = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function Card({ i, live }: { i: Integration; live: readonly Platform[] }) {
  const { status, label, note } = platformAvailability(i.platform, live);
  const open = status === "supported";
  const publishes = open || status === "limited";
  return (
    <li id={i.platform} className="flex h-full flex-col rounded-[1.5rem] border border-border bg-card p-6">
      <div className="flex items-center gap-3">
        <AppIcon brand={i.platform} size={36} />
        <h3 className="text-[1.15rem] font-semibold tracking-tight">{i.name}</h3>
        <span className={`ml-auto rounded-full px-3 py-1 text-[13px] font-medium ${open ? "bg-[hsl(var(--lime)/0.2)] text-foreground" : "border border-border text-muted-foreground"}`}>
          {label}
        </span>
      </div>
      <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted-foreground">{note}</p>
      {publishes && (
        <dl className="mt-4 grid gap-3 text-[15px]">
          {[
            ["Publishes", i.destination],
            ["You need", i.needs],
            ["How you connect", i.connect],
            ["Comments in the inbox", i.comments ? "Yes" : "No"],
            ["Analytics", i.analytics],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="font-semibold">{k}</dt>
              <dd className="text-pretty leading-relaxed text-muted-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

function questions(live: readonly Platform[]): QA[] {
  const waiting = INTEGRATIONS.filter((i) => !["supported", "limited"].includes(integrationStatus(i.platform, live))).map((i) => i.name);
  const limited = INTEGRATIONS.filter((i) => integrationStatus(i.platform, live) === "limited").map((i) => i.name);
  return [
    { q: "Which platforms can Outlly publish to?", a: platformsLine(live) },
    { q: "Why does Instagram need a Business or Creator account?", a: "Meta's API publishes only to professional Instagram accounts. Switching a personal account to Business or Creator is free in Instagram's settings, and Outlly then signs in with Instagram itself, with no Facebook Page needed." },
    { q: "Is X on the free plan?", a: "No. X is on paid plans, each with a monthly number of posts to X. An X post can be text alone, a video or photos. X post analytics require an eligible paid plan and must be enabled separately. The pricing page shows each plan's X allowance." },
    ...(limited.length
      ? [{ q: `Why may access to ${and(limited)} be limited?`, a: "Publishing there works, but the platform is still reviewing the Outlly app. Until it finishes, some accounts may not be able to connect. There is no date to promise, because the decision is the platform's." }]
      : []),
    ...(waiting.length
      ? [{ q: `When will ${and(waiting)} open?`, a: "Each one opens when that platform approves the Outlly app. There is no date to promise, because the decision is the platform's. This page shows the status as it changes." }]
      : []),
    { q: "Does Outlly post without asking me?", a: "No. Outlly posts only when you publish or when a time you scheduled comes. AI drafts are suggestions you review first." },
  ];
}

const CTA = "inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none";

export default async function IntegrationsPage() {
  const live = await liveNow();
  const base = siteUrl();
  const groups = ORDER.map((status) => ({ status, items: INTEGRATIONS.filter((i) => integrationStatus(i.platform, live) === status) })).filter((g) => g.items.length > 0);
  const faq = questions(live);
  return (
    <section className="py-16 sm:py-24">
      <JsonLd data={webPageJsonLd(base, { name: `${TITLE} · Outlly`, description: DESCRIPTION, path: PATH })} />
      <JsonLd data={breadcrumbJsonLd(base, [{ name: "Home", path: "/" }, { name: "Integrations", path: PATH }])} />
      <JsonLd data={faqJsonLd(faq)} />
      <Shell>
        <Breadcrumbs trail={[{ name: "Home", href: "/" }, { name: "Integrations" }]} />
        <div className="mt-6">
          <PageHead title="Integrations" lead={LEAD} />
        </div>

        {groups.map((g) => (
          <div key={g.status} className="mt-14" data-group={g.status}>
            <h2 className="display text-[1.5rem] tracking-tight">{INTEGRATION_STATUS_LABEL[g.status]}</h2>
            <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {g.items.map((i) => (
                <Card key={i.platform} i={i} live={live} />
              ))}
            </ul>
          </div>
        ))}

        <Prose>
          <h2>How a connection works</h2>
          <ul>
            <li>Outlly publishes and reads results through each platform&apos;s official API.</li>
            <li>You connect by signing in on the platform&apos;s own page and allowing Outlly the access it lists there.</li>
            <li>The access tokens the platform returns are encrypted with AES-256-GCM, decrypted only inside the background jobs that use them, and never sent to your browser.</li>
            <li>You can disconnect an account at any time from Connected accounts in Settings. Its tokens are deleted when you do.</li>
            <li>Outlly posts only when you publish or when a time you scheduled comes.</li>
          </ul>

          <h2>Questions</h2>
          {faq.map((f) => (
            <div key={f.q}>
              <h3>{f.q}</h3>
              <p>{f.a}</p>
            </div>
          ))}
          <p>
            What each platform lets Outlly do is listed in full on the <Link href="/privacy">privacy page</Link>. Plan limits are on the <Link href="/pricing">pricing page</Link>.
          </p>
        </Prose>

        <div className="mt-16 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">Connect your first account</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">The free plan connects any three platforms except X. X is on paid plans.</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className={CTA} />
            <Link href="/about" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              About Outlly
            </Link>
          </div>
        </div>
      </Shell>
    </section>
  );
}
