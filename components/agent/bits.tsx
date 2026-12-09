"use client";
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { api, ApiError, offerUpgrade } from "@/lib/client/api";
import { TONE_DOT, UPGRADE_CODES, type Tone } from "./agent-core";

export const CARD = "rounded-[24px] bg-card hairline p-4 sm:p-5";
export const PILL = "inline-flex min-h-[36px] touch:min-h-11 items-center gap-2 rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60";
export const SMALL_BTN = "inline-flex min-h-[36px] touch:min-h-11 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium hairline bg-secondary/60 text-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60";

/** api() plus the agent's own plan answers: not on the plan or runs used up open the upgrade popup. */
export async function agentApi<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  try {
    return await api<T>(url, init);
  } catch (e) {
    if (e instanceof ApiError && e.code && UPGRADE_CODES.has(e.code)) offerUpgrade(e.message, "agent");
    throw e;
  }
}

export const errText = (e: unknown) => (e instanceof ApiError ? e.message : "That didn't go through. Check your connection and try again.");

export function StatusText({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium", className)}>
      <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", TONE_DOT[tone])} />
      {label}
    </span>
  );
}

export function PracticeTag({ className }: { className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full bg-warning/15 px-2 py-0.5 text-[12px] font-semibold text-warning-ink", className)}>Practice</span>;
}

const never = () => () => {};

/** A date and time on the reader's clock. The server HTML says "recently" so it never disagrees with the browser. */
const LONG: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" };

/** Local time only in the browser (the server's zone is not the creator's); "long" is for a planned time, so no "recently". */
export function When({ at, className, long = false }: { at: string | null | undefined; className?: string; long?: boolean }) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  if (!at) return null;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return (
    <time dateTime={at} className={className}>
      {inBrowser ? d.toLocaleString([], long ? LONG : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : long ? "" : "recently"}
    </time>
  );
}

export function SectionTitle({ children, id, aside }: { children: React.ReactNode; id?: string; aside?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 id={id} className="text-[15px] font-semibold tracking-tight">{children}</h2>
      {aside}
    </div>
  );
}
