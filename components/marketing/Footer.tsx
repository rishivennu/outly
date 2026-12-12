"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { AnimatedLink } from "@/components/ui/animated-link";
import { useSignedIn } from "./useSignedIn";
import { joinHref, useWaitlist } from "./useWaitlist";
import { useHiddenSections } from "./useHiddenSections";
import { usePathname } from "next/navigation";
import { CookieSettingsButton } from "@/components/shared/CookieConsent";
import { ArrowRight, ArrowUp, LayoutDashboard } from "lucide-react";
import { OutlyLogo } from "@/components/brand/Logo";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { BounceText } from "./Split";
import { FooterWordmark } from "./FooterWordmark";
import { Reveal } from "./Reveal";
import { useBeta } from "./BetaContext";
import { StoreBadges } from "./StoreBadges";
import { ACCESS_LIMITED_LINE } from "@/lib/marketing/product";

/**
 * R1303: short groups instead of two long columns, so the lists sit side by side at about the same height and
 * each heading names what is under it. "Legal" also carries the cookie settings button (rendered after its links).
 *
 * R1367: five groups. Features, Pricing and Integrations are pages now, so the Product group links the pages (the
 * landing sections they replace are still on the home page); "Solutions" lists the pages written for each kind of
 * reader (the paths are lib/marketing/product-pages.ts SOLUTION_PAGES, typed here because this is a client file and
 * that one is long; tests/round-1367 holds the two together); Company gained About.
 *
 * R1358: a link with a `page` goes to that page while the admin has it on (`gate`, a page id in lib/landing.ts),
 * and falls back to its landing section otherwise. "Compare" is the one such link: /compare when the comparison
 * pages are up, the table on the landing page when only that is shown, gone when both are off.
 */
