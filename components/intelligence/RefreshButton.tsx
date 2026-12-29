"use client";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { cn } from "@/lib/utils";

/**
 * R1553: Refresh. With the personal layer it first asks the engine to rebuild this workspace's features and profiles
 * (POST /api/intelligence/refresh, plan gated, 2 a minute); either way it then reads the page again. A refusal is
 * said beside the button and the numbers on screen stay as they were.
 * R1618: on a phone it is the icon alone (the word stays for screen readers), and a refusal takes the row under it.
 */
export function RefreshButton({ personal, busy, onRefreshed }: { personal: boolean; busy: boolean; onRefreshed: () => void }) {
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const run = async () => {
    setPending(true);
    setNote(null);
    try {
      if (personal) await api("/api/intelligence/refresh", { method: "POST" });
      onRefreshed();
    } catch (err) {
      setNote(err instanceof ApiError ? err.message : "Refresh did not go through. Try again in a moment.");
    } finally {
      setPending(false);
    }
  };
  const spinning = pending || busy;
  return (
    <>
      <button
        type="button"
        onClick={() => void run()}
        disabled={spinning}
        aria-busy={spinning || undefined}
        className="relative inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full bg-secondary/70 px-4 text-sm font-medium hairline max-sm:px-0 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60 [@media(hover:hover)]:hover:bg-secondary"
      >
        <RefreshCw className={cn("h-4 w-4", spinning && "animate-spin motion-reduce:animate-none")} aria-hidden="true" strokeWidth={1.8} />
        <span className="max-sm:sr-only">{spinning ? "Refreshing" : "Refresh"}</span>
      </button>
      {note && <span className="basis-full text-[13px] text-destructive sm:max-w-sm" role="alert">{note}</span>}
    </>
  );
}
