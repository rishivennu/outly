import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Shell } from "./bits";
import { LogoTicker } from "./LogoTicker";
import type { Platform } from "@/lib/domain";
import { ACCESS_LIMITED_LINE, LIMITED_EXTRA, LINKEDIN_PAGES_NOTE, TIKTOK_PENDING, publicLive } from "@/lib/marketing/product";

export function Platforms({ configured }: { configured: readonly Platform[] }) {
  const live = publicLive(configured);
  return (
    <section id="platforms" className="scroll-mt-24 pb-10 pt-4 sm:pb-14" aria-labelledby="platforms-title">
      <h2 id="platforms-title" className="sr-only">Where Outlly publishes</h2>
      <LogoTicker configured={configured} />
      <Shell className="mt-4 text-center">
        <p className="mx-auto max-w-2xl text-[14px] leading-relaxed text-muted-foreground">
          {live.includes("x") && "X is on paid plans. "}
          {LIMITED_EXTRA.some((p) => !live.includes(p)) && configured.includes("threads") && configured.includes("facebook") && `${ACCESS_LIMITED_LINE} `}
          {!live.includes("tiktok") && TIKTOK_PENDING}
          {live.includes("linkedin") && <> LinkedIn publishing is for personal profiles. {LINKEDIN_PAGES_NOTE}</>}
        </p>
        <Link href="/integrations" className="bx-link mt-2 inline-flex min-h-11 items-center gap-1.5">See all integrations <ArrowUpRight size={15} aria-hidden="true" /></Link>
      </Shell>
    </section>
  );
}
