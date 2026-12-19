"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import type { SyncView } from "@/lib/vault/core";
import type { SyncStart } from "@/lib/vault/sync";
import { accountName, handleOf, skipWord, syncActive, syncLine, type PickAccount } from "@/lib/vault/view";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const POLL_MS = 2_500;

/**
 * R1495: importing past posts. One line per account in view: how far its import is, when it last finished, or why it
 * can't be read, in plain words. "Sync now" queues the readable ones; progress is polled while any is running and the
 * list is read again when one finishes.
 */
export function SyncBar({ accounts, all, onSync, onFinished, time }: { accounts: PickAccount[]; all: boolean; onSync: (views: SyncView[]) => void; onFinished: () => void; time: (iso: string) => string }) {
  const toast = useToast();
  const shown = accounts.filter((a) => a.state !== "removed");
  const readable = shown.filter((a) => a.importable && a.state === "connected");
  const running = shown.filter((a) => syncActive(a.sync));
  const never = readable.filter((a) => !a.sync || a.sync.status === "idle");
  const [open, setOpen] = useState(never.length > 0 || running.length > 0);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const live = useRef({ onSync, onFinished });
  live.current = { onSync, onFinished };
  const runningIds = running.map((a) => a.sync!.id).join(",");

  // Poll each running import until it settles; a finished one brings the list up to date.
  useEffect(() => {
    if (!runningIds) return;
    let stop = false;
    const t = setTimeout(async () => {
      const views = await Promise.all(runningIds.split(",").map((id) => api<{ sync: SyncView }>(`/api/content-library/jobs/${encodeURIComponent(id)}`).then((r) => r.sync).catch(() => null)));
      if (stop) return;
      const got = views.filter((v): v is SyncView => !!v);
      live.current.onSync(got);
      if (got.some((v) => !syncActive(v))) live.current.onFinished();
    }, POLL_MS);
    return () => {
      stop = true;
      clearTimeout(t);
    };
    // Each poll's answer changes the accounts, which schedules the next poll.
  }, [runningIds, accounts]);

  if (!shown.length) return null;

  const sync = async () => {
    setBusy(true);
    setNotes([]);
    try {
      const ids = all ? null : readable.map((a) => a.id);
      if (ids && !ids.length) {
        setNotes(shown.map((a) => syncLine(a, time)));
        return;
      }
      const r = await api<{ results: SyncStart[] }>("/api/content-library/sync", { method: "POST", json: ids ? { accountIds: ids } : {} });
      onSync(r.results.flatMap((x) => (x.sync ? [x.sync] : [])));
      const started = r.results.filter((x) => x.started).length;
      // Accounts that can't be read at all already say so on their own line.
      const skipped = r.results.filter((x) => !x.started && x.reason && !["NOT_SUPPORTED", "PRACTICE"].includes(x.reason));
      setNotes(
        skipped.map((x) => {
          const a = shown.find((y) => y.id === x.accountId);
          return a ? skipWord(x.reason!, a, x.sync?.cooldownUntil ?? null, time) : "One account didn't start.";
        }),
      );
      setOpen(true);
      if (started) toast(started === 1 ? "Importing past posts from 1 account." : `Importing past posts from ${started} accounts.`, "info");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The import didn't start. Try again in a moment.", "error");
    } finally {
      setBusy(false);
    }
  };

  const summary = running.length
    ? `Importing ${running.length === 1 ? `from ${handleOf(running[0])}` : `from ${running.length} accounts`}...`
    : never.length
      ? `${never.length === 1 ? "1 account has" : `${never.length} accounts have`} past posts to import.`
      : readable.length
        ? "Past posts are imported."
        : "These accounts' past posts can't be imported.";

  return (
    <section data-vault-sync aria-label="Import past posts" className="mt-6 rounded-[24px] bg-card/70 p-4 hairline">
      <div className="flex flex-wrap items-center gap-3">
        {running.length ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" /> : <RefreshCw className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
        {/* R1529: a 10rem floor, so on a phone the buttons wrap to the next line instead of squeezing the summary. */}
        <p role="status" aria-live="polite" className="min-w-0 flex-[1_1_10rem] text-[15px] font-medium">
          {summary}
        </p>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="vault-sync-rows" className={cn("inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-sm text-muted-foreground hover:text-foreground", FOCUS)}>
          {open ? "Hide" : "Details"}
          <ChevronDown className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
        </button>
        {readable.length > 0 && (
          <Button variant={never.length ? "lime" : "outline"} disabled={busy || running.length === readable.length} onClick={() => void sync()} className="min-h-11">
            {busy ? "Starting..." : never.length ? "Import past posts" : "Sync now"}
          </Button>
        )}
      </div>
      {open && (
        <ul id="vault-sync-rows" className="mt-3 grid gap-2 sm:grid-cols-2">
          {shown.map((a) => (
            <li key={a.id} data-sync-account={a.id} className="flex items-start gap-3 rounded-2xl bg-secondary/40 px-3 py-2.5">
              <PlatformOrb platform={a.platform} size={28} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{accountName(a)}</p>
                <p className={cn("text-[13px]", a.sync?.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{syncLine(a, time)}</p>
                {a.importable && a.state !== "connected" && (
                  <Link href="/accounts" className={cn("mt-1 inline-flex min-h-11 items-center text-[13px] font-medium underline underline-offset-4", FOCUS)}>
                    Open Accounts
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <ul role="status" className="mt-3 grid gap-1 text-[13px] text-muted-foreground">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
