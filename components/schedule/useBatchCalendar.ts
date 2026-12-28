"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { batchConflictOf, batchUnits, freqBody, freqParams, hmText, placementBody, type PlaceTime, type PlanViewJson } from "@/lib/schedule/preview-core";
import type { Frequency, HM, Policy, SchedulePrefs } from "@/lib/schedule/calendar-core";
import type { PreviewAsk } from "./ScheduleConflictDialog";
import { useAvailability } from "./useAvailability";
import { unitAccounts, type AvProposal } from "@/lib/schedule/availability-core";

/** GET /api/posts/bulk: the suggested times and, R1589, the calendar they were found on. */
export interface BulkPlan {
  slots: string[];
  peakHours: number[];
  source: "yours" | "none";
  reason: string;
  left: number | null;
  planName: string;
  period?: "week" | "month";
  calendar?: PlanViewJson;
  /** R1601: the batch at its own rhythm from its first day, before any busy day is looked at; null past a year. */
  wanted?: (string | null)[];
  /** R1601: `wanted` checked on the calendar as it is (its conflicts open the dialog). */
  asked?: PlanViewJson;
  prefs?: Omit<SchedulePrefs, "time"> & { time: HM | null };
}

/** R1601: the times a batch starts on: its own rhythm (`wanted`), found free days only where that runs out. */
export const suggestedTimes = (p: BulkPlan): string[] => (p.wanted ? p.wanted.map((w, i) => w ?? p.slots[i] ?? "").filter(Boolean) : p.slots);
/** How a batch is placed when booked (the conflict dialog's choice). */
export type Placement = { policy: Policy; confirmedDays: string[]; holdId: string | null; times?: Record<string, string> };
/** `parts`: R1601, a time per place when the post goes out at its own time on each. */
export type Clash = { current: PlanViewJson | null; changed: { message: string; plan: PlanViewJson | null } | null };
export type BatchItem = { title: string; at: string | null; pinned: boolean; parts?: readonly PlaceTime[] | null };

/** The item id the calendar knows a batch row by: its place in the batch, from 1 (Part 01 is "1"). */
export const itemId = (i: number) => String(i + 1);

/**
 * R1589: one batch on the shared calendar, for every batch screen (videos, photos, text posts, a Clipper series).
 * The suggested times come from the whole calendar at the batch's rhythm; times given by hand are checked as they
 * are; booking sends how it was placed so the server checks it again inside its lock, and a refusal there (the
 * calendar changed) opens the one conflict dialog with fresh free days. Nothing on the calendar already moves.
 */
