"use client";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META } from "@/lib/domain";
import { canConnect, connectHref, connectLine, type LiveTile } from "./live-cards";

/**
 * R1403 amendment A: a platform with nothing linked is a slim pill under the card grid, never a card. Once it connects,
 * its pill leaves this list and its card joins the grid. Connect is the pill's only control.
 */
export function LivePill({ t, loading }: { t: LiveTile; loading: boolean }) {
  const name = PLATFORM_META[t.platform].name, can = canConnect(t.slot), href = connectHref(t.platform, t.slot);
  const label = <>Connect<span className="sr-only"> {name}</span></>;
  return (
    <div className="lv-pill glass relative flex h-full items-center gap-3 overflow-hidden rounded-full py-1.5 pl-3 pr-1.5" data-p={t.platform} style={{ ["--lv-c" as string]: `var(${PLATFORM_META[t.platform].colorVar})` }}>
      <span className="lv-halo" aria-hidden="true" />
      <PlatformOrb platform={t.platform} size={28} className="relative shrink-0" />
      <span className="relative min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium leading-5">{name}</span>
        <span className="block truncate text-xs leading-4 text-muted-foreground">{connectLine(name, t.slot)}</span>
      </span>
      {loading ? (
        <span className="relative h-9 w-[92px] shrink-0 animate-pulse rounded-full bg-secondary motion-reduce:animate-none touch:h-11" aria-hidden="true" />
      ) : can ? (
        <Button asChild size="sm" variant="lime" className="lv-connect relative shrink-0 px-4">
          {href.startsWith("/api/") ? <a href={href}>{label}</a> : <Link href={href}>{label}</Link>}
        </Button>
      ) : null}
    </div>
  );
}
