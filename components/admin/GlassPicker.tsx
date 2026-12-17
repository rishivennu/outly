"use client";
import { useState } from "react";
import { useToast } from "@/components/shared/Toast";
import { UiPreview } from "@/components/settings/UiStylePref";
import { adminApi } from "@/lib/client/admin-api";
import type { GlassConfig } from "@/lib/ui-style";
import { Card, CardTitle, Pill } from "./ui";
import { Switch } from "./Switch";

/**
 * Admin > Dashboard style > Liquid Glass (R1501): whether people may turn the glass look on in Settings >
 * Personalization, and whether the one-time "Try Liquid Glass" card invites them. Classic stays everyone's default.
 * Saves at once (optimistic, rolls back on error), like the navigation picker above it.
 */
export function GlassPicker({ initial }: { initial: GlassConfig }) {
  const toast = useToast();
  const [cfg, setCfg] = useState(initial);
  const [busy, setBusy] = useState(false);

  async function save(patch: Partial<GlassConfig>, done: (c: GlassConfig) => string) {
    if (busy) return;
    const prev = cfg;
    setCfg({ ...cfg, ...patch });
    setBusy(true);
    try {
      const r = await adminApi<{ glass: GlassConfig }>("/api/admin/glass", { method: "PUT", json: patch });
      setCfg(r.glass);
      toast(done(r.glass));
    } catch (e) {
      setCfg(prev);
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-5">
      <Card>
        <CardTitle hint="Classic stays the default for everyone. People who turn the glass on keep it on every device; its code only loads for them.">Offer Liquid Glass</CardTitle>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-3 rounded-3xl bg-secondary/40 p-5">
            <span className="flex items-center gap-2"><span className="text-[15px] font-semibold">Classic</span><Pill>Default</Pill></span>
            <UiPreview id="classic" />
          </div>
          <div className="flex flex-col gap-3 rounded-3xl bg-secondary/40 p-5">
            <span className="flex items-center gap-2"><span className="text-[15px] font-semibold">Liquid Glass</span><Pill tone={cfg.offer ? "ok" : undefined}>{cfg.offer ? "Offered" : "Off"}</Pill></span>
            <UiPreview id="glass" />
          </div>
        </div>
        <div className="mt-4 grid gap-2">
          <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-2xl bg-secondary/40 px-4 py-3">
            <span className="grid gap-0.5">
              <span className="text-[14px] font-medium">Let people turn on Liquid Glass</span>
              <span className="text-[12.5px] text-muted-foreground">Off: everyone is back on Classic the next time a page loads, and the choice leaves Settings.</span>
            </span>
            <Switch on={cfg.offer} disabled={busy} label="Let people turn on Liquid Glass" onChange={(v) => save({ offer: v }, (c) => (c.offer ? "People can now turn on Liquid Glass in Settings." : "Liquid Glass is off. Everyone is on Classic."))} />
          </label>
          <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-2xl bg-secondary/40 px-4 py-3">
            <span className="grid gap-0.5">
              <span className="text-[14px] font-medium">Show the &ldquo;Try Liquid Glass&rdquo; card</span>
              <span className="text-[12.5px] text-muted-foreground">Once per person, for people on Classic who have not answered it.</span>
            </span>
            <Switch on={cfg.intro} disabled={busy || !cfg.offer} label="Show the Try Liquid Glass card" onChange={(v) => save({ intro: v }, (c) => (c.intro ? "The card will invite people on Classic." : "The card is off."))} />
          </label>
        </div>
      </Card>
    </div>
  );
}
