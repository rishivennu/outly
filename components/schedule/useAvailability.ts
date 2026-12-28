"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { freqParams } from "@/lib/schedule/preview-core";
import type { Frequency } from "@/lib/schedule/calendar-core";
import { selectionKey, type AvailabilityJson } from "@/lib/schedule/availability-core";

/** The query GET /api/schedule/availability takes for these accounts and this batch. */
export function availabilityQuery(o: { accountIds: readonly string[] | null; platforms: readonly string[]; start: string; freq: Frequency | null | undefined; clock: string; find?: number; span?: number; holdId?: string | null }) {
  const q = new URLSearchParams();
  if (o.accountIds?.length) q.set("accountIds", o.accountIds.join(","));
  else q.set("platforms", o.platforms.join(","));
  if (o.start) q.set("from", o.start);
  if (o.freq !== undefined) for (const [k, v] of Object.entries(freqParams(o.freq))) q.set(k, v);
  if (o.clock) q.set("time", o.clock);
  if (o.find) q.set("find", String(o.find));
  if (o.span) q.set("span", String(o.span));
  if (o.holdId) q.set("excludeHold", o.holdId);
  return q;
}

/**
 * R1605: the selected accounts' real schedule, read from the server as soon as accounts are picked (no batch rows
 * needed) and again whenever the accounts, first day, rhythm, time or the batch's order/times change. Debounced, and
 * each new read aborts the one before. It is for seeing the calendar only: booking is checked again on the server.
 */
export function useAvailability(o: { accountIds: readonly string[] | null; platforms: readonly string[]; start: string; freq: Frequency | null | undefined; clock: string; orderKey: string; holdId?: string | null; enabled?: boolean }) {
  const enabled = o.enabled ?? true;
  const [data, setData] = useState<AvailabilityJson | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [found, setFound] = useState<AvailabilityJson["found"] | null>(null);
  const [finding, setFinding] = useState(false);
  const [tick, setTick] = useState(0);
  // The Existing schedule panel: open, and the one account it shows (null = every selected account).
  const [panel, setPanel] = useState<{ open: boolean; account: string | null }>({ open: true, account: null });
  const ctrl = useRef<AbortController | null>(null);
  const findCtrl = useRef<AbortController | null>(null);
  const dataKey = useRef("");
  const latest = useRef(o);
  latest.current = o;
  const acctKey = o.accountIds?.join(",") ?? "";
  const platformKey = o.platforms.join(",");
  const key = selectionKey(o.accountIds, o.platforms);
  const freqKey = o.freq === undefined ? "" : JSON.stringify(o.freq);
  // Another selection: the old answer goes at once (a failed read never leaves the previous accounts up).
  useEffect(() => setData((d) => (d && dataKey.current !== key ? null : d)), [key]);
  useEffect(() => {
    if (!enabled || (!acctKey && !platformKey)) {
      ctrl.current?.abort();
      findCtrl.current?.abort();
      setData(null);
      setLoading(false);
      setFinding(false);
      return;
    }
    const t = setTimeout(() => {
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      setLoading(true);
      api<AvailabilityJson>(`/api/schedule/availability?${availabilityQuery(latest.current)}`, { signal: c.signal, cache: "no-store" })
        .then((v) => {
          if (c.signal.aborted) return;
          dataKey.current = key;
          setData(v);
          setError(false);
        })
        .catch(() => !c.signal.aborted && setError(true))
        .finally(() => !c.signal.aborted && setLoading(false));
    }, 300);
    return () => clearTimeout(t);
  }, [enabled, acctKey, platformKey, o.start, freqKey, o.clock, o.orderKey, o.holdId, tick]);
  useEffect(
    () => () => {
      ctrl.current?.abort();
      findCtrl.current?.abort();
    },
    [],
  );
  // Found dates belong to the accounts and rhythm they were found for.
  useEffect(() => setFound(null), [acctKey, platformKey, o.start, freqKey, o.clock]);

  /** Find free dates: always a fresh read, never the last answer. */
  const find = useCallback(async (count: number) => {
    // A debounced read landing later must not overwrite the found answer.
    ctrl.current?.abort();
    findCtrl.current?.abort();
    setLoading(false);
    const c = new AbortController();
    findCtrl.current = c;
    const k = selectionKey(latest.current.accountIds, latest.current.platforms);
    setFinding(true);
    try {
      const v = await api<AvailabilityJson>(`/api/schedule/availability?${availabilityQuery({ ...latest.current, find: Math.max(1, count) })}`, { signal: c.signal, cache: "no-store" });
      if (c.signal.aborted) return null;
      dataKey.current = k;
      setData(v);
      setFound(v.found ?? { dates: [], more: false });
      return v.found ?? null;
    } catch {
      if (!c.signal.aborted) setFound(null);
      return null;
    } finally {
      if (!c.signal.aborted) setFinding(false);
    }
  }, []);

  return {
    data,
    /** The accounts asked for now (an answer is only shown for these). */
    selection: { accountIds: o.accountIds, platforms: o.platforms },
    loading,
    error,
    found,
    finding,
    find,
    clearFound: () => setFound(null),
    refresh: () => setTick((n) => n + 1),
    panel,
    setPanel,
    /** View schedule: the panel open on one account (or all), scrolled into view when it is on screen. */
    viewAccount: (account: string | null) => {
      setPanel({ open: true, account });
      requestAnimationFrame(() => document.getElementById("existing-schedule")?.scrollIntoView({ block: "nearest" }));
    },
  };
}
export type Availability = ReturnType<typeof useAvailability>;
