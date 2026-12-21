"use client";
import type { MouseEvent, ReactNode } from "react";
import { PencilLine } from "lucide-react";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { fmt } from "@/components/shell/UserContext";
import { cardTitle, cardWhen, type Density } from "@/components/content/content-view";
import type { PostView } from "@/lib/services";
import { cn, compact as short, formatDuration } from "@/lib/utils";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";

/**
 * R1558: one post in the Content gallery. The picture keeps to itself (only the status and the length sit on it, in
 * the corners); the title, the time and the platforms are in their own area under it, so nothing covers the video.
 */
export function ContentCard({
  p,
  media,
  badge,
  tz,
  views,
  density,
  dense = false,
  picking,
  selected,
  trash,
  openLabel,
  onOpen,
  onQuickEdit,
}: {
  p: PostView;
  media: ReactNode;
  badge: string;
  tz: string;
  views?: number;
  density: Density;
  /** The Compact view: one title line and a smaller footer. */
  dense?: boolean;
  picking: boolean;
  selected: boolean;
  /** The failed card's own delete button sits top-right: the length moves down out of its way. */
  trash: boolean;
  openLabel: string;
  onOpen: (e: MouseEvent<HTMLButtonElement>) => void;
  onQuickEdit: () => void;
}) {
  const title = cardTitle(p);
  const when = cardWhen(p);
  const small = dense || density === "compact";
  const live = p.status === "published" && views ? `${short(views)} views` : null;
  return (
    <div data-content-card className={cn("flex h-full flex-col overflow-hidden rounded-[22px] bg-card/70 hairline transition duration-300 motion-reduce:transition-none", selected && "ring-2 ring-foreground ring-offset-2 ring-offset-background")}>
      <button
        type="button"
        onClick={onOpen}
        // While selecting, the checkbox is the control for keyboards and screen readers; a click on the card still picks it.
        tabIndex={picking ? -1 : undefined}
        className={cn("group flex flex-1 flex-col text-left", FOCUS)}
        aria-label={`${title}, ${p.status}. ${openLabel}`}
      >
        <div className={cn("relative aspect-[9/16] w-full overflow-hidden bg-muted", dense && "aspect-square")}>
          {media}
          <StatusBadge status={badge} className={cn("absolute left-2.5", small && "scale-90 origin-top-left", picking ? "top-[3.6rem]" : "top-2.5")} />
          {p.media?.duration ? <span className={cn("tabular absolute right-2.5 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white", trash ? "top-[3.6rem]" : "top-2.5")}>{formatDuration(p.media.duration)}</span> : null}
        </div>
        <div className={cn("flex min-w-0 flex-col gap-1.5 pr-12", small ? "p-2.5 pr-12" : "p-3 pr-12")}>
          <p title={title} className={cn("font-semibold leading-snug text-foreground", dense ? "line-clamp-1 text-[13px]" : small ? "line-clamp-2 min-h-[2.5em] text-[13px]" : "line-clamp-2 min-h-[2.75em] text-[15px]")}>
            {title}
          </p>
          <p className={cn("truncate text-muted-foreground", small ? "text-[12px]" : "text-[13px]")}>
            {when.label}{" "}
            <time dateTime={when.at}>{fmt(when.at, tz, dense ? { month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
            {live && !dense ? ` \u00b7 ${live}` : ""}
          </p>
          {p.targets.length > 0 && (
            <span className="flex -space-x-1" aria-label={`On ${p.targets.map((t) => t.platform).join(", ")}`}>
              {p.targets.map((t) => (
                <PlatformOrb key={t.id} platform={t.platform} size={small ? 18 : 22} ring />
              ))}
            </span>
          )}
        </div>
      </button>
      {!picking && (
        <button type="button" onClick={onQuickEdit} aria-label={`Quick edit ${title}`} title="Quick edit" className={cn("absolute bottom-1.5 right-1.5 grid h-11 w-11 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground motion-reduce:transition-none", FOCUS)}>
          <PencilLine className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
