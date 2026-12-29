"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { api, ApiError } from "@/lib/client/api";
import { useToast } from "@/components/shared/Toast";
import type { DashboardStyle } from "@/lib/dashboard-config";
import { cn } from "@/lib/utils";

/** Classic / Analytics, only shown while the admin lets people pick (1080). The pick is this browser's. */
export function DashboardSwitch({ current, className }: { current: DashboardStyle; className?: string }) {
  const router = useRouter();
  const toast = useToast();
  // 1154: the pick shows the moment you tap it, and the new dashboard is swapped in place (a server refresh,
  // no page load, scroll and the shell kept). A failed save puts the pick back and says why.
  const [picked, setPicked] = useState<DashboardStyle>(current);
  const [saving, setSaving] = useState(false);
  const [swapping, start] = useTransition();
  const [seen, setSeen] = useState(current);
  if (seen !== current) {
    setSeen(current);
    setPicked(current);
  }
  const busy = saving || swapping;
  const go = async (style: DashboardStyle) => {
    if (style === picked || busy) return;
    setPicked(style);
    setSaving(true);
    try {
      await api("/api/me/dashboard", { method: "POST", json: { style } });
      start(() => router.refresh());
    } catch (e) {
      setPicked(current);
      toast(e instanceof ApiError ? e.message : "Couldn't switch the dashboard. Try again.", "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    // R1606: the same quiet liquid-glass trough as the range switch. R1617: 42px tall like the range switch (36px panes,
    // each hit area 44px through .seg-hit), and the pick is the brand's solid lime with dark ink (.dash-on), no glow.
    <div role="radiogroup" aria-label="Dashboard style" aria-busy={busy} data-dash-switch="" className={cn("pulse-seg gseg inline-flex items-center", className)}>
      {(["classic", "pulse"] as const).map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={s === picked}
          aria-disabled={busy || undefined}
          onClick={() => void go(s)}
          className={cn("seg-hit relative h-9 flex-1 whitespace-nowrap rounded-[12px] px-3 text-[13px] font-semibold outline-none transition-[color,background-color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3.5", s === picked ? "dash-on" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground", busy && s === picked && "animate-pulse motion-reduce:animate-none")}
        >
          {s === "classic" ? "Classic" : "Analytics"}
        </button>
      ))}
    </div>
  );
}
