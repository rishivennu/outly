import type { CSSProperties } from "react";
import { OrbAvatar } from "@/components/brand/OrbAvatar";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { fmtHandle } from "@/lib/handle";
import { themeOf, type BioPublicView } from "@/lib/bio/core";
import { cn } from "@/lib/utils";

/**
 * R1457: a link-in-bio page. The public page (/@handle) and the editor's preview both draw it, so what the creator
 * sees is what visitors get. Colours come from the page's theme only, never from the visitor's Outlly theme.
 * In the preview nothing is a link, so trying the buttons there never counts a tap.
 */
export function BioView({ data, preview = false, className }: { data: BioPublicView; preview?: boolean; className?: string }) {
  const t = themeOf(data.theme);
  const vars = { "--bio-bg": t.bg, "--bio-fg": t.fg, "--bio-muted": t.muted, "--bio-btn": t.btn, "--bio-btn-fg": t.btnFg, "--bio-edge": t.edge, colorScheme: t.dark ? "dark" : "light" } as CSSProperties;
  const ring = "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bio-fg)]";
  return (
    <div data-bio-theme={t.id} style={vars} className={cn("bg-[var(--bio-bg)] text-[var(--bio-fg)]", className)}>
      <div className="mx-auto flex w-full max-w-[30rem] flex-col items-center px-5 pb-10 pt-6">
        {data.banner ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={data.banner} alt="" decoding="async" className="aspect-[3/1] w-full rounded-2xl object-cover" />
        ) : null}
        <div className={cn("rounded-full border-4 border-[var(--bio-bg)] bg-[var(--bio-bg)]", data.banner ? "-mt-12" : "mt-6")}>
          <OrbAvatar avatar={data.avatar} seed={data.seed} size={96} label={`${data.name}'s picture`} />
        </div>
        <h1 className="mt-3 text-center text-[1.375rem] font-semibold leading-tight tracking-tight">{data.name}</h1>
        <p className="mt-1 text-center text-[0.9375rem] text-[var(--bio-muted)]">
          {fmtHandle(data.handle)}
          {data.niche ? <span> · {data.niche}</span> : null}
        </p>
        {data.bio ? <p className="mt-3 whitespace-pre-line text-center text-[0.9375rem] leading-relaxed">{data.bio}</p> : null}
        {data.socials.length > 0 && (
          <ul className="mt-4 flex flex-wrap items-center justify-center gap-2" aria-label="Profiles">
            {data.socials.map((s) => {
              const name = isPlatform(s.platform) ? PLATFORM_META[s.platform].name : s.platform;
              const icon = isPlatform(s.platform) ? <PlatformGlyph platform={s.platform} className="h-5 w-5" /> : null;
              const box = "grid h-11 w-11 place-items-center rounded-full border border-[var(--bio-edge)] bg-[var(--bio-btn)] text-[var(--bio-btn-fg)]";
              return (
                <li key={s.url}>
                  {preview ? (
                    <span className={box} aria-label={`${name}: ${s.label}`} role="img">{icon}</span>
                  ) : (
                    <a href={s.url} rel="me noopener" target="_blank" aria-label={`${name}: ${s.label}`} className={cn(box, ring)}>{icon}</a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data.links.length > 0 ? (
          <ul className="mt-6 flex w-full flex-col gap-3">
            {data.links.map((l) => {
              const box = "flex min-h-[3.25rem] w-full items-center justify-center rounded-2xl border border-[var(--bio-edge)] bg-[var(--bio-btn)] px-5 py-3 text-center text-[0.9375rem] font-medium text-[var(--bio-btn-fg)] [overflow-wrap:anywhere]";
              return (
                <li key={l.id}>
                  {preview ? <span className={box}>{l.label}</span> : <a href={l.href} rel="nofollow ugc noopener" className={cn(box, ring, "transition-transform duration-150 active:scale-[0.98] motion-reduce:transition-none")}>{l.label}</a>}
                </li>
              );
            })}
          </ul>
        ) : preview ? (
          <p className="mt-6 w-full rounded-2xl border border-dashed border-[var(--bio-edge)] px-5 py-4 text-center text-[0.875rem] text-[var(--bio-muted)]">Your buttons show here.</p>
        ) : null}
        <p className="mt-10 text-center text-[0.8125rem] text-[var(--bio-muted)]">
          {preview ? (
            <span>Made with Outlly</span>
          ) : (
            <a href={`/?utm_source=bio&utm_medium=link&utm_campaign=${encodeURIComponent(data.handle)}`} className={cn("underline-offset-4 hover:underline", ring)}>Made with Outlly</a>
          )}
        </p>
      </div>
    </div>
  );
}
