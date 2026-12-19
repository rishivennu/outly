import Link from "next/link";
import type { MouseEvent } from "react";
import { Film, ImageIcon, Type } from "lucide-react";
import { TEXT_WHERE } from "@/lib/formats";
import { cn } from "@/lib/utils";

/**
 * 1132: the first question on a new post: a video, or a photo? Video is the full journey (every platform);
 * Photo opens the Instagram composer (photo, carousel or Story). Plain links, so it works before any script
 * loads and the browser's back button undoes a pick. R1425: Text opens the same composer with no file, for the
 * four places that take a post of words only.
 */
const KINDS = [
  { kind: "video", href: "/create", label: "Video", icon: Film, hint: "Reels, Shorts, X and more" },
  { kind: "photo", href: "/create?format=photo", label: "Photo", icon: ImageIcon, hint: "Photo, carousel or Story on Instagram" },
  { kind: "text", href: "/create?format=text", label: "Text", icon: Type, hint: TEXT_WHERE },
] as const;
export type PostKind = (typeof KINDS)[number]["kind"];
/** A plain left click, the only one a page may hold back: a new tab or window never loses this one's words. */
export const plainClick = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
/** R1425: `onPick` may hold a switch back (false) to ask first or save first; the page then moves on its own. */
type OnPick = (kind: PostKind, href: string) => boolean;
const held = (onPick: OnPick | undefined, kind: PostKind, href: string) =>
  onPick ? (e: MouseEvent) => { if (plainClick(e) && !onPick(kind, href)) e.preventDefault(); } : undefined;

/** 1170: `inline` is Step 1's compact segmented control: left aligned, one line, the hint beside it. */
export function PostKindSwitch({ value, className, inline, onPick }: { value: PostKind; className?: string; inline?: boolean; onPick?: OnPick }) {
  if (inline)
    return (
      <nav aria-label="What are you posting?" className={cn("flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3", className)}>
        <ul className="inline-grid shrink-0 grid-cols-3 gap-1 rounded-full bg-secondary/60 p-1 hairline">
          {KINDS.map(({ kind, href, label, icon: Icon, hint }) => {
            const on = kind === value;
            return (
              <li key={kind}>
                <Link
                  href={href}
                  onClick={held(onPick, kind, href)}
                  aria-current={on ? "page" : undefined}
                  title={hint}
                  className={cn(
                    "flex min-h-11 items-center justify-center gap-2 rounded-full px-3 text-sm sm:px-4 font-semibold outline-none transition-[background-color,color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                    on ? "bg-foreground text-background shadow-[0_1px_3px_hsl(var(--foreground)/0.18)]" : "text-muted-foreground [@media(hover:hover)]:hover:bg-background/60 [@media(hover:hover)]:hover:text-foreground",
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
        <p className="text-[13px] leading-snug text-muted-foreground pwa:hidden">
          {value === "video" ? "Video post for Reels, Shorts, X and more. Outlly writes the words for each place." : KINDS.find((k) => k.kind === value)!.hint}
        </p>
      </nav>
    );
  return (
    <nav aria-label="What are you posting?" className={cn("flex w-full flex-col items-center", className)}>
      <p className="mb-2 text-sm font-medium text-muted-foreground">What are you posting?</p>
      <ul className="grid w-full max-w-sm grid-cols-3 gap-1.5 rounded-full bg-secondary/60 p-1.5 hairline">
        {KINDS.map(({ kind, href, label, icon: Icon, hint }) => {
          const on = kind === value;
          return (
            <li key={kind}>
              <Link
                href={href}
                onClick={held(onPick, kind, href)}
                aria-current={on ? "page" : undefined}
                title={hint}
                className={cn(
                  "flex min-h-[44px] items-center justify-center gap-2 rounded-full px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-center text-xs text-muted-foreground">{KINDS.find((k) => k.kind === value)!.hint}</p>
    </nav>
  );
}