const COLUMNS: { title: string; links: { href: string; label: string; page?: string; gate?: string }[] }[] = [
  {
    title: "Product",
    links: [
      { href: "/features", label: "Features" },
      { href: "/integrations", label: "Integrations" },
      { href: "/pricing", label: "Pricing" },
      { href: "/#compare", label: "Compare", page: "/compare", gate: "versus" },
      { href: "/#how", label: "How it works" },
      { href: "/#why-outlly", label: "Why Outlly" },
    ],
  },
  {
    title: "Solutions",
    links: [
      { href: "/for/creators", label: "For creators" },
      { href: "/for/small-business", label: "For small businesses" },
      { href: "/for/agencies", label: "For agencies" },
    ],
  },
  {
    title: "Support",
    links: [
      { href: "/help", label: "Help centre" },
      { href: "/guides", label: "Guides" },
      { href: "/#faq", label: "FAQ" },
      { href: "/contact", label: "Contact" },
      { href: "/status", label: "Status" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/partners", label: "Partner With Us" },
      { href: "/about", label: "About" },
      { href: "/blog", label: "Blog" },
      { href: "/changelog", label: "Changelog" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "/privacy", label: "Privacy" },
      { href: "/terms", label: "Terms" },
      { href: "/security", label: "Security" },
      { href: "/delete-account", label: "Delete account" },
    ],
  },
];

const PLATFORMS = [
  { id: "instagram", label: "Instagram Reels" },
  { id: "youtube", label: "YouTube Shorts" },
  { id: "x", label: "X posts" },
  { id: "threads", label: "Threads posts" },
  { id: "facebook", label: "Facebook Reels" },
  { id: "linkedin", label: "LinkedIn posts" },
] as const;

/**
 * Footer as one rounded card: a short pitch with the right next step (Dashboard when signed
 * in), five short link groups side by side, the supported destinations (R1374) with the Meta access line (R1469), and the wordmark set huge as a sign-off.
 * Every item is a real link; nothing points at "#".
 *
 * `hide` (R1358): the sections and pages the admin switched off, read on the server by the marketing layout, the
 * same list the nav gets. With it the first HTML already carries the right links, so a crawler never follows a
 * footer link to a page that is switched off.
 */
export function MarketingFooter({ hide }: { hide?: readonly string[] } = {}) {
  const beta = useBeta();
  // The wordmark's signature loop only runs while it is on screen (no repaint work when scrolled away).
  const wordRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wordRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => (el.dataset.play = e.isIntersecting ? "1" : "0"), { rootMargin: "80px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const signedIn = useSignedIn();
  const pathname = usePathname();
  const hidden = useHiddenSections(pathname, hide);
  const waitlist = useWaitlist();
  return (
    <footer className="px-3 pb-3 pt-6 sm:px-6 sm:pb-6">
      <Reveal fx="footer" y={48} className="footer-card relative mx-auto max-w-[1240px] overflow-clip rounded-[32px] sm:rounded-[40px]">
        {/* R1367, five groups: phones two to a row; tablets three; from 1024px all five in a row under the pitch; from
            1280px the pitch takes the first, wider column (room for its button) and the groups share the rest evenly. */}
        <div className="relative grid gap-10 px-6 pb-8 pt-10 sm:px-10 sm:pt-14 md:grid-cols-3 md:gap-x-6 lg:grid-cols-5 xl:grid-cols-[2fr_repeat(5,minmax(0,1fr))] xl:gap-6">
          <div className="md:col-span-3 lg:col-span-5 xl:col-span-1">
            <OutlyLogo size={28} className="text-[20px]" />
            <p className="ft-body mt-4 max-w-sm text-base leading-relaxed text-foreground/75">
              Create, adapt, publish and understand your content across platforms, all from one place.
            </p>
            <Link
              href={signedIn ? "/home" : waitlist ? joinHref(pathname) : "/signup"}
              data-bounce=""
              className="lime-glow group mt-6 inline-flex h-12 items-center gap-2 rounded-full bg-lime px-5 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-px active:scale-95"
            >
              {signedIn ? (
                <>
                  <LayoutDashboard className="h-4 w-4" aria-hidden="true" /> <BounceText text="Open your dashboard" />
                </>
              ) : (
                <>
                  <BounceText text={waitlist ? "Join the waitlist" : "Start creating, it\u2019s free"} />
                  <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
                </>
              )}
            </Link>
            {!signedIn && (
              <p className="ft-fine mt-3 text-[14px] text-foreground/65">
                Already have an account?{" "}
                <Link href="/login" className="font-semibold text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground">
                  Sign in
                </Link>
              </p>
            )}
            <StoreBadges className="mt-6" />
          </div>

          <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:contents">
            {COLUMNS.map((col) => (
              <nav key={col.title} aria-label={col.title}>
                <h2 className="ft-head mb-4 font-sans text-xs font-semibold text-foreground/70">{col.title}</h2>
                <ul className="flex flex-col">
                  {col.links.map((l) => (l.page && l.gate && !hidden.has(l.gate) ? { ...l, href: l.page } : l)).filter((l) => !(l.href.startsWith("/#") && hidden.has(l.href.slice(2)))).map((l) => (
                    <li key={l.href} data-sec={l.href.startsWith("/#") ? l.href.slice(2) : undefined}>
                      <AnimatedLink href={l.href} className="footer-link min-h-11 min-w-11 text-[15px] font-medium text-foreground/80 hover:text-foreground">
                        {l.label}
                      </AnimatedLink>
                    </li>
                  ))}
                  {col.title === "Legal" && (
                    <li>
                      <CookieSettingsButton animated className="footer-link group/al inline-flex min-h-11 items-center text-[15px] font-medium text-foreground/80 hover:text-foreground" />
                    </li>
                  )}
                </ul>
              </nav>
            ))}
          </div>
        </div>

        <div className="ft-rule relative mx-6 flex flex-col gap-4 border-t border-foreground/10 py-6 sm:mx-10 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-2">
            <ul className="flex flex-wrap gap-2" aria-label="Supported destinations">
              {PLATFORMS.map((p) => (
                <li key={p.id} className="ft-chip inline-flex h-9 items-center gap-2 rounded-full bg-foreground/[0.05] px-3.5 text-[13px] font-medium text-foreground/80">
                  <PlatformGlyph platform={p.id} className="h-3.5 w-3.5" />
                  {p.label}
                </li>
              ))}
            </ul>
            <p className="text-[13px] text-foreground/70">{ACCESS_LIMITED_LINE}</p>
          </div>
          <a href="#main" className="ft-top inline-flex h-11 items-center gap-2 self-start rounded-full px-4 text-[14px] font-semibold text-foreground/80 ring-1 ring-foreground/15 transition-colors hover:bg-foreground hover:text-background sm:self-auto">
            Back to top <ArrowUp className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>

        {/* Signed like a signature: a pen draws each letter's outline in turn, the ink floods in, holds, and the word is written again (globals.css fw-pen / fw-ink). */}
        <div ref={wordRef} className="footer-word pointer-events-none select-none">
          <FooterWordmark className="fw-svg" />
        </div>

        <div className="ft-rule ft-fine relative flex flex-col gap-1.5 border-t border-foreground/10 px-6 pb-6 pt-4 text-[13px] text-foreground/70 sm:flex-row sm:items-center sm:justify-between sm:px-10">
          <p>&copy; {new Date().getFullYear()} Outlly. All rights reserved.{beta ? " In beta." : ""}</p>
          <p>Instagram, YouTube, X, Threads, Facebook and LinkedIn are trademarks of their owners. Outlly is not affiliated with them.</p>
        </div>
      </Reveal>
    </footer>
  );
}
