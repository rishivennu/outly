"use client";
import { AnimatedUnderline } from "@/components/ui/animated-link";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { afterWelcome } from "@/lib/pwa-welcome";
import { markSummaryAnswered, PRIVACY_SUMMARY } from "@/lib/client/privacy-summary";

export const CONSENT_KEY = "outly-consent";
export type Consent = { v: 1; necessary: true; analytics: boolean; marketing: boolean; at: string };

export function readConsent(): Consent | null {
  try {
    const c = JSON.parse(localStorage.getItem(CONSENT_KEY) ?? "null");
    return c?.v === 1 ? c : null;
  } catch {
    return null;
  }
}
function save(c: Omit<Consent, "v" | "necessary" | "at">) {
  const full: Consent = { v: 1, necessary: true, ...c, at: new Date().toISOString() };
  localStorage.setItem(CONSENT_KEY, JSON.stringify(full));
  // a cookie too, so the server can respect the choice before any script runs
  document.cookie = `${CONSENT_KEY}=${full.analytics ? "a" : ""}${full.marketing ? "m" : ""}n; Path=/; Max-Age=${60 * 60 * 24 * 180}; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  window.dispatchEvent(new CustomEvent("outly:consent", { detail: full }));
}

/**
 * 1147: keep the device id (oly_did, set by middleware) in local storage too, and put it back if the cookie was
 * cleared, so clearing cookies alone does not unlock a second free trial. Strictly necessary; no other data.
 */
const DEVICE_COOKIE = "oly_did";
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function mirrorDeviceId() {
  try {
    const cookie = document.cookie.split("; ").find((c) => c.startsWith(`${DEVICE_COOKIE}=`))?.slice(DEVICE_COOKIE.length + 1) ?? "";
    const kept = localStorage.getItem(DEVICE_COOKIE) ?? "";
    if (DEVICE_ID.test(kept) && kept !== cookie) document.cookie = `${DEVICE_COOKIE}=${kept}; Path=/; Max-Age=${60 * 60 * 24 * 730}; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    else if (DEVICE_ID.test(cookie) && !kept) localStorage.setItem(DEVICE_COOKIE, cookie);
  } catch {
    /* storage blocked: the cookie alone still works */
  }
}

const ROWS = [
  { id: "necessary", title: "Necessary", body: "Sign-in, security, a device id for fraud prevention, your theme and this choice. Always on, the site can't work without them." },
  { id: "analytics", title: "Analytics", body: "Counts of which pages are used and which features are tried, through PostHog (US servers), so we can fix what's confusing. Off until you say yes." },
  { id: "marketing", title: "Marketing", body: "Lets us measure whether our ads work. We never sell your data." },
] as const;

/**
 * GDPR/DPDP-style banner: equal-weight Accept and Reject, granular Customize, re-openable from the footer.
 * Phase 4: it also carries the short data summary, so a first visit meets one surface. Answering it counts as
 * having seen the summary, and the studio's privacy notice stays away (PrivacyNotice reads markSummaryAnswered).
 * R1371: the summary moved behind Customize, one tap away, with the full policy linked from the bar itself.
 */
