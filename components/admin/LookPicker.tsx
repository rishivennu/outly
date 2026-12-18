"use client";
import { useState } from "react";
import { Check } from "lucide-react";
import { Card, Pill } from "@/components/admin/ui";
import { useToast } from "@/components/shared/Toast";
import { useAfterHydration, useUiStyle } from "@/components/glass/UiStyleProvider";
import { hasWebGL2, preloadGlass } from "@/components/glass/lazy";
import { UiPreview } from "@/components/settings/UiStylePref";
import type { UiStyle } from "@/lib/ui-style";
import { cn } from "@/lib/utils";

const TILES: { id: UiStyle; name: string; tag: string; body: string }[] = [
  { id: "classic", name: "Classic", tag: "Original", body: "The console as it is: solid buttons, tabs and switches." },
  { id: "glass", name: "Liquid Glass", tag: "New", body: "Buttons, tabs, switches and the phone tab bar in clear glass that bends the light under it." },
];

/**
 * R1522: My account > Console look. Classic or Liquid Glass for this admin, on this browser. Reads and writes the
 * console's UiStyleProvider (AdminUiProvider), so the console changes under the card with no reload.
 */
export function LookPicker() {
  const toast = useToast();
  const ui = useUiStyle();
  const live = useAfterHydration();
  const [want, setWant] = useState<UiStyle | null>(null);
  if (!ui) return null;
  const { style: cur, busy, set } = ui;
  const shown = busy && want ? want : cur;
  const noGl = live && !hasWebGL2();

  const pick = async (s: UiStyle) => {
    if (s === cur || busy) return;
    setWant(s);
    try {
      const v = await set(s, "settings");
      toast(v === "glass" ? "Liquid Glass is on. Classic is one click away here." : "Classic is back.", "ok");
    } catch {
      toast("Couldn't change it. Try again.", "error");
    } finally {
      setWant(null);
    }
  };

  return (
    <Card data-look-picker="">
      <p id="look-picker-hint" className="mb-4 max-w-[62ch] text-[13.5px] leading-normal text-muted-foreground">
        Your pick, remembered on this browser. Only you see it; what creators are offered is set in Dashboard style.
      </p>
      <fieldset aria-busy={busy || undefined} aria-describedby="look-picker-hint">
        <legend className="sr-only">Console look</legend>
        <div className="grid gap-3 md:grid-cols-2">
          {TILES.map((t) => {
            const on = shown === t.id;
            return (
              <label
                key={t.id}
                onPointerEnter={t.id === "glass" ? preloadGlass : undefined}
                className={cn("relative flex min-h-11 cursor-pointer flex-col gap-3 rounded-3xl bg-secondary/40 p-5 transition-shadow focus-within:ring-2 focus-within:ring-ring", on && "ring-1 ring-inset ring-lime/40")}
              >
                <input type="radio" name="admin-look" value={t.id} checked={on} onChange={() => void pick(t.id)} className="sr-only" />
                <span className="flex items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">{t.name}</span>
                    <Pill tone={t.id === "glass" ? "lime" : "muted"}>{t.tag}</Pill>
                  </span>
                  {on && (
                    <Pill tone="ok">
                      <Check className="h-3 w-3" aria-hidden />
                      {busy ? "Switching" : "In use"}
                    </Pill>
                  )}
                </span>
                <UiPreview id={t.id} />
                <span className="text-[13.5px] text-muted-foreground">{t.body}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {noGl && shown === "glass" && <p className="mt-3 text-[13px] text-muted-foreground">This browser can't draw the glass, so the console stays Classic here.</p>}
    </Card>
  );
}
