import Image from "next/image";
import { Mail } from "lucide-react";
import { BrandGlyph } from "@/components/brand/brands";
import { Reveal } from "./Reveal";
import { Shell, SectionHead } from "./bits";
import { FOUNDER, FOUNDER_NOTE, FOUNDER_STICKERS } from "@/lib/marketing/founder";

/** Round outline link, 44 px tall, for the founder's own channels. */
const LINK =
  "inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-[14px] font-medium hairline transition-colors duration-200 hover:bg-[hsl(var(--foreground)/0.06)]";

const NEW_TAB = <span className="sr-only"> (opens in a new tab)</span>;

/**
 * R1577: the founder section. His card (photo, name, where he is, where he posts) and a sticker pile on the left,
 * his note on the right: why he built Outlly, the one rule, and his sign-off. Copy and links: lib/marketing/founder.ts.
 */
export function Founder() {
  return (
    <section id="founder" className="scroll-mt-24 overflow-x-clip py-16 sm:py-20" aria-labelledby="founder-title">
      <Shell>
        <SectionHead
          id="founder-title"
          eyebrow={FOUNDER_NOTE.eyebrow}
          title={<>I was spending more time posting than <span className="accent-serif">creating.</span></>}
          body="Why Outlly exists, from the person building it."
        />

        <div className="mt-12 grid gap-12 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-16">
          <div>
            <Reveal>
              <figure className="w-full max-w-[440px] rounded-[28px] bg-card p-5 hairline sm:p-7">
                <div className="flex items-center gap-5">
                  <Image
                    src={FOUNDER.photo.src}
                    width={FOUNDER.photo.size}
                    height={FOUNDER.photo.size}
                    sizes="(min-width: 640px) 176px, 128px"
                    alt={`${FOUNDER.name}, founder of Outlly`}
                    className="h-32 w-32 shrink-0 rounded-[22px] object-cover sm:h-44 sm:w-44"
                  />
                  <figcaption className="min-w-0">
                    <h3 className="display text-[24px] leading-tight sm:text-[28px]">{FOUNDER.name}</h3>
                    <p className="mt-1 text-[15px] text-muted-foreground">{FOUNDER.role}</p>
                  </figcaption>
                </div>
                <dl className="mt-6 text-[14px]">
                  {[
                    ["Based in", FOUNDER.place],
                    ["Started Outlly", FOUNDER.started],
                    ["Makes videos as", FOUNDER.instagram.handle],
                  ].map(([k, v]) => (
                    <div key={k} className="flex items-baseline justify-between gap-4 border-t border-dashed border-border py-3 last:pb-0">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="text-right font-medium">{v}</dd>
                    </div>
                  ))}
                </dl>
              </figure>
            </Reveal>

            <Reveal y={0} className="stk-wrap mt-8">
              <ul aria-label={`${FOUNDER.name} in short`} className="flex max-w-md flex-wrap items-center gap-x-1 gap-y-2">
                {FOUNDER_STICKERS.map((s, i) => (
                  <li
                    key={s.label}
                    data-flick=""
                    className={`stk flick ${s.tone}`}
                    style={{ ["--si" as string]: i, ["--sr" as string]: `${s.r}deg`, ["--s0" as string]: `${(i % 2 ? 1 : -1) * (22 + i * 4)}deg` }}
                  >
                    {s.label}
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>

          <Reveal delay={0.05} className="max-w-[62ch]">
            <p className="text-pretty text-[17px] leading-[1.7] sm:text-[18px]">{FOUNDER_NOTE.hello}</p>
            <p className="mt-5 text-pretty text-[16px] leading-[1.7] text-muted-foreground sm:text-[17px]">{FOUNDER_NOTE.build}</p>
            <blockquote className="mt-8 border-l-2 border-lime pl-5">
              <p className="eyebrow mb-3">The one rule</p>
              <p className="display text-balance text-[clamp(1.25rem,0.9vw+1rem,1.625rem)] leading-snug">{FOUNDER.rule}</p>
            </blockquote>
            <p className="mt-8 text-pretty text-[16px] leading-[1.7] text-muted-foreground sm:text-[17px]">{FOUNDER_NOTE.public}</p>
            <p className="mt-8 text-[15px] text-muted-foreground">{FOUNDER_NOTE.signoff}</p>
            <p className="accent-serif mt-1 text-[56px] leading-none">Rishi</p>

            <ul aria-label={`Reach ${FOUNDER.name}`} className="mt-9 flex flex-wrap gap-2">
              <li>
                <a href={FOUNDER.linkedin} target="_blank" rel="noopener noreferrer" className={LINK}>
                  <BrandGlyph brand="linkedin" className="h-4 w-4" />
                  LinkedIn{NEW_TAB}
                </a>
              </li>
              <li>
                <a href={FOUNDER.instagram.href} target="_blank" rel="noopener noreferrer" className={LINK}>
                  <BrandGlyph brand="instagram" className="h-4 w-4" />
                  {FOUNDER.instagram.handle}{NEW_TAB}
                </a>
              </li>
              <li>
                <a href={`mailto:${FOUNDER.email}`} className={LINK}>
                  <Mail className="h-4 w-4" aria-hidden="true" />
                  {FOUNDER.email}
                </a>
              </li>
            </ul>
          </Reveal>
        </div>
      </Shell>
    </section>
  );
}
