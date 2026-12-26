"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import type { Frequency, HM, LimitScope } from "@/lib/schedule/calendar-core";
import { clockLabel, FREQ_PRESETS, freqBody, hmText, presetId, rhythmLabel, TIME_CHOICES } from "@/lib/schedule/preview-core";

type Prefs = { limit: Frequency | null; scope: LimitScope; time: HM | null };
type Answer = { prefs: Prefs; label: string | null; canEdit: boolean };
type Change = { limit?: Partial<Frequency> | null; scope?: LimitScope; time?: string | null };

const SELECT = "h-12 w-full rounded-2xl bg-secondary/60 px-4 text-base text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60";

/**
 * R1589: the workspace's posting limit (GET/PATCH /api/schedule/prefs). Every scheduler keeps to it: batches, Clipper
 * series, Create, the Calendar, the Agent and the planner. Saves on every change; posts already booked never move.
 */
export function PostingLimitCard() {
  const toast = useToast();
  const id = useId();
  const [data, setData] = useState<Answer | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);

  const load = () => {
    const n = ++asked.current;
    setFailed(false);
    api<Answer>("/api/schedule/prefs")
      .then((a) => n === asked.current && setData(a))
      .catch(() => n === asked.current && setFailed(true));
  };
  useEffect(load, []);

  async function save(change: Change, said: string) {
    setBusy(true);
    setError(null);
    const n = ++asked.current;
    try {
      const a = await api<Answer>("/api/schedule/prefs", { method: "PATCH", json: change });
      if (n === asked.current) setData(a);
      toast(said, "ok");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't save that. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const limit = data?.prefs.limit ?? null;
  const picked = limit ? presetId(limit) : "off";
  const time = data?.prefs.time ? hmText(data.prefs.time) : "";
  const locked = busy || !data?.canEdit;

  const pickLimit = (v: string) => {
    if (v === "off") return void save({ limit: null }, "No posting limit.");
    const p = FREQ_PRESETS.find((x) => x.id === v);
    if (p) void save({ limit: freqBody(p.freq) }, `Limit set: ${rhythmLabel(p.freq).toLowerCase()}.`);
  };

  return (
    <section className="glass rounded-[32px] p-6 sm:p-8" aria-labelledby={`${id}-h`}>
      <div className="mb-5 flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-secondary/70 hairline" aria-hidden="true">
          <Gauge className="h-5 w-5" />
        </span>
        <div>
          <h2 id={`${id}-h`} className="text-2xl font-semibold tracking-tight">Posting limit</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            The most you post. Batches, Clipper series, Create, the Calendar and the Agent all keep to it, and skip days that are already full. Posts you have booked never move.
          </p>
        </div>
      </div>

      {failed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-muted-foreground">Couldn&apos;t load your posting limit. Check your connection and try again.</p>
          <Button variant="outline" size="sm" onClick={load}>Try again</Button>
        </div>
      ) : !data ? (
        <div className="skeleton h-24 rounded-2xl" aria-hidden="true" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${id}-limit`}>Most posts</Label>
              <select id={`${id}-limit`} value={picked} disabled={locked} onChange={(e) => pickLimit(e.target.value)} className={SELECT}>
                <option value="off">No limit</option>
                {FREQ_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{rhythmLabel(p.freq)}</option>
                ))}
                {picked === "custom" && <option value="custom">{rhythmLabel(limit)}</option>}
              </select>
            </div>
            <div>
              <Label htmlFor={`${id}-time`}>Usual time</Label>
              <select id={`${id}-time`} value={time} disabled={locked} onChange={(e) => void save({ time: e.target.value || null }, e.target.value ? `New posts suggest ${clockLabel(e.target.value)}.` : "New posts suggest your best times.")} className={SELECT}>
                {TIME_CHOICES.map((t) => (
                  <option key={t || "best"} value={t}>{t ? clockLabel(t) : "Your best times"}</option>
                ))}
              </select>
            </div>
          </div>

          {limit && (
            <fieldset className="mt-5" disabled={locked}>
              <legend className="text-sm font-medium">Count posts</legend>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:gap-3">
                {(
                  [
                    ["workspace", "Across the workspace", "A post sent to several accounts at once counts as one."],
                    ["account", "Per account", "Each account gets the limit on its own."],
                  ] as const
                ).map(([v, name, hint]) => (
                  <label key={v} className="flex min-h-11 flex-1 cursor-pointer items-start gap-3 rounded-2xl p-3 hairline has-[:checked]:bg-secondary/70 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
                    <input type="radio" name={`${id}-scope`} value={v} checked={data.prefs.scope === v} onChange={() => void save({ scope: v }, v === "workspace" ? "Counted across the workspace." : "Counted per account.")} className="mt-1 h-4 w-4 accent-[hsl(var(--foreground))]" />
                    <span>
                      <span className="block text-sm font-medium">{name}</span>
                      <span className="block text-xs text-muted-foreground">{hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {!data.canEdit && <p className="mt-4 text-sm text-muted-foreground">Only the owner or a manager can change these.</p>}
          {error && <p role="alert" className="mt-3 text-sm text-[hsl(0_72%_42%)] dark:text-destructive">{error}</p>}
        </>
      )}
    </section>
  );
}
