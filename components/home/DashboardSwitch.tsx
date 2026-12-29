"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ChartNoAxesCombined, LayoutGrid } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { useToast } from "@/components/shared/Toast";
import type { DashboardStyle } from "@/lib/dashboard-config";
import { cn } from "@/lib/utils";

const STYLES = [
  { style: "classic", label: "Classic", Icon: LayoutGrid },
  { style: "pulse", label: "Analytics", Icon: ChartNoAxesCombined },
] as const;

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
    // R1621: two icons beside the greeting (36px panes, 44px to the touch through .seg-hit and the pane's width). The
    // names stay as each radio's label and tooltip. The pick is a quiet raised pane (.dash-on); lime is kept for
    // actions, the picked accounts and good news.
    <div role="radiogroup" aria-label="Dashboard style" aria-busy={busy} data-dash-switch="" className={cn("pulse-seg gseg inline-flex shrink-0 items-center", className)}>
      {STYLES.map(({ style: s, label, Icon }) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={s === picked}
          aria-label={label}
          title={label}
          aria-disabled={busy || undefined}
          onClick={() => void go(s)}
          className={cn("seg-hit relative grid h-9 w-11 place-items-center rounded-[12px] outline-none transition-[color,background-color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring", s === picked ? "dash-on" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground", busy && s === picked && "animate-pulse motion-reduce:animate-none")}
        >
          <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
