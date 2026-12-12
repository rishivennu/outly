import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { WaitlistForm } from "@/components/waitlist/WaitlistForm";
import { Shell } from "./bits";
import { Reveal } from "./Reveal";

/**
 * Waitlist sign-up on the landing page (1137). While waitlist mode is on the whole landing page stays up, and this
 * section sits after the product story, just before the footer. Every "Join the waitlist" button on the page (nav, hero, pricing and footer) scrolls here. Same form, checks and receipt as /waitlist: the API
 * upserts by email, so joining twice keeps the first place in line.
 */
export function WaitlistJoin({ beta, total }: { beta: boolean; total: number }) {
  return (
    <section id="join" aria-labelledby="join-title" className="wlj scroll-mt-24 pb-10 pt-4 sm:pb-16">
      <Shell>
        <Reveal fx="depth" y={40}>
          <div className="wlj-card">
            <div className="wlj-head">
              <p className="wl-eyebrow">
                <span className="wl-live" aria-hidden="true" /> {beta ? "Outlly beta · Early access" : "Outlly · Early access"}
              </p>
              <h2 id="join-title" className="wlj-title">
                Get early access to Outlly. <span className="wl-accent">Get in early.</span>
              </h2>
              <p className="wl-lede">
                Leave your email. We’ll send an invite when a spot opens.
              </p>
            </div>
            <div className="wlj-form scroll-mt-24" data-join-form="">
              <WaitlistForm beta={beta} />
              {total >= 25 && <p className="mt-5 text-center text-[15px] font-semibold text-foreground/80">{total.toLocaleString("en")} creators have joined so far.</p>}
              <p className="mt-3 text-center text-[14px] text-[hsl(var(--ap-ink2))]">
                Already have an account?{" "}
                <Link href="/login" className="inline-flex min-h-11 items-center font-semibold text-foreground underline-offset-4 hover:underline">
                  Sign in<ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </p>
            </div>
          </div>
        </Reveal>
      </Shell>
    </section>
  );
}