export function CookieBanner() {
  const path = usePathname();
  const [show, setShow] = useState(false);
  const [custom, setCustom] = useState(false);
  const [prefs, setPrefs] = useState({ analytics: false, marketing: false });
  const [lift, setLift] = useState(false); // clear the studio's floating mobile nav
  useEffect(() => setLift(!!document.querySelector('nav[aria-label="Primary"].fixed')), [path]);

  useEffect(() => {
    mirrorDeviceId();
    const c = readConsent();
    // 1100: on a first launch from the Home Screen the welcome goes first; the choice follows it.
    let off = () => {};
    if (!c) off = afterWelcome(() => setShow(true));
    else setPrefs({ analytics: c.analytics, marketing: c.marketing });
    const open = () => { const c2 = readConsent(); if (c2) setPrefs({ analytics: c2.analytics, marketing: c2.marketing }); setCustom(true); setShow(true); };
    window.addEventListener("outly:consent-open", open);
    return () => {
      off();
      window.removeEventListener("outly:consent-open", open);
    };
  }, []);

  if (!show || path.startsWith("/admin")) return null;
  const done = (c: { analytics: boolean; marketing: boolean }) => { markSummaryAnswered(); save(c); setShow(false); setCustom(false); };

  // R1371: a compact bar first (12-04 audit: the full card covered about 45% of a phone, the sign-up form included).
  // One sentence and the three choices; the data summary, the device-id note and the per-kind switches sit behind
  // Customize. One set of buttons serves both views: beside the sentence, or under the details once they are open.
  const actions = (
    <div className="flex shrink-0 gap-2 max-sm:[&>*]:flex-1">
      {custom ? (
        <Button size="sm" variant="lime" className="min-h-11" onClick={() => done(prefs)}>Save choices</Button>
      ) : (
        <>
          <Button size="sm" variant="primary" className="min-h-11" onClick={() => done({ analytics: true, marketing: true })}>Accept all</Button>
          <Button size="sm" variant="primary" className="min-h-11" onClick={() => done({ analytics: false, marketing: false })}>Reject all</Button>
        </>
      )}
      <Button size="sm" variant="ghost" className="min-h-11" aria-expanded={custom} aria-controls="cc-more" onClick={() => setCustom((c) => !c)}>{custom ? "Back" : "Customize"}</Button>
    </div>
  );

  return (
    <section role="dialog" aria-modal="false" aria-labelledby="cc-title" aria-describedby="cc-body" className={cn("consent-in glass-strong !bg-[hsl(var(--background)/0.96)] fixed bottom-[max(8px,var(--sa-b))] left-[max(0.5rem,var(--sa-l))] right-[max(0.5rem,var(--sa-r))] z-[60] max-h-[calc(100dvh-24px)] overflow-y-auto rounded-[20px] px-3 py-2 shadow-2xl sm:inset-x-auto sm:left-[max(1.25rem,var(--sa-l))] sm:w-[min(720px,calc(100vw-40px))] sm:px-4 sm:py-3 lg:[body:has([data-nav=dock])_&]:bottom-[calc(max(16px,var(--sa-b))+80px)]", lift && "max-lg:bottom-[var(--sa-float)]")}>
      <h2 id="cc-title" className="sr-only">Your data, your call</h2>
      <div className={cn("flex flex-col gap-2", !custom && "sm:flex-row sm:items-center sm:gap-4")}>
        <p id="cc-body" className="min-w-0 flex-1 text-[13px] leading-snug text-muted-foreground">
          We use necessary cookies to run Outlly, and analytics only if you say yes.{" "}
          <Link href="/privacy" className="font-medium text-foreground underline underline-offset-4">Privacy</Link>
        </p>
        {!custom && actions}
      </div>

      <div id="cc-more" className="liquid-panel" data-open={custom}>
        {custom && (
        <div>
          <div className="liquid-inner mt-2 text-[13px] leading-snug text-muted-foreground">
            <ul className="space-y-1" aria-label="How Outlly handles your data">
              {PRIVACY_SUMMARY.map((line) => (
                <li key={line} className="flex gap-2">
                  <span aria-hidden="true" className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[hsl(var(--lime))]" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2">
              We use necessary cookies to run Outlly, including a device id that stops repeat free trials (fraud prevention). With your OK we&apos;d also use analytics to improve it.
            </p>
            <Link href="/privacy" className="mt-1 inline-flex min-h-11 items-center text-[13px] font-medium text-foreground underline underline-offset-4">Read the full policy</Link>
          </div>
          <ul className="liquid-inner mt-2 space-y-2">
            {ROWS.map((r) => {
              const locked = r.id === "necessary";
              const on = locked || prefs[r.id as "analytics" | "marketing"];
              return (
                <li key={r.id} className="flex items-start gap-3 rounded-2xl p-3 hairline">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{r.title}</p>
                    <p className="text-[12.5px] text-muted-foreground">{r.body}</p>
                  </div>
                  {/* 44px hit area around a 48x28 track, so the switch is easy to hit on a phone. */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={`${r.title} cookies`}
                    disabled={locked}
                    onClick={() => setPrefs((p) => ({ ...p, [r.id]: !p[r.id as "analytics" | "marketing"] }))}
                    className="group -my-2 -mr-1 grid h-11 w-14 shrink-0 place-items-center rounded-full disabled:opacity-60"
                  >
                    <span aria-hidden="true" className={cn("box-border inline-flex h-7 w-12 items-center overflow-hidden rounded-full p-1 transition-colors duration-300", on ? "bg-lime" : "bg-secondary hairline")}>
                      <span className={cn("block h-5 w-5 shrink-0 rounded-full bg-white shadow transition-transform duration-500 [transition-timing-function:var(--ease-liquid)]", on ? "translate-x-5" : "translate-x-0")} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        )}
      </div>

      {custom && <div className="mt-2">{actions}</div>}
    </section>
  );
}

export function CookieSettingsButton({ className, animated }: { className?: string; animated?: boolean }) {
  return (
    <button type="button" className={className} onClick={() => window.dispatchEvent(new CustomEvent("outly:consent-open"))}>
      {animated ? <AnimatedUnderline>Cookie settings</AnimatedUnderline> : "Cookie settings"}
    </button>
  );
}
