"use client";
import { useSyncExternalStore } from "react";
import { ChevronDown } from "lucide-react";
import { platformName } from "./agent-core";
import { diagnosticsRows, type DiagnosticsCard } from "./task-card-core";

/** R1595: how the agent read this request (objective, accounts and their states, filters, counts, correlation id). Closed until asked. */
const never = () => () => {};
const LOCAL: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
const localWhen = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString([], LOCAL);
};

export function DiagnosticsPanel({ d }: { d: DiagnosticsCard }) {
  // R1595: the viewer's zone once in the browser; the server render (no zone known) says UTC.
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  return (
    <details className="group mt-4 rounded-2xl bg-secondary/30 hairline" data-agent-diagnostics>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-2xl px-3 text-[13px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Diagnostics
        <ChevronDown className="h-4 w-4 shrink-0 motion-safe:transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <dl className="grid grid-cols-1 gap-1.5 px-3 pb-3 text-[12px]">
        {diagnosticsRows(d, platformName, inBrowser ? localWhen : undefined).map((r) => (
          <div key={r.key} className="grid min-w-0 grid-cols-[8rem_1fr] gap-2">
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd className="min-w-0 font-mono [overflow-wrap:anywhere]">{r.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
