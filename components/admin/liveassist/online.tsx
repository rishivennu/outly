"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

/**
 * R1378: who is online, shared between the console (which polls the queue) and the page heading (which the server
 * renders). The console publishes, the small indicator beside "Live Support" reads. Before the first answer it
 * says "Checking who is online", so the heading row keeps its height while the queue loads.
 */
export type OnlineNow = { online: number; total: number };

let now: OnlineNow | null = null;
const subs = new Set<() => void>();

export function publishOnline(next: OnlineNow | null) {
  if (next === now || (next && now && next.online === now.online && next.total === now.total)) return;
  now = next;
  subs.forEach((f) => f());
}

function subscribe(f: () => void) {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}

export function onlineLine(v: OnlineNow | null) {
  return v ? `${v.online} of ${v.total} ${v.total === 1 ? "specialist" : "specialists"} online` : "Checking who is online";
}

/** The words carry the meaning; the dot only repeats it (green with someone online, grey with nobody). */
export function OnlineStatus({ className }: { className?: string }) {
  const v = useSyncExternalStore(subscribe, () => now, () => null);
  return (
    <p className={cn("inline-flex min-w-0 items-center gap-1.5 text-[12px] font-medium leading-none text-muted-foreground", className)} aria-live="polite">
      <span className={cn("h-2 w-2 shrink-0 rounded-full", v && v.online > 0 ? "bg-success" : "bg-muted-foreground/50")} aria-hidden />
      <span className="truncate">{onlineLine(v)}</span>
    </p>
  );
}
