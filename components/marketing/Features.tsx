import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Shell } from "./bits";

const FEATURES = [
  ["Draft captions", "Edit AI-written captions, hooks and titles for each channel.", "/features/ai-caption-generator"],
  ["Cut long videos into shorts", "Find moments worth clipping, reframe them and edit subtitles.", "/features/ai-shorts-clipper"],
  ["Schedule and publish", "Plan posts on a calendar and track delivery to each platform.", "/features/social-media-scheduler"],
  ["See what worked", "Compare views and engagement where platforms report them.", "/features/social-media-analytics"],
] as const;

export function Features() {
  return (
    <section id="features" className="scroll-mt-24 py-10 sm:py-16" aria-labelledby="features-title">
      <Shell className="grid gap-6 md:grid-cols-[minmax(0,.75fr)_minmax(0,1fr)] md:gap-14">
        <div className="min-w-0">
          <h2 id="features-title" className="display max-w-[14ch] text-balance text-[clamp(1.9rem,3.6vw,3.1rem)]">Tools for your next post</h2>
          <Link href="/features" className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold underline-offset-4 hover:underline">Explore all features <ArrowUpRight size={15} aria-hidden="true" /></Link>
        </div>
        <ul className="min-w-0 divide-y divide-border border-y border-border">
          {FEATURES.map(([name, detail, href]) => (
            <li key={href}>
              <Link href={href} className="group flex items-center justify-between gap-4 rounded-md py-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                <span className="min-w-0"><span className="block font-semibold group-hover:underline group-hover:underline-offset-4">{name}</span><span className="mt-0.5 block text-sm text-muted-foreground">{detail}</span></span>
                <ArrowUpRight size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </Shell>
    </section>
  );
}
