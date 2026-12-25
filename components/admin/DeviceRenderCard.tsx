"use client";
import { useState } from "react";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { againstBefore, deviceClipShare, serverSeconds, workText, type RenderLoad } from "@/lib/render/load-core";
import { ROLLOUT_STEPS, rolloutLine, type DeviceRollout } from "@/lib/render/rollout-core";
import { cn } from "@/lib/utils";
import { Card, CardTitle, Pill } from "./ui";
import { SwitchRow } from "./Switch";

/**
 * R1585: who is offered making videos on their own device (the Editor's "On this device" and Shorts Clipper's "Make on
 * this device"). Either can be switched off, and both can be opened to a share of studios first. Switching it off
 * takes nothing away: videos are then made on Outlly's servers, as before. Saves at once and rolls back on an error.
 * Under the switches: what the servers rendered in the last 7 days against the 7 days before (read when the page
 * opened), so each step of a rollout can be checked against real numbers.
 */
export function DeviceRenderCard({ initial, load }: { initial: DeviceRollout; load: (RenderLoad & { capped: boolean }) | null }) {
  const toast = useToast();
  const [cfg, setCfg] = useState(initial);
  const [busy, setBusy] = useState(false);

  async function save(patch: Partial<DeviceRollout>) {
    if (busy) return;
    const prev = cfg;
    setCfg({ ...cfg, ...patch });
    setBusy(true);
    try {
      const r = await adminApi<{ rendering: DeviceRollout }>("/api/admin/rendering", { method: "PUT", json: patch });
      setCfg(r.rendering);
      toast(rolloutLine(r.rendering));
    } catch (e) {
      setCfg(prev);
      toast(e instanceof Error ? e.message : "Couldn't save.", "error");
    } finally {
      setBusy(false);
    }
  }

  const any = cfg.editor || cfg.clipper;
  const live = any && cfg.percent > 0;
  const share = load ? deviceClipShare(load.now) : null;
  return (
    <Card className="mt-4" data-testid="device-render-card">
      <CardTitle hint="Videos made on the creator's own phone, tablet or computer instead of Outlly's servers." action={<Pill tone={live ? "ok" : "muted"}>{!live ? "Off" : cfg.percent >= 100 ? "On" : `${cfg.percent}%`}</Pill>}>
        Device rendering
      </CardTitle>
      <SwitchRow label="Editor exports" hint="The export window offers On this device. Off: every export is made on Outlly's servers and uses export minutes." on={cfg.editor} disabled={busy} onChange={(v) => save({ editor: v })} />
      <SwitchRow className="mt-2" label="Shorts Clipper clips" hint="Clips offer Make on this device. Off: clips are made on Outlly's servers where the plan has them, or in the tab." on={cfg.clipper} disabled={busy} onChange={(v) => save({ clipper: v })} />
      <fieldset className="mt-4" disabled={busy || !any}>
        <legend className="text-[14px] font-medium">Share of studios</legend>
        <div role="radiogroup" aria-label="Share of studios" className="mt-2 flex flex-wrap gap-2">
          {ROLLOUT_STEPS.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={cfg.percent === n}
              onClick={() => cfg.percent !== n && save({ percent: n })}
              className={cn(
                "min-h-11 min-w-16 rounded-2xl px-4 text-[14px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                cfg.percent === n ? "bg-foreground text-background" : "bg-secondary/60 text-foreground hover:bg-secondary",
              )}
              data-testid={`device-render-share-${n}`}
            >
              {n === 100 ? "Everyone" : `${n}%`}
            </button>
          ))}
        </div>
        <p className="mt-2 text-[12.5px] text-muted-foreground">A studio keeps its place as the share grows, so nobody who has it loses it on the way to Everyone.</p>
      </fieldset>
      <p className="mt-3 text-[13px] text-muted-foreground" aria-live="polite" data-testid="device-render-line">
        {rolloutLine(cfg)} A change reaches a studio the next time it opens the export window or the Clipper.
      </p>
      <div className="mt-4 border-t border-border/60 pt-4" data-testid="device-render-load">
        <h3 className="text-[14px] font-medium">Rendering in the last 7 days</h3>
        {load ? (
          <dl className="mt-2 grid gap-3 text-[13px] sm:grid-cols-2">
            <div>
              <dt className="text-[12px] text-muted-foreground">Editor exports made on the servers</dt>
              <dd className="mt-0.5 font-semibold tabular-nums">{load.now.editorExports}</dd>
              <dd className="text-[12px] text-muted-foreground">{againstBefore(load.now.editorExports, load.before.editorExports)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-muted-foreground">Clips made on the servers</dt>
              <dd className="mt-0.5 font-semibold tabular-nums">{load.now.serverClips}</dd>
              <dd className="text-[12px] text-muted-foreground">{againstBefore(load.now.serverClips, load.before.serverClips)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-muted-foreground">Clips made on creators' devices</dt>
              <dd className="mt-0.5 font-semibold tabular-nums">{load.now.deviceClips}{share === null ? "" : ` (${share}% of all clips)`}</dd>
              <dd className="text-[12px] text-muted-foreground">{againstBefore(load.now.deviceClips, load.before.deviceClips)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-muted-foreground">Time the servers spent rendering</dt>
              <dd className="mt-0.5 font-semibold tabular-nums">{workText(serverSeconds(load.now))}</dd>
              <dd className="text-[12px] text-muted-foreground">{workText(serverSeconds(load.before))} the week before</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-2 text-[13px] text-muted-foreground">These numbers couldn't be read just now. Reload the page to try again.</p>
        )}
        <p className="mt-3 text-[12.5px] text-muted-foreground">
          {load?.capped ? "A week had more records than this page reads, so the real numbers are higher. " : ""}
          Editor exports made on a device aren't counted: nothing about them is sent to Outlly. The servers' time adds up finished videos only, so one that failed or was tried again adds nothing for the part that didn't finish. Clips made on a device include those made in the tab.
        </p>
      </div>
    </Card>
  );
}
