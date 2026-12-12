"use client";
import Link from "next/link";
import { cn } from "@/lib/utils";

import type { BulkPageKind } from "@/lib/posts/bulk";

const KINDS: { kind: BulkPageKind; label: string; href: string }[] = [
  { kind: "video", label: "Videos", href: "/create/bulk" },
  { kind: "photo", label: "Photos", href: "/create/bulk?kind=photo" },
  { kind: "text", label: "Text", href: "/create/bulk?kind=text" },
];

/** The question asked before a tab drops a batch that has something in it. */
export const switchQuestion = (count: number, to: BulkPageKind) =>
  `Switch to ${KINDS.find((k) => k.kind === to)!.label.toLowerCase()}? The ${count === 1 ? "item" : `${count} items`} in this batch won't come with you.`;

/**
 * Which kind of batch this is. Each is its own planner, so switching starts a fresh batch: with something in the
 * batch it asks first, and while a batch is being booked it doesn't switch at all.
 */
export function BulkKindTabs({ current, count = 0, locked = false }: { current: BulkPageKind; count?: number; locked?: boolean }) {
  return (
    <nav aria-label="Kind of batch" className="mt-4 flex flex-wrap gap-2">
      {KINDS.map((k) => (
        <Link
          key={k.kind}
          href={k.href}
          aria-current={k.kind === current ? "page" : undefined}
          aria-disabled={locked || undefined}
          onClick={(e) => {
            if (k.kind === current) return;
            if (locked || (count > 0 && !window.confirm(switchQuestion(count, k.kind)))) e.preventDefault();
          }}
          className={cn("inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-medium transition hairline", k.kind === current ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground", locked && "pointer-events-none opacity-60")}
        >
          {k.label}
        </Link>
      ))}
    </nav>
  );
}
