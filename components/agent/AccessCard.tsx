"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { Sheet } from "@/components/shared/Sheet";
import { PLATFORMS, type Platform } from "@/lib/domain";
import type { AccessNeed, AccountCapsView, TaskView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { CARD, SectionTitle, SMALL_BTN } from "./bits";
import { platformName } from "./agent-core";
import { accessFixed, accessRows, canAllow, futureLabel, GRANT_LOCKED_TEXT, untouchedLine, type AccessRow } from "./task-card-core";

export type AccessAnswer = { mode: "once" | "future"; accountIds: string[] } | { mode: "recheck" };
const isPlatform = (p: string): p is Platform => (PLATFORMS as readonly string[]).includes(p);
const CHOICE = "flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2 text-sm hairline focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring has-[:checked]:bg-secondary/60";
const TICK = "h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))] focus-visible:outline-none";

function Who({ r }: { r: AccessRow }) {
  return (
    <>
      {isPlatform(r.platform) && <PlatformGlyph platform={r.platform} className="h-5 w-5 shrink-0" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{r.name}</span>
        <span className="block text-[12px] text-muted-foreground">
          {platformName(r.platform)} · {r.state}
        </span>
      </span>
    </>
  );
}

function Fixes({ rows }: { rows: AccessRow[] }) {
  if (!rows.length) return null;
  return (
    <ul className="mt-3 grid grid-cols-1 gap-2" aria-label="Accounts that need reconnecting">
      {rows.map((r) => (
        <li key={r.id} className="flex min-h-11 min-w-0 items-center gap-3 rounded-2xl px-3 py-2 text-sm hairline">
          <Who r={r} />
          {r.fix && <a href={r.fix.href} className={cn(SMALL_BTN, "shrink-0")} aria-label={`${r.fix.label} ${r.name}`}>{r.fix.label}</a>}
        </li>
      ))}
    </ul>
  );
}

/** R1628: only the accounts this request needs, for the one kind of work it asked for. */
export function AccessSheet({ need, open, busy, canDecide, onOpenChange, onAnswer }: { need: AccessNeed; open: boolean; busy: boolean; canDecide: boolean; onOpenChange: (o: boolean) => void; onAnswer: (a: AccessAnswer) => void }) {
  const rows = accessRows(need);
  const allow = rows.filter((r) => r.allow);
  const [off, setOff] = useState<string[]>([]);
  const [mode, setMode] = useState<"once" | "future">("once");
  const group = useId();
  const picked = allow.filter((r) => !off.includes(r.id)).map((r) => r.id);
  const untouched = untouchedLine(need.unchanged);
  return (
    <Sheet open={open} onOpenChange={(o) => !busy && onOpenChange(o)} side="center" title="Allow account access" description="Pip needs permission to complete your request.">
      <div className="pt-2 text-sm" data-agent-access>
        <p className="[overflow-wrap:anywhere]"><span className="font-medium">Requested action:</span> {need.what}</p>
        {untouched && <p className="mt-1 text-muted-foreground">{untouched}</p>}
        {allow.length > 0 && (
          <fieldset className="mt-4" disabled={!canDecide || busy}>
            <legend className="text-[13px] font-semibold">Accounts</legend>
            <div className="mt-2 grid grid-cols-1 gap-2">
              {allow.map((r) => (
                <label key={r.id} className={CHOICE}>
                  <input type="checkbox" className={TICK} checked={!off.includes(r.id)} onChange={() => setOff((xs) => (xs.includes(r.id) ? xs.filter((x) => x !== r.id) : [...xs, r.id]))} />
                  <Who r={r} />
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <Fixes rows={rows.filter((r) => !r.allow)} />
        {canDecide && canAllow(need) && (
          <fieldset className="mt-4" disabled={busy}>
            <legend className="text-[13px] font-semibold">How long</legend>
            <div className="mt-2 grid grid-cols-1 gap-2">
              {(["once", "future"] as const).map((m) => (
                <label key={m} className={CHOICE}>
                  <input type="radio" name={group} className={TICK} checked={mode === m} onChange={() => setMode(m)} />
                  <span className="min-w-0 font-medium">{m === "once" ? "Allow for this task only" : futureLabel(need)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {!canDecide && canAllow(need) && <p className="mt-4 text-[13px] text-muted-foreground">{GRANT_LOCKED_TEXT}</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          {canDecide && canAllow(need) && (
            <Button variant="primary" disabled={busy || (allow.length > 0 && !picked.length)} onClick={() => onAnswer({ mode, accountIds: picked })}>
              {busy ? "Granting…" : "Grant access and continue"}
            </Button>
          )}
          <Button variant="subtle" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * R1628: a request that waits for access. It is the same task all along: an answer here, or an account that works
 * again (reconnected in another tab, or on the way back from the platform), carries that request on by itself.
 */
export function AccessCard({ task, need, accounts, canDecide, busy, status, asked, onAnswer, onCancel }: { task: TaskView; need: AccessNeed; accounts: AccountCapsView[]; canDecide: boolean; busy: string | null; status: React.ReactNode; asked: React.ReactNode; onAnswer: (a: AccessAnswer) => Promise<boolean>; onCancel: () => void }) {
  const [open, setOpen] = useState(false);
  const tried = useRef<string | null>(null);
  const titleId = `agent-task-${task.id}`;
  const fixed = accessFixed(need, accounts);
  const rows = accessRows(need);
  const allow = rows.filter((r) => r.allow);
  const waits = rows.filter((r) => !r.allow);

  useEffect(() => {
    if (!fixed || tried.current === task.id) return;
    tried.current = task.id;
    void onAnswer({ mode: "recheck" });
    // Once per card: `onAnswer` is a new function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixed, task.id]);

  return (
    <section className={CARD} aria-labelledby={titleId} data-agent-access-card>
      <SectionTitle id={titleId} aside={status}>{allow.length || need.flag ? "Account access" : "Account connection"}</SectionTitle>
      {asked}
      <p className="mt-2 text-sm font-medium [overflow-wrap:anywhere]">{need.what}</p>
      {allow.length > 0 && (
        <ul className="mt-3 grid grid-cols-1 gap-2" aria-label="Accounts that need permission">
          {allow.map((r) => (
            <li key={r.id} className="flex min-h-11 min-w-0 items-center gap-3 rounded-2xl px-3 py-2 text-sm hairline"><Who r={r} /></li>
          ))}
        </ul>
      )}
      <Fixes rows={waits} />
      {!canDecide && canAllow(need) && <p className="mt-3 text-[13px] text-muted-foreground">{GRANT_LOCKED_TEXT}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {canDecide && canAllow(need) && (
          <Button variant="primary" size="sm" disabled={busy !== null} aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <ShieldCheck className="h-4 w-4" aria-hidden /> Allow access
          </Button>
        )}
        {(waits.length > 0 || !canDecide) && (
          <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void onAnswer({ mode: "recheck" })}>
            {busy === "recheck" ? "Checking…" : "Check again"}
          </button>
        )}
        <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={onCancel}>
          {busy === "cancel" ? "Cancelling…" : "Cancel"}
        </button>
      </div>
      <AccessSheet need={need} open={open} busy={busy === "grant"} canDecide={canDecide} onOpenChange={setOpen} onAnswer={async (a) => { if (await onAnswer(a)) setOpen(false); }} />
    </section>
  );
}
