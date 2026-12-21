"use client";
import { useCallback, useEffect, useState } from "react";
import type { ApprovalView, EventView, UsageView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText, SMALL_BTN, StatusText, When } from "./bits";
import { unwrap, usageLine, usagePct, type Tone } from "./agent-core";
import { ApprovalCard } from "./ApprovalCard";

const LEVEL_TONE: Record<EventView["level"], Tone> = { info: "idle", warn: "warn", error: "bad" };
const ACTOR: Record<EventView["actor"], string> = { creator: "You", agent: "Agent", system: "Outlly", admin: "Outlly team" };

/** Only what happened, newest first, from the audit log. */
export function ActivityList({ initial }: { initial: EventView[] }) {
  const [events, setEvents] = useState(initial);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (cursor?: string | null) => {
    setBusy(true);
    try {
      const r = await agentApi<{ events: EventView[]; next: string | null }>(cursor ? `/api/agent/activity?cursor=${encodeURIComponent(cursor)}` : "/api/agent/activity");
      setEvents((old) => (cursor ? [...old, ...r.events] : r.events));
      setNext(r.next);
      setLoaded(true);
      setProblem(null);
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      {events.length === 0 && !busy && <p className="text-sm text-muted-foreground">Nothing has happened yet.</p>}
      <ol className="grid grid-cols-1 gap-2">
        {events.map((e) => (
          <li key={e.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-[13px]">
            <StatusText tone={LEVEL_TONE[e.level]} label={ACTOR[e.actor]} className="w-24 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              <span className="[overflow-wrap:anywhere]">{e.summary}</span>
              <span className="block text-[12px] text-muted-foreground"><When at={e.at} /></span>
            </span>
          </li>
        ))}
      </ol>
      {problem && <p className="mt-2 text-sm text-destructive">{problem}</p>}
      {loaded && next && (
        <button type="button" className={cn(SMALL_BTN, "mt-3")} disabled={busy} onClick={() => load(next)}>{busy ? "Loading…" : "Load more"}</button>
      )}
    </div>
  );
}

/** Every pending approval, not only the current run's. */
export function ApprovalsList({ initial, canDecide, now, onDecided }: { initial: ApprovalView[]; canDecide: boolean; now: number; onDecided: () => void }) {
  const [items, setItems] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await agentApi<unknown>("/api/agent/approvals?status=pending");
      setItems(unwrap<ApprovalView[]>(r, "approvals") ?? []);
      setProblem(null);
    } catch (e) {
      setProblem(errText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="grid grid-cols-1 gap-3">
      {problem && <p className="text-sm text-destructive">{problem}</p>}
      {items.length === 0 && !problem && <p className="text-sm text-muted-foreground">Nothing is waiting for you.</p>}
      {items.map((a) => (
        <ApprovalCard key={`${a.id}-${a.version}`} a={a} canDecide={canDecide} now={now} onDecided={() => (void load(), onDecided())} />
      ))}
    </div>
  );
}

/** `bare` (R1554): inside the side panel's Usage tab, without its own card and heading. */
export function UsageStrip({ usage, bare = false }: { usage: UsageView; bare?: boolean }) {
  // R1440: replies from a top-up pack count on top of the plan's own, and are named under the bar.
  const extra = usage.replies.extra ?? 0;
  const rows = [
    { label: "Tasks this month", used: usage.runs.used, limit: usage.runs.limit, note: null as string | null },
    { label: "Automatic replies", used: usage.replies.used, limit: usage.replies.limit + extra, note: extra > 0 ? `Includes ${extra} from a top-up` : null },
  ];
  return (
    <section className={bare ? undefined : CARD} aria-labelledby="agent-usage">
      <h2 id="agent-usage" className={bare ? "sr-only" : "text-[15px] font-semibold tracking-tight"}>Usage this month</h2>
      <dl className={cn("grid grid-cols-1 gap-3", !bare && "mt-3")}>
        {rows.map((r) => (
          <div key={r.label}>
            <div className="flex justify-between gap-3 text-[13px]">
              <dt className="text-muted-foreground">{r.label}</dt>
              <dd className="font-medium tabular-nums">{usageLine(r.used, r.limit)}</dd>
            </div>
            {r.limit > 0 && (
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label={r.label} aria-valuemin={0} aria-valuemax={r.limit} aria-valuenow={r.used}>
                <div className={cn("h-full rounded-full", usagePct(r.used, r.limit) >= 100 ? "bg-warning" : "bg-lime")} style={{ width: `${usagePct(r.used, r.limit)}%` }} />
              </div>
            )}
            {r.note && <dd className="mt-1 text-[12px] text-muted-foreground">{r.note}</dd>}
          </div>
        ))}
        <div className="flex justify-between gap-3 text-[13px]">
          <dt className="text-muted-foreground">AI calls</dt>
          <dd className="font-medium tabular-nums">{usage.aiCalls}</dd>
        </div>
        <div className="flex justify-between gap-3 text-[13px]">
          <dt className="text-muted-foreground">Steps done</dt>
          <dd className="font-medium tabular-nums">{usage.stepsDone}</dd>
        </div>
      </dl>
    </section>
  );
}
