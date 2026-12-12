"use client";
import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { fmt, useUser } from "@/components/shell/UserContext";
import { api, ApiError } from "@/lib/client/api";
import { PLATFORM_META, isPlatform, type Platform } from "@/lib/domain";
import { RECYCLE_DEFAULTS, RECYCLE_MAX_RUNS, RECYCLE_MAX_WEEKS, RECYCLE_MIN_WEEKS, WEEK_MS } from "@/lib/recycle/core";

type Options = {
  postId: string;
  platforms: { platform: string; open: boolean; why: string | null }[];
  blocked: string | null;
  hasSlots: boolean;
  lastOut: string | null;
  firstSlot: string | null;
  noCover: boolean;
  rule: { id: string; status: string; everyWeeks: number; maxRuns: number; runs: number; nextAt: string } | null;
};

const SELECT = "h-12 w-full rounded-2xl bg-secondary/60 px-3 text-base text-foreground hairline focus-visible:outline-2";
const name = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);
const WEEKS = Array.from({ length: RECYCLE_MAX_WEEKS - RECYCLE_MIN_WEEKS + 1 }, (_, i) => i + RECYCLE_MIN_WEEKS);
const TIMES = Array.from({ length: RECYCLE_MAX_RUNS }, (_, i) => i + 1);

/**
 * R1447: "Repeat every N weeks, M times" for one published post. Each repeat is a copy booked into the next free queue
 * time, so nothing goes out without a slot. The server decides what may repeat; this only shows it.
 */
export function RepeatSheet({ postId, title, open, onOpenChange }: { postId: string; title: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const id = useId();
  const toast = useToast();
  const { timezone } = useUser();
  const [o, setO] = useState<Options | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [everyWeeks, setEvery] = useState<number>(RECYCLE_DEFAULTS.everyWeeks);
  const [maxRuns, setRuns] = useState<number>(RECYCLE_DEFAULTS.maxRuns);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let gone = false;
    setO(null);
    setFailed(null);
    api<Options>(`/api/recycle?postId=${encodeURIComponent(postId)}`)
      .then((r) => !gone && setO(r))
      .catch((e) => !gone && setFailed(e instanceof ApiError ? e.message : "Couldn't load this post. Check your connection and try again."));
    return () => {
      gone = true;
    };
  }, [open, postId]);

  const when = (iso: string) => fmt(iso, timezone, { weekday: "short", month: "short", day: "numeric" });
  const dueAt = o ? new Date(Math.max(Date.now(), (o.lastOut ? Date.parse(o.lastOut) : Date.now()) + everyWeeks * WEEK_MS)).toISOString() : null;
  const canSave = !!o && !o.blocked && o.hasSlots && !o.rule && o.platforms.some((p) => p.open);

  async function save() {
    setBusy(true);
    try {
      await api("/api/recycle", { method: "POST", json: { postId, everyWeeks, maxRuns } });
      toast("Repeating. You can pause or stop it in Repeats.", "ok");
      onOpenChange(false);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't save. Check your connection and try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={(v) => !busy && onOpenChange(v)} title="Repeat this post" description={title} side="center">
      {failed ? (
        <p role="alert" className="text-sm text-destructive">{failed}</p>
      ) : !o ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">Loading…</p>
      ) : o.rule ? (
        <div className="space-y-4 text-sm">
          <p>
            This post already repeats every {o.rule.everyWeeks} weeks, {o.rule.runs} of {o.rule.maxRuns} done.
            {o.rule.status === "active" ? ` Next one after ${when(o.rule.nextAt)}.` : " It is paused."}
          </p>
          <Link href="/content/repeats" className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">Open Repeats</Link>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-w`}>Repeat every</Label>
              <select id={`${id}-w`} className={SELECT} value={everyWeeks} onChange={(e) => setEvery(Number(e.target.value))} disabled={!!o.blocked}>
                {WEEKS.map((w) => <option key={w} value={w}>{w} weeks</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-n`}>How many times</Label>
              <select id={`${id}-n`} className={SELECT} value={maxRuns} onChange={(e) => setRuns(Number(e.target.value))} disabled={!!o.blocked}>
                {TIMES.map((n) => <option key={n} value={n}>{n === 1 ? "Once" : `${n} times`}</option>)}
              </select>
            </div>
          </div>

          <div>
            <p className="text-sm font-medium">Goes to</p>
            <ul className="mt-2 space-y-2">
              {o.platforms.map((p) => (
                <li key={p.platform} className="flex items-start gap-2.5 text-sm">
                  <PlatformOrb platform={p.platform as Platform} size={22} />
                  <span className={p.open ? "" : "text-muted-foreground"}>
                    {name(p.platform)}
                    {p.why && <span className="block text-[13px]">{p.why}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {o.blocked ? (
            <p className="rounded-2xl bg-secondary/60 p-3 text-sm">{o.blocked}</p>
          ) : !o.hasSlots ? (
            <p className="rounded-2xl bg-secondary/60 p-3 text-sm">
              Set your queue times first. Each repeat goes into one.{" "}
              <Link href="/settings#schedule" className="font-medium underline underline-offset-4">Open Queue slots</Link>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Each repeat is a copy that goes into your next free queue time. The first one after {dueAt ? when(dueAt) : "today"}, then every {everyWeeks} weeks. You can edit or cancel any copy in the Calendar.
              {o.noCover ? " Repeats use the platform's own cover, not yours." : ""}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="subtle" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button variant="lime" onClick={save} disabled={!canSave || busy}>{busy ? "Saving…" : "Start repeating"}</Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
