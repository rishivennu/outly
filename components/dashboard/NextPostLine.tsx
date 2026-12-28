import Link from "next/link";
import { nextPostCopy, type NextPostLine as Next } from "@/lib/home/next-post";

/**
 * R1615: Home's status line, shared by the dashboard and its loading skeleton so nothing moves when the numbers land.
 * One tappable line: the sentence in full, then the post's title (or "Schedule one"), which gives way first. On a phone
 * the title sits on its own line under the sentence.
 */
export function NextPostLine({ next }: { next: Next | null }) {
  const c = nextPostCopy(next);
  return (
    <Link href={c.href} aria-label={c.label} data-next-post="" className="pulse-status min-w-0 max-w-full rounded-full max-sm:flex-wrap max-sm:items-start max-sm:gap-y-0.5 max-sm:rounded-2xl touch:min-h-11 [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <span className="pulse-status-dot shrink-0 max-sm:mt-1.5" aria-hidden="true" />
      <span aria-hidden="true" className="shrink-0 font-medium text-foreground/85 max-sm:min-w-0 max-sm:flex-1">{c.lead}</span>
      {next ? (
        <span aria-hidden="true" className="min-w-0 truncate max-sm:basis-full max-sm:pl-4">
          <span className="max-sm:hidden">{"\u00b7 "}</span>
          {c.detail}
        </span>
      ) : (
        <span aria-hidden="true" className="shrink-0 underline underline-offset-4">{c.detail}</span>
      )}
    </Link>
  );
}