export function useBatchCalendar(o: { platforms: readonly string[]; accountIds: readonly string[] | null; items: readonly BatchItem[]; format?: "video" | "photo" | "text"; onReplan?: () => void; enabled?: boolean; timing?: "same" | "separate"; nameOf?: (platform: string) => string }) {
  const count = o.items.length;
  const enabled = o.enabled ?? true;
  const [freq, setFreqRaw] = useState<Frequency | null | undefined>(undefined);
  const [clock, setClockRaw] = useState<string | null>(null);
  const [holdId, setHoldId] = useState<string | null>(null);
  const [start, setStartRaw] = useState("");
  const [plan, setPlan] = useState<BulkPlan | null>(null);
  const [handView, setHandView] = useState<PlanViewJson | null>(null);
  const [handChecking, setHandChecking] = useState(false);
  const [clash, setClash] = useState<Clash | null>(null);
  const latest = useRef(o);
  latest.current = o;

  const platformKey = o.platforms.join(",");
  const acctKey = o.accountIds?.join(",") ?? "";
  const freqKey = freq === undefined ? "" : new URLSearchParams(freqParams(freq)).toString();
  useEffect(() => {
    if (!enabled || !count || !platformKey) return setPlan(null);
    let alive = true;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ platforms: platformKey, count: String(count) });
      if (acctKey) q.set("accountIds", acctKey);
      if (freqKey) for (const [k, v] of new URLSearchParams(freqKey)) q.set(k, v);
      if (clock) q.set("time", clock);
      if (start) q.set("start", start);
      api<BulkPlan>(`/api/posts/bulk?${q}`)
        .then((p) => {
          if (!alive) return;
          setPlan(p);
          // The creator's own time of day shows as picked until they choose another.
          setClockRaw((c) => (c === null ? (p.prefs?.time ? hmText(p.prefs.time) : "") : c));
        })
        .catch(() => alive && setPlan(null));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [enabled, count, platformKey, acctKey, freqKey, clock, start]);

  const pinned = o.items.filter((i) => i.pinned).length;
  const timing = o.timing ?? "same";
  const unitsOf = (items: readonly BatchItem[]) => batchUnits(timing === "separate" ? items : items.map((i) => ({ ...i, parts: null })), latest.current.nameOf);
  const units = unitsOf(o.items);
  const timesKey = units.map((u) => `${u.id}=${u.at ?? ""}`).join("|");
  const batchFreq: Frequency | null = freq !== undefined ? freq : (plan?.calendar?.frequency ?? plan?.prefs?.limit ?? null);

  /** POST /api/schedule/preview for the batch as it stands now (or with the times given). */
  const previewAsk = (ask: PreviewAsk) => {
    const cur = latest.current;
    return api<PlanViewJson>("/api/schedule/preview", {
      method: "POST",
      json: {
        platforms: cur.platforms,
        ...(cur.accountIds?.length ? { accountIds: cur.accountIds } : {}),
        items: unitsOf(cur.items).map((u) => ({ id: u.id, title: u.title.trim().slice(0, 200) || null, at: ask.policy === "find" ? null : (ask.at?.[u.id] ?? u.at), ...(u.platforms ? { platforms: u.platforms } : {}) })),
        policy: ask.policy,
        frequency: freqBody(batchFreq),
        ...(clock ? { time: clock } : {}),
        ...(start ? { start } : {}),
        ...(ask.hold ? { hold: true } : {}),
        ...(ask.holdId ? { holdId: ask.holdId } : {}),
        ...(ask.intervalMin !== undefined ? { intervalMin: ask.intervalMin } : {}),
        ...(ask.range !== undefined ? { range: ask.range } : {}),
        ...(ask.maxPerDay !== undefined ? { maxPerDay: ask.maxPerDay } : {}),
      },
    }).then((v) => {
      // R1605: the dialog's own hold is this tab's, never "another tab" on the availability view.
      if (v.holdId) setHoldId(v.holdId);
      return v;
    });
  };

  // Times given by hand (a pick, a CSV time) are checked as they are: the found days only cover the others.
  useEffect(() => {
    if (!enabled || !pinned || !count || !platformKey || latest.current.items.some((r) => !r.at)) return setHandView(null);
    let alive = true;
    setHandChecking(true);
    const t = setTimeout(() => {
      previewAsk({ policy: "custom" })
        .then((v) => alive && setHandView(v))
        .catch(() => alive && setHandView(null))
        .finally(() => alive && setHandChecking(false));
    }, 400);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, timesKey, pinned, count, platformKey, acctKey, freqKey]);

  const view = pinned ? handView : (plan?.asked ?? plan?.calendar ?? null);
  // R1605: the selected accounts' real schedule, from the moment accounts are picked (rows or not).
  const availability = useAvailability({ accountIds: o.accountIds, platforms: o.platforms, start, freq, clock: clock ?? "", orderKey: timesKey, holdId, enabled: o.enabled ?? true });
  const avAccounts = availability.data?.accounts ?? [];
  /** The batch's new posts with their own accounts (a part with its own time goes only to its places). */
  const proposals: AvProposal[] = units.map((u) => ({ id: u.id, at: u.at ?? view?.slots.find((s) => s.id === u.id)?.at ?? null, accounts: unitAccounts(avAccounts, u.platforms) }));
  const replan = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    latest.current.onReplan?.();
  };

  return {
    plan,
    freq: batchFreq,
    setFreq: replan<Frequency>((f) => setFreqRaw(f)),
    clock: clock ?? "",
    setClock: replan<string>((c) => setClockRaw(c)),
    start,
    setStart: replan<string>((d) => setStartRaw(d)),
    view,
    checking: handChecking || (enabled && !plan && count > 0),
    pinned,
    units,
    availability,
    proposals,
    timing,
    previewAsk,
    clash,
    closeClash: () => setClash(null),
    /** The `schedule` field of the booking request. */
    placement: (placed?: Placement) => placementBody({ policy: placed?.policy ?? (pinned ? "custom" : "keep"), freq: batchFreq, confirmedDays: placed?.confirmedDays, holdId: placed?.holdId, timing }),
    /** True (and the dialog opens) when the batch meets the calendar and nobody has chosen what to do yet. */
    needsChoice: (placed?: Placement) => {
      if (placed || !view?.conflicts.days.length) return false;
      setClash({ current: view, changed: null });
      return true;
    },
    /**
     * A booking refused with 409 calendar_conflict (nothing of it written): the dialog again, with the server's fresh
     * free days and the current times checked. True when it was that refusal.
     */
    refused: async (e: unknown, times: Record<string, string>) => {
      const c = batchConflictOf(e);
      if (!c) return false;
      availability.refresh();
      const current = await previewAsk({ policy: "custom", at: times }).catch(() => null);
      setClash({ current, changed: { message: c.message, plan: c.plan } });
      return true;
    },
  };
}
