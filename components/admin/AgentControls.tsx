"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { adminApi } from "@/lib/client/admin-api";
import { cn } from "@/lib/utils";
import { Card, CardTitle, StatusBadge, fmtDate } from "./ui";
import { SwitchRow } from "./Switch";
import { LocalTime } from "./LocalTime";

export type AgentConfigView = { enabled: boolean; autopilot: boolean; maxRunsPerTick: number; sweepBudgetMs: number; maxStepsPerRun: number; note: string; router: "v2" | "legacy" };
type Saved = { config: AgentConfigView; changedAt: string | null; changedBy: string | null };

const clampInt = (v: string, min: number, max: number) => Math.max(min, Math.min(max, Math.floor(Number(v) || 0)));

/** R1410 Admin > Agent: the global switch and limits. Super admins change them; everyone else sees them read-only. */
export function AgentControls({ initial, canChange }: { initial: Saved; canChange: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.config);
  const [busy, setBusy] = useState(false);
  const [askOff, setAskOff] = useState(false);
  const [askLegacy, setAskLegacy] = useState(false);
  const cfg = saved.config;
  const dirty = (["autopilot", "maxRunsPerTick", "sweepBudgetMs", "maxStepsPerRun", "note"] as const).some((k) => draft[k] !== cfg[k]);
  const locked = !canChange;

  async function save(patch: Partial<AgentConfigView>, done: string) {
    setBusy(true);
    try {
      const r = await adminApi<Saved & { changed: string[] }>("/api/admin/agent", { method: "PATCH", json: patch });
      setSaved(r);
      setDraft((d) => ({ ...d, ...r.config }));
      toast(r.changed.length ? done : "Nothing changed");
      router.refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
      setAskOff(false);
      setAskLegacy(false);
    }
  }

  return (
    <Card className="mb-4">
      <CardTitle
        hint={saved.changedAt ? <>Last changed by {saved.changedBy ?? "an admin"}, {fmtDate(saved.changedAt)} at <LocalTime at={new Date(saved.changedAt)} /></> : "Not changed since launch."}
        action={<StatusBadge status={cfg.enabled ? "live" : "attention"} label={cfg.enabled ? "Agent on" : "Agent off for everyone"} />}
      >
        Global switch and limits
      </CardTitle>
      <div className={cn("rounded-2xl px-4", cfg.enabled ? "bg-secondary/40" : "bg-warning/10")}>
        <SwitchRow
          label="Outlly Agent for everyone"
          hint={cfg.enabled ? "On: creators whose plan includes the agent can use it." : "Off: no run takes a new step and no automatic reply is sent until this is on again."}
          on={cfg.enabled}
          disabled={busy}
          locked={locked}
          lockedNote="Super admin only"
          onChange={(v) => (v ? save({ enabled: true }, "The agent is on again") : setAskOff(true))}
        />
      </div>
      {/* R1595: kill switch for the v2 router; legacy is the incident fallback for one release. */}
      <div className={cn("mt-3 rounded-2xl px-4", cfg.router === "v2" ? "bg-secondary/40" : "bg-warning/10")}>
        <SwitchRow
          label={cfg.router === "v2" ? "Request router: v2 (new)" : "Request router: legacy (old rules)"}
          hint={cfg.router === "v2" ? "On: chat requests are understood by the v2 router. Turn off only during an incident." : "Off: chat requests use the old rules and planner. Turn on again once the incident is fixed."}
          on={cfg.router === "v2"}
          disabled={busy}
          locked={locked}
          lockedNote="Super admin only"
          onChange={(v) => (v ? save({ router: "v2" }, "Router v2 is on") : setAskLegacy(true))}
        />
      </div>
      <form
        noValidate
        className="mt-4 grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!locked && dirty) save({ autopilot: draft.autopilot, maxRunsPerTick: draft.maxRunsPerTick, sweepBudgetMs: draft.sweepBudgetMs, maxStepsPerRun: draft.maxStepsPerRun, note: draft.note }, "Agent limits saved");
        }}
      >
        <div className="sm:col-span-2">
          <SwitchRow
            label="Automatic replies"
            hint="Off keeps drafts and approvals working; nothing is sent without a person approving it."
            on={draft.autopilot}
            disabled={busy}
            locked={locked}
            lockedNote="Super admin only"
            onChange={(v) => setDraft((d) => ({ ...d, autopilot: v }))}
          />
        </div>
        <div>
          <Label htmlFor="ag-runs">Runs the sweep moves on each minute</Label>
          <Input id="ag-runs" type="number" min={0} max={10} value={draft.maxRunsPerTick} disabled={locked || busy} onChange={(e) => setDraft((d) => ({ ...d, maxRunsPerTick: clampInt(e.target.value, 0, 10) }))} aria-describedby="ag-runs-hint" />
          <p id="ag-runs-hint" className="mt-1 text-[12px] text-muted-foreground">0 to 10. 0 = background runs wait until the creator opens the Agent tab.</p>
        </div>
        <div>
          <Label htmlFor="ag-budget">Sweep time budget (ms)</Label>
          <Input id="ag-budget" type="number" min={1000} max={20000} step={500} value={draft.sweepBudgetMs} disabled={locked || busy} onChange={(e) => setDraft((d) => ({ ...d, sweepBudgetMs: clampInt(e.target.value, 1000, 20000) }))} aria-describedby="ag-budget-hint" />
          <p id="ag-budget-hint" className="mt-1 text-[12px] text-muted-foreground">1,000 to 20,000. The agent stops for this minute once it is spent.</p>
        </div>
        <div>
          <Label htmlFor="ag-steps">Most steps in one run</Label>
          <Input id="ag-steps" type="number" min={1} max={40} value={draft.maxStepsPerRun} disabled={locked || busy} onChange={(e) => setDraft((d) => ({ ...d, maxStepsPerRun: clampInt(e.target.value, 1, 40) }))} aria-describedby="ag-steps-hint" />
          <p id="ag-steps-hint" className="mt-1 text-[12px] text-muted-foreground">1 to 40. Longer plans are cut before they are stored.</p>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="ag-note">Internal note <span className="text-[11.5px]">{draft.note.length}/300</span></Label>
          <Textarea id="ag-note" maxLength={300} rows={2} value={draft.note} disabled={locked || busy} onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value.slice(0, 300) }))} placeholder="Why the switch is set this way" />
        </div>
        {!locked && (
          <div className="sm:col-span-2 flex flex-wrap gap-2">
            <Button type="submit" variant="lime" disabled={busy || !dirty}>Save limits</Button>
            {dirty && <Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(cfg)}>Undo changes</Button>}
          </div>
        )}
      </form>
      <ConfirmDialog
        open={askOff}
        onOpenChange={setAskOff}
        title="Turn the agent off for everyone?"
        body="Every run stops before its next step and no automatic reply is sent. Posts that are already scheduled still go out. Creators see that the agent is paused by Outlly until you turn it on again."
        confirmLabel="Turn the agent off"
        busy={busy}
        onConfirm={() => save({ enabled: false }, "The agent is off for everyone")}
      />
      <ConfirmDialog
        open={askLegacy}
        onOpenChange={setAskLegacy}
        title="Switch the request router to legacy?"
        body="Every creator's chat requests go through the old rules and planner until you switch v2 back on. Runs already in progress keep their plan."
        confirmLabel="Use the legacy router"
        busy={busy}
        onConfirm={() => save({ router: "legacy" }, "Router set to legacy")}
      />
    </Card>
  );
}
