"use client";
import { useState } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { adminApi } from "@/lib/client/admin-api";
import type { UpstashStatus } from "@/lib/upstash-status";
import { Card, CardTitle, Pill } from "./ui";
import { SwitchRow } from "./Switch";

const span = (m: number) => (m < 1 ? "under a minute" : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} days`);
const when = (m: number) => (m < 1 ? "just now" : `${span(m)} ago`);

/**
 * R1467: one switch for Upstash Redis. Off (the default) = each server keeps its own rate limits in memory.
 * On = limits are shared through Upstash; turning it on PINGs Upstash first and stays off if it doesn't answer.
 */
export function UpstashCard({ initial }: { initial: UpstashStatus }) {
  const [s, setS] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; message: string } | null>(null);

  async function toggle(on: boolean) {
    if (busy) return; // the switch stays enabled while saving, so keyboard focus stays on it
    setBusy(true);
    setRes(null);
    try {
      const r = await adminApi<{ status: UpstashStatus; ms?: number }>("/api/admin/upstash", { method: "PUT", json: { on } });
      setS(r.status);
      setRes({ ok: true, message: on ? `Upstash is on. It answered in ${r.ms ?? 0} ms.` : "Upstash is off. Rate limits are kept in memory again." });
    } catch (e) {
      setRes({ ok: false, message: e instanceof Error ? e.message : "Couldn't save." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle hint="Shared rate limits. While it's off, this server keeps its own limits in memory, which is enough for one server." action={<Pill tone={s.on ? "ok" : "muted"}>{s.on ? "On" : "Off"}</Pill>}>
        Upstash Redis
      </CardTitle>

      {!s.keys && (
        <p className="mb-2 rounded-2xl bg-warning/10 px-4 py-3 text-[13.5px]">
          The keys aren't set. Add <code className="font-mono text-[12.5px]">UPSTASH_REDIS_REST_URL</code> and <code className="font-mono text-[12.5px]">UPSTASH_REDIS_REST_TOKEN</code> to the server's environment, then redeploy.
        </p>
      )}

      <SwitchRow
        label="Use Upstash for rate limits"
        hint="Turn it on for a traffic spike, an attack, or more than one server. The free plan allows 500,000 commands a month; each API request uses 2 to 4. A change reaches every server within 30 seconds."
        on={s.on}
        onChange={toggle}
        disabled={!s.keys && !s.on}
      />

      {s.keys && (
        <p className="mt-2 text-[12.5px] text-muted-foreground">
          This server sent {s.commands.toLocaleString("en-US")} commands since it started ({span(s.upMinutes)})
          {s.failures > 0 && s.lastFailMinutes !== null ? `; ${s.failures.toLocaleString("en-US")} got no answer in time, the last ${when(s.lastFailMinutes)}` : ""}.
        </p>
      )}

      <div aria-live="polite">
        {res && (
          <p role={res.ok ? "status" : "alert"} className={`mt-4 flex items-start gap-2 rounded-2xl px-4 py-3 text-[13.5px] ${res.ok ? "bg-success/10" : "bg-destructive/10 text-destructive"}`}>
            {res.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
            <span>{res.message}</span>
          </p>
        )}
      </div>
    </Card>
  );
}
