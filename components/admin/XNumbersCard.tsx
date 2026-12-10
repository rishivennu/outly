"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import type { XNumbersConfig, XNumbersStatus, XPauseCode } from "@/lib/insights/x-numbers";
import { Card, CardTitle } from "./ui";
import { Switch } from "./Switch";
import { LocalTime } from "./LocalTime";
import { X_REFRESH_MIN_CEILING, xDayCap } from "@/lib/insights/x-numbers-core";

const fmt = (n: number) => new Intl.NumberFormat("en-US").format(n);

const PAUSE_REASON: Record<Exclude<XPauseCode, "SLOW">, string> = {
  OUT_OF_CREDITS: "X says the app is out of read credit (HTTP 402). Top up the X developer account.",
  RATE_LIMITED: "X asked Outlly to slow down (HTTP 429).",
  COUNTER: "Outlly couldn't update its own count of X reads, so it stopped reading rather than read uncounted.",
  LEDGER: "Outlly couldn't book X reads in the cost ledger, so it stopped reading rather than spend unrecorded.",
};

/** R1432: X post numbers status, shared by Social platforms and System Health. */
export function XNumbersLines({ status }: { status: XNumbersStatus }) {
  return (
    <ul className="space-y-1 text-[13px] leading-snug text-muted-foreground">
      <li>
        This month ({status.month}): {fmt(status.used)} of {fmt(status.ceiling)} post reads counted, {fmt(status.booked)} booked in costs.
      </li>
      <li>
        Today (UTC): {fmt(status.dayUsed)} of {fmt(status.dayCap)} reads.
      </li>
      {status.blocked === "NO_RATE" && <li className="font-medium text-foreground">Off: there is no x_read rate in Economics, so reads would go unpriced. Set one to start reading.</li>}
      {status.blocked === "COUNTER" && (
        <li className="font-medium text-foreground">
          Off: Outlly can't read its count of X reads this month, so it reads nothing until it can. Setting <code className="font-mono text-[12px]">{status.counterKey}</code> holds{" "}
          <code className="break-all font-mono text-[12px]">{status.counterRaw ?? "nothing readable"}</code>. A good value looks like{" "}
          <code className="font-mono text-[12px]">{'{"used":0,"day":"","dayUsed":0,"dayRefresh":0}'}</code>; set "used" to at least the reads booked in costs.
        </li>
      )}
      {status.ceiling === 0 && <li className="font-medium text-foreground">The ceiling is 0, so X numbers are off.</li>}
      {status.ceiling > 0 && status.ceiling < X_REFRESH_MIN_CEILING && <li>Refreshes are off at this ceiling (under {X_REFRESH_MIN_CEILING}).</li>}
      {status.budgetReached && <li className="font-medium text-foreground">Monthly ceiling reached: X post numbers stop until next month, or until you raise the ceiling.</li>}
      {!status.budgetReached && status.dayReached && <li className="font-medium text-foreground">Today's cap reached: reads start again after midnight UTC.</li>}
      {status.pausedUntil && status.pauseCode === "SLOW" && (
        <li className="font-medium text-foreground">
          X did not answer in time, so Outlly paused its X reads until <LocalTime at={new Date(status.pausedUntil)} until="later today" />.
        </li>
      )}
      {status.pausedUntil && status.pauseCode && status.pauseCode !== "SLOW" && (
        <li className="font-medium text-foreground">
          Paused until <LocalTime at={new Date(status.pausedUntil)} until="later today" />: {PAUSE_REASON[status.pauseCode]}
        </li>
      )}
    </ul>
  );
}

export function XNumbersCard({ initial, status: initialStatus }: { initial: XNumbersConfig; status: XNumbersStatus | null }) {
  const toast = useToast();
  const [saved, setSaved] = useState(initial);
  const [status, setStatus] = useState(initialStatus);
  const [on, setOn] = useState(initial.enabled);
  const [ceiling, setCeiling] = useState(String(initial.monthlyReads));
  const [busy, setBusy] = useState(false);
  const n = Number(ceiling);
  const valid = Number.isInteger(n) && n >= 0 && n <= 1_000_000;
  const dirty = on !== saved.enabled || (valid && n !== saved.monthlyReads);

  async function save() {
    setBusy(true);
    try {
      const r = await adminApi<{ config: XNumbersConfig; status: XNumbersStatus | null }>("/api/admin/x-numbers", { method: "PUT", json: { enabled: on, monthlyReads: n } });
      setSaved(r.config);
      setStatus(r.status);
      toast(r.config.enabled ? "X post numbers are on." : "X post numbers are off.");
    } catch (e: any) {
      toast(e.message ?? "Couldn't save.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-4">
      <CardTitle hint="Every X read is billed, so this stays off until the X developer account has credit.">X post numbers</CardTitle>
      <div className="grid min-w-0 grid-cols-1 gap-4 [&>*]:min-w-0">
        <label className="flex min-h-[3.25rem] cursor-pointer items-center justify-between gap-3 rounded-2xl bg-secondary/40 px-4 py-2.5">
          <span className="min-w-0">
            <span className="block text-[14px] font-medium">Read per-post numbers from X</span>
            <span id="x-numbers-hint" className="block text-[12px] leading-snug text-muted-foreground">
              {on
                ? "On: paid plans see each X post's numbers. Outlly reads a post about 1 hour, 1 day, 7 days and 30 days after it goes live. The post sheet can refresh a post once a day in its first 35 days, up to 10 refreshes a day per studio. Every read counts toward the ceiling below."
                : "Off: Outlly never reads X post numbers, and the post sheet says X numbers aren't available."}
            </span>
          </span>
          <Switch on={on} onChange={setOn} label="Read per-post numbers from X" describedBy="x-numbers-hint" />
        </label>
        <div>
          <Label htmlFor="x-numbers-ceiling">Monthly ceiling (billed post reads)</Label>
          <Input id="x-numbers-ceiling" inputMode="numeric" value={ceiling} onChange={(e) => setCeiling(e.target.value.replace(/[^\d]/g, ""))} aria-invalid={!valid} aria-describedby="x-numbers-ceiling-hint" className="tabular-nums" />
          <p id="x-numbers-ceiling-hint" className="mt-1 text-[12px] text-muted-foreground">
            {!valid
              ? "Enter a whole number up to 1,000,000."
              : n === 0
                ? "At 0, X numbers are off."
                : `At most $${(n * 0.005).toFixed(2)} a month at $0.005 per post read, refreshes included, and at most ${fmt(xDayCap(n))} reads a day.${n < X_REFRESH_MIN_CEILING ? " Refreshes are off at this ceiling." : ""} When it is reached, reads stop until the 1st (UTC).`}
          </p>
        </div>
        {status && <XNumbersLines status={status} />}
      </div>
      <div className="mt-5">
        <Button onClick={save} disabled={!dirty || !valid || busy} variant="lime">
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </Card>
  );
}
