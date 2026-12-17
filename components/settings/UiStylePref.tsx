"use client";
import { useState } from "react";
import { Check } from "lucide-react";
import { useToast } from "@/components/shared/Toast";
import { useUiStyle } from "@/components/glass/UiStyleProvider";
import { preloadGlass } from "@/components/glass/lazy";
import { ApiError } from "@/lib/client/api";
import type { UiStyle } from "@/lib/ui-style";
import { cn } from "@/lib/utils";

export const UI_TILES: { id: UiStyle; name: string; tag: string; body: string }[] = [
  { id: "classic", name: "Classic", tag: "Original", body: "Outlly as you know it: solid buttons, tabs and switches." },
  { id: "glass", name: "Liquid Glass", tag: "New", body: "Buttons, tabs and switches in clear glass that bends the light under it. Best on a recent browser." },
];

/** A tiny screen with a solid button and tabs, or the same in glass. Drawn in CSS so it follows the theme. */
export function UiPreview({ id }: { id: UiStyle }) {
  const glass = id === "glass";
  return (
    <span aria-hidden="true" className={cn("relative flex h-24 flex-col justify-center gap-2.5 overflow-hidden rounded-2xl p-3", glass ? "bg-[linear-gradient(135deg,hsl(var(--lime)/0.45),hsl(200_90%_60%/0.4)_55%,hsl(280_80%_65%/0.35))]" : "bg-background/60")}>
      <span className={cn("flex h-6 w-[78%] items-center gap-1 rounded-full p-0.5", glass ? "bg-white/15 ring-1 ring-inset ring-white/35 backdrop-blur-sm" : "bg-secondary/80")}>
        <span className={cn("h-full w-1/3 rounded-full", glass ? "bg-white/45 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_2px_6px_rgba(0,0,0,0.12)]" : "bg-background")} />
        <span className="h-1.5 w-1/4 rounded-full bg-foreground/15" />
      </span>
      <span className="flex items-center gap-2">
        <span className={cn("h-6 w-16 rounded-full", glass ? "bg-lime/70 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),inset_0_-1px_0_rgba(0,0,0,0.1)] ring-1 ring-inset ring-white/40" : "bg-lime")} />
        <span className={cn("relative h-4 w-7 rounded-full", glass ? "bg-white/25 ring-1 ring-inset ring-white/40" : "bg-foreground/15")}>
          <span className={cn("absolute right-0.5 top-0.5 h-3 w-3 rounded-full", glass ? "bg-white/80 shadow-[0_1px_3px_rgba(0,0,0,0.2)]" : "bg-background")} />
        </span>
      </span>
    </span>
  );
}

/**
 * Settings > Personalization (R1501): Classic or Liquid Glass. Reads and writes the shared UiStyleProvider, so the
 * studio changes live under the card (no refresh) and every open tab follows. Hidden while the admin does not offer
 * the glass (everyone is on classic then).
 */
export function UiStylePref() {
  const toast = useToast();
  const ui = useUiStyle();
  // R1503: the look being saved. With the Sweep the studio only turns once it is saved, so the picked tile says so.
  const [want, setWant] = useState<UiStyle | null>(null);
  if (!ui || !ui.offer) return null;
  const { style: cur, busy, set } = ui;
  const shown = busy && want ? want : cur;

  const pick = async (s: UiStyle) => {
    if (s === cur || busy) return;
    setWant(s);
    try {
      const v = await set(s, "settings");
      toast(v === "glass" ? "Liquid Glass is on. Classic is one click away here." : "Classic is back.", "ok");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't change it. Check your connection and try again.", "error");
    } finally {
      setWant(null);
    }
  };

  return (
    <section id="studio-style" className="glass scroll-mt-24 rounded-[32px] p-6 sm:p-8" aria-labelledby="ui-style-h" data-ui-pref="">
      <h2 id="ui-style-h" className="text-2xl font-semibold tracking-tight">Studio style</h2>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">How buttons, tabs and switches look in your studio, on this device and every other.</p>
      <fieldset aria-busy={busy || undefined} className="mt-5 aria-busy:opacity-60">
        <legend className="sr-only">Studio look</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {UI_TILES.map((t) => {
            const on = shown === t.id;
            return (
              <label
                key={t.id}
                onPointerEnter={t.id === "glass" ? preloadGlass : undefined}
                className={cn("relative flex min-h-11 cursor-pointer flex-col gap-3 rounded-[24px] p-4 transition-[background-color,box-shadow] focus-within:ring-2 focus-within:ring-ring", on ? "bg-secondary ring-1 ring-inset ring-lime/50" : "ring-1 ring-inset ring-foreground/[0.08] hover:bg-foreground/[0.06]")}
              >
                <input type="radio" name="ui-style" value={t.id} checked={on} onChange={() => void pick(t.id)} className="sr-only" />
                <span className="flex items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">{t.name}</span>
                    <span className={cn("rounded-full px-2 py-0.5 text-[11.5px] font-medium", t.id === "glass" ? "bg-lime text-lime-foreground" : "bg-foreground/[0.08] text-muted-foreground")}>{t.tag}</span>
                  </span>
                  {on && (
                    <span className="inline-flex items-center gap-1 text-[12.5px] font-medium text-foreground">
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      {busy ? "Saving" : "On"}
                    </span>
                  )}
                </span>
                <UiPreview id={t.id} />
                <span className="text-[13.5px] text-muted-foreground">{t.body}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </section>
  );
}
