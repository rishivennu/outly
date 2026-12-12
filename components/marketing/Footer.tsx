"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, ArrowUp, MessageCircle, Send } from "lucide-react";
import { CookieSettingsButton } from "@/components/shared/CookieConsent";
import { OutlyLogo } from "@/components/brand/Logo";
import { Pip } from "@/components/brand/Pip";
import { FooterWordmark } from "./FooterWordmark";
import { useHiddenSections } from "./useHiddenSections";
import { useSignedIn } from "./useSignedIn";
import { joinHref, useWaitlist } from "./useWaitlist";
import styles from "./sticker-footer.module.css";

const COLUMNS = [
  { title: "Product", links: [["/features", "Features"], ["/integrations", "Integrations"], ["/pricing", "Pricing"], ["/compare", "Compare", "versus"]] },
  { title: "Solutions", links: [["/for/creators", "For creators"], ["/for/small-business", "For small businesses"], ["/for/agencies", "For agencies"]] },
  { title: "Resources", links: [["/help", "Help centre"], ["/guides", "Guides"], ["/blog", "Blog"], ["/changelog", "Changelog"], ["/status", "Status"]] },
  { title: "Company", links: [["/about", "About"], ["/partners", "Partner with us"], ["/contact", "Contact"]] },
  { title: "Legal", links: [["/privacy", "Privacy"], ["/terms", "Terms"], ["/security", "Security"], ["/delete-account", "Delete account"]] },
] as const;

export function MarketingFooter({ hide, waitlistOn }: { hide: readonly string[]; waitlistOn: boolean }) {
  const word = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = word.current;
    if (!el || !window.matchMedia("(prefers-reduced-motion: no-preference)").matches || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      el.dataset.stamped = "true";
      io.disconnect();
    }, { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const signedIn = useSignedIn();
  const pathname = usePathname();
  const hidden = useHiddenSections(pathname, hide);
  const waitlist = useWaitlist(waitlistOn);
  return (
    <footer className={styles.footer}>
      <div className={styles.frame}>
        <div className={styles.mast}>
          <OutlyLogo size={30} tone="light" />
          <Link className={styles.primary} href={signedIn ? "/home" : waitlist ? joinHref(pathname) : "/signup"}>
            {signedIn ? "Open dashboard" : waitlist ? "Join the waitlist" : "Get started"}
            <ArrowRight size={17} aria-hidden="true" />
          </Link>
          <a href="#main" className={styles.top}>Back to top <ArrowUp size={15} aria-hidden="true" /></a>
          <p className={styles.pitch}>Create, adapt, publish and understand your content across platforms, all from one place.</p>
        </div>
        <div className={styles.field}>
          <div className={styles.links}>
            {COLUMNS.map((group) => (
              <nav key={group.title} aria-label={group.title}>
                <h2>{group.title}</h2>
                <ul>
                  {group.links.filter(([, , gate]) => !gate || !hidden.has(gate)).map(([href, label]) => (
                    <li key={href}><Link href={href} className={styles.link}>{label}</Link></li>
                  ))}
                  {group.title === "Legal" && <li><CookieSettingsButton className={styles.link} /></li>}
                </ul>
              </nav>
            ))}
          </div>
          <div ref={word} className={styles.word} aria-hidden="true">
            <FooterWordmark className="fw-svg" />
            <span className={`${styles.sticker} ${styles.airmail}`}><Send size="52%" strokeWidth={2.4} /></span>
            <span className={`${styles.sticker} ${styles.pip}`}><Pip size={64} mood="happy" /></span>
            <span className={`${styles.sticker} ${styles.note}`}><MessageCircle size="51%" strokeWidth={2.5} /></span>
          </div>
        </div>
        <div className={styles.fine}>
          <p>© {new Date().getUTCFullYear()} Outlly</p>
          <p>Platform names are trademarks of their owners. Outlly is not affiliated with them.</p>
        </div>
      </div>
    </footer>
  );
}
