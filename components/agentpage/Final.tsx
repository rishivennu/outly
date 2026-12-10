"use client";
/**
 * R1450: the last two blocks of the Outlly Agent page. Straight answers (the questions a careful creator asks before
 * trusting an agent, answered from what the product does today), then the closing call to action. The primary
 * button is the site's own sign-up button (it becomes "Join the waitlist" when sign-ups are closed) and lands on the
 * real agent at /agent; signed in, it opens the agent directly. There is no second sign-up flow here.
 */
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { OutlyMark } from "@/components/brand/Logo";
import { Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { useSignedIn } from "@/components/marketing/useSignedIn";
import { FAQ } from "@/components/ui/easy/FAQ";
import { ShaderBackdrop } from "@/components/ui/lightswind/ShaderBackdrop";
import { AGENT_FAQ, AGENT_PAGE, FINAL, HERO } from "@/lib/marketing/agent-page";
import { cn } from "@/lib/utils";
import { glideClick } from "./demo-store";
import { Head } from "./parts";
import s from "./agent.module.css";

const FAQ_ITEMS = AGENT_FAQ.map((f) => ({ id: f.id, question: f.q, answer: f.a }));

export function AgentFaq() {
  return (
    <section className={s.section} aria-labelledby="answers-title">
      <Shell>
        <Head no="07" id="answers-title" eyebrow="Straight answers" title="What it does, and what it leaves to you." />
        <div data-fx="faq" className="mx-auto mt-8 max-w-[820px] sm:mt-10">
          <FAQ items={FAQ_ITEMS} />
        </div>
      </Shell>
    </section>
  );
}

export function FinalCta() {
  const signedIn = useSignedIn();
  const cut = FINAL.title.indexOf(". ") + 1;
  return (
    <section className="pb-[clamp(72px,9vw,128px)] pt-2" aria-labelledby="final-title">
      <Shell>
        {/* The page ends where it began: a window, the day outside, the last thing to do written in the glass. */}
        <div data-fx="final" className={s.final}>
          <svg className={s.finalRivets} aria-hidden="true" focusable="false">
            <rect width="100%" height="100%" rx="38" />
            <rect width="100%" height="100%" rx="38" />
          </svg>
          <div className={cn(s.finalGlass, "px-5 py-12 text-center sm:px-10 sm:py-[72px]")}>
            <div className={s.finalFx} aria-hidden="true">
              <ShaderBackdrop band={0.21} day={1} />
            </div>
            <div className="relative z-[1]">
              <OutlyMark size={44} tone="light" className="mx-auto" />
              <h2 id="final-title" className="display mx-auto mt-5 max-w-[17ch] text-balance text-[clamp(2rem,3.6vw+1rem,3.5rem)]">
                {FINAL.title.slice(0, cut)} <span className={cn("accent-serif", s.accentInk)}>{FINAL.title.slice(cut + 1)}</span>
              </h2>
              <p className={cn("mx-auto mt-4 max-w-[46ch] text-pretty text-[15.5px] leading-relaxed sm:text-[17px]", s.finalBody)}>{FINAL.body}</p>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                {signedIn ? (
                  <Link href={AGENT_PAGE.app} className={s.go}>
                    {HERO.primaryIn}
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                ) : (
                  <SignupCta next={AGENT_PAGE.app} label={FINAL.primary} className={s.go}>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </SignupCta>
                )}
                <a href="#demo" onClick={glideClick("demo")} className={s.glassBtn}>
                  {FINAL.secondary}
                </a>
              </div>
              {/* The whole note is the link: a line of text alone is too small a target for a thumb. */}
              <Link href="/pricing" className={cn("mt-6", s.finalNote)}>
                Outlly Agent is part of the paid plans.
                <span className="font-semibold text-white underline decoration-white/50 underline-offset-4">See pricing</span>
              </Link>
            </div>
          </div>
        </div>
      </Shell>
    </section>
  );
}
