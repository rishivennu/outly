"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { DEFAULT_INTERVAL_MIN, DEFAULT_RANGE, type Frequency, type HM, type LimitScope } from "@/lib/schedule/calendar-core";
import { clockLabel, FREQ_PRESETS, freqBody, gapLabel, GAP_CHOICES, hmText, presetId, rhythmLabel, TIME_CHOICES } from "@/lib/schedule/preview-core";
import { PLATFORM_META, PLATFORMS } from "@/lib/domain";

type Prefs = { limit: Frequency | null; scope: LimitScope; time: HM | null; intervalMin: number | null; range: { from: HM; to: HM } | null; platformTimes: Record<string, HM[]> };
type Answer = { prefs: Prefs; label: string | null; canEdit: boolean };
type Change = { limit?: Partial<Frequency> | null; scope?: LimitScope; time?: string | null; intervalMin?: number | null; range?: { from: string; to: string } | null; platformTimes?: Record<string, string[]> };

const SCOPE_NAME: Record<LimitScope, string> = { workspace: "across the workspace", account: "per account" };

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
  const gap = data?.prefs.intervalMin ?? DEFAULT_INTERVAL_MIN;
  const range = data?.prefs.range ?? DEFAULT_RANGE;
  const from = hmText(range.from);
  const to = hmText(range.to);
  const placeTimes = data?.prefs.platformTimes ?? {};
  const setPlaceTime = (p: string, t: string) => {
    const next: Record<string, string[]> = Object.fromEntries(Object.entries(placeTimes).map(([k, v]) => [k, v.map(hmText)]));
    if (t) next[p] = [t];
    else delete next[p];
    void save({ platformTimes: next }, t ? `${PLATFORM_META[p as keyof typeof PLATFORM_META]?.name ?? p} posts suggest ${clockLabel(t)}.` : "That place uses your usual times.");
  };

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
            The most you post. Batches, Clipper series, Create, the Calendar and the Agent all keep to it. A day that is already full asks you first, and posts you have booked never move.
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

          <p className="mt-4 text-sm" role="status">
            {limit ? `Now: ${rhythmLabel(limit).toLowerCase()}, counted ${SCOPE_NAME[data.prefs.scope]}.` : `Now: no limit. A limit would count ${SCOPE_NAME[data.prefs.scope]}.`}
          </p>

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

          <fieldset className="mt-6" disabled={locked}>
            <legend className="text-sm font-medium">Time rules</legend>
            <div className="mt-2 grid gap-4 sm:grid-cols-3">
              <div>
                <Label htmlFor={`${id}-gap`}>Gap between posts</Label>
                <select id={`${id}-gap`} value={String(gap)} onChange={(e) => void save({ intervalMin: Number(e.target.value) }, `At least ${gapLabel(Number(e.target.value))} between posts.`)} className={SELECT}>
                  {[...new Set([...GAP_CHOICES, gap])].sort((a, b) => a - b).map((m) => (
                    <option key={m} value={m}>{gapLabel(m)}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor={`${id}-from`}>Post from</Label>
                <select id={`${id}-from`} value={from} onChange={(e) => void save({ range: { from: e.target.value, to } }, `Posts go out from ${clockLabel(e.target.value)}.`)} className={SELECT}>
                  {[...new Set([...TIME_CHOICES.filter(Boolean), from])].sort().filter((t) => t < to).map((t) => (
                    <option key={t} value={t}>{clockLabel(t)}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor={`${id}-to`}>Until</Label>
                <select id={`${id}-to`} value={to} onChange={(e) => void save({ range: { from, to: e.target.value } }, `Posts go out until ${clockLabel(e.target.value)}.`)} className={SELECT}>
                  {[...new Set([...TIME_CHOICES.filter(Boolean), "23:30", to])].sort().filter((t) => t > from).map((t) => (
                    <option key={t} value={t}>{clockLabel(t)}</option>
                  ))}
                </select>
              </div>
            </div>
            <details className="mt-4 rounded-2xl p-3 hairline">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">Time for each place</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {PLATFORMS.map((p) => (
                  <div key={p}>
                    <Label htmlFor={`${id}-pt-${p}`}>{PLATFORM_META[p].name}</Label>
                    <select id={`${id}-pt-${p}`} value={placeTimes[p]?.[0] ? hmText(placeTimes[p]![0]!) : ""} onChange={(e) => setPlaceTime(p, e.target.value)} className={SELECT}>
                      {TIME_CHOICES.map((t) => (
                        <option key={t || "usual"} value={t}>{t ? clockLabel(t) : "Usual time"}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </details>
          </fieldset>

          {!data.canEdit && <p className="mt-4 text-sm text-muted-foreground">Only the owner or a manager can change these.</p>}
          {error && <p role="alert" className="mt-3 text-sm text-[hsl(0_72%_42%)] dark:text-destructive">{error}</p>}
        </>
      )}
    </section>
  );
}
