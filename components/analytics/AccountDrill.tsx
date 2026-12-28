"use client";
import { fmtHandle } from "@/lib/handle";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, FileDown, FileSpreadsheet, Loader2 } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { FIT_ICON, FIT_ROW, useFitRow } from "@/lib/client/fit-row";
import { AnimatedNumber } from "@/components/shared/AnimatedNumber";
import type { AnalyticsSummary } from "@/lib/analytics";

type Acct = AnalyticsSummary["byAccount"][number];

/**
 * Download the numbers on screen as a client-ready PDF or CSV (same range and account). One quiet "Download"
 * button that opens the two formats, so the header doesn't offer two equal buttons before you've read anything.
 */
type Job = { format: "pdf" | "csv"; pct: number | null } | { format: "pdf" | "csv"; error: string } | { format: "pdf" | "csv"; done: true };

export function ReportButtons({ days, account, from = null, to = null, csv = true, pdf = true }: { days: number; account: string | null; from?: string | null; to?: string | null; csv?: boolean; pdf?: boolean }) {
  // 1140: a custom range travels into the export, so the file covers exactly the window on screen.
  const q = `days=${days}${from && to ? `&from=${from}&to=${to}` : ""}${account ? `&account=${encodeURIComponent(account)}` : ""}`;
  const [open, setOpen] = useState(false);
  // 1154: the file is fetched here, so the button can say what is happening (preparing, how far along, saved)
  // and an error from the server is shown in words instead of a broken download.
  const [job, setJob] = useState<Job | null>(null);
  const pct = job && "pct" in job ? job.pct : undefined;
  const busy = pct !== undefined;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  useEffect(() => {
    if (!job || !("done" in job)) return;
    const t = setTimeout(() => setJob(null), 4000);
    return () => clearTimeout(t);
  }, [job]);

  const trigger = useRef<HTMLButtonElement>(null);
  async function get(format: "pdf" | "csv") {
    setOpen(false);
    // The menu item unmounts; keep focus on the trigger so a keyboard user does not land on the page body.
    trigger.current?.focus();
    setJob({ format, pct: null });
    try {
      const res = await fetch(`/api/reports?format=${format}&${q}`, { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || (res.status === 429 ? "Too many downloads in a row. Wait a minute and try again." : "The report could not be made. Try again."));
      }
      const total = Number(res.headers.get("content-length")) || 0;
      const parts: BlobPart[] = [];
      if (res.body && total) {
        const reader = res.body.getReader();
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          got += value.length;
          setJob({ format, pct: Math.min(99, Math.round((got / total) * 100)) });
        }
      } else parts.push(await res.blob());
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `outlly-report.${format}`;
      const href = URL.createObjectURL(new Blob(parts, { type: res.headers.get("content-type") ?? undefined }));
      const a = document.createElement("a");
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
      setJob({ format, done: true });
    } catch (e) {
      // fetch rejects with a TypeError when the network fails, worded differently by every browser ("Failed to fetch",
      // "Load failed", "NetworkError ..."); only messages thrown above are shown as they are.
      setJob({ format, error: e instanceof TypeError || !(e instanceof Error) ? "You look offline. Check your connection and try again." : e.message });
    }
  }

  const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  const item = cn("flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors duration-150 [@media(hover:hover)]:hover:bg-secondary", ring);
  const label = job?.format === "pdf" ? "PDF" : "CSV";
  const status = !job ? "" : "error" in job ? job.error : "done" in job ? `${label} saved to your downloads.` : job.pct === null ? `Preparing your ${label}...` : `Downloading your ${label}, ${job.pct}%`;
  return (
    <div ref={box} className="relative shrink-0">
      <button ref={trigger} type="button" aria-expanded={open} aria-controls="report-menu" aria-disabled={busy || undefined} onClick={() => !busy && setOpen((o) => !o)} className={cn("inline-flex h-11 items-center gap-2 rounded-full px-4 pwa:w-11 pwa:justify-center pwa:px-0 text-sm font-medium transition-[background-color,transform] duration-150 hairline active:scale-[0.96] aria-disabled:cursor-progress [@media(hover:hover)]:hover:bg-secondary/70", ring)}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <FileDown className="h-4 w-4" aria-hidden="true" />}
        {/* R1530: the Home Screen app shows the icon only; the word stays for screen readers. */}
        <span className="tabular-nums pwa:sr-only">{busy ? (pct === null ? "Preparing" : `${pct}%`) : "Download"}</span>
        {!busy && <ChevronDown className={cn("h-4 w-4 text-muted-foreground pwa:hidden transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />}
      </button>
      {open && (
        <div id="report-menu" className="absolute right-0 top-full z-30 mt-2 w-60 max-w-[calc(100vw-2rem)] rounded-2xl bg-background p-1.5 shadow-xl hairline sm:left-0 sm:right-auto">
          {/* 1096: a format the plan doesn't include links to Billing instead of downloading an error. */}
          {pdf ? (
            <button type="button" onClick={() => get("pdf")} className={item}>
              <FileDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span><span className="block">PDF report</span><span className="block text-xs font-normal text-muted-foreground">Ready to send a client</span></span>
            </button>
          ) : (
            <a href="/billing" onClick={() => setOpen(false)} className={item}>
              <FileDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span><span className="block">PDF report</span><span className="block text-xs font-normal text-muted-foreground">On Agency. Upgrade to send clients PDFs</span></span>
            </a>
          )}
          {csv ? (
            <button type="button" onClick={() => get("csv")} className={item}>
              <FileSpreadsheet className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span><span className="block">CSV spreadsheet</span><span className="block text-xs font-normal text-muted-foreground">Every number, for Excel or Sheets</span></span>
            </button>
          ) : (
            <a href="/billing" onClick={() => setOpen(false)} className={item}>
              <FileSpreadsheet className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span><span className="block">CSV spreadsheet</span><span className="block text-xs font-normal text-muted-foreground">On Creator and up. Upgrade to export</span></span>
            </a>
          )}
        </div>
      )}
      {/* Said aloud as it changes; an error stays until you try again or close it. */}
      <p role={job && "error" in job ? "alert" : "status"} aria-live="polite" className={cn("absolute right-0 top-full z-20 mt-2 w-max max-w-[min(18rem,calc(100vw-2rem))] text-xs sm:left-0 sm:right-auto", !status && "sr-only", "rounded-xl bg-background p-2 shadow-lg hairline", job && "error" in job ? "text-destructive" : "text-muted-foreground", open && "invisible")}>
        {status}
        {job && "error" in job && (
          <span className="mt-1 flex gap-3">
            <button type="button" onClick={() => get(job.format)} className={cn("min-h-11 font-semibold text-foreground underline underline-offset-2", ring)}>Try again</button>
            <button type="button" onClick={() => setJob(null)} className={cn("min-h-11 text-muted-foreground underline underline-offset-2", ring)}>Dismiss</button>
          </span>
        )}
      </p>
    </div>
  );
}

/**
 * Combined view first, then each account's share of it. Picking an account reloads the page's numbers for
 * just that profile; "All accounts" goes back. Only shown when there is more than one account to compare.
 */
export function AccountDrill({ accounts, active, onPick, busy }: { accounts: Acct[]; active: string | null; onPick: (id: string | null) => void; busy: boolean }) {
  const row = useFitRow<HTMLUListElement>(active, accounts.map((a) => a.accountId).join());
  if (accounts.length < 2) return null;
  const max = Math.max(...accounts.map((a) => a.views), 1);
  return (
    // R1530: in the Home Screen app the accounts are one row of small chips (photo + handle), with no card around them.
    <section aria-labelledby="by-account" className="glass mt-3 rounded-[24px] p-4 sm:p-5 pwa:!border-0 pwa:!bg-transparent pwa:!p-0 pwa:!shadow-none pwa:![backdrop-filter:none]">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3 pwa:sr-only">
        <h2 id="by-account" className="text-lg font-semibold">By account</h2>
        <p className="text-sm text-muted-foreground">Pick one to see only its numbers.</p>
      </div>
      {/* R1611: on a phone the accounts are one line of photos (each with its platform badge); the numbers sit in the
          cards from 640px. FitRow keeps it one line and swipes when even the photos are wider than the screen. */}
      <ul ref={row} aria-label="Accounts" className={cn(FIT_ROW, "sm:hidden")}>
        <li className="shrink-0">
          <button type="button" aria-pressed={active === null} aria-label={`All accounts combined, ${accounts.length}`} disabled={busy} onClick={() => onPick(null)} className={cn("flex min-h-11 items-center gap-1.5 rounded-full py-1 pl-1 pr-3.5 text-sm font-medium hairline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", active === null ? "bg-[hsl(var(--pick)/0.18)] ring-2 ring-[hsl(var(--pick))]" : "hover:bg-secondary/70")}>
            <span className="grid h-9 w-9 place-items-center rounded-full bg-secondary text-xs font-semibold" aria-hidden="true">{accounts.length}</span>
            <span aria-hidden="true">All</span>
          </button>
        </li>
        {accounts.map((a) => (
          <li key={a.accountId} className="shrink-0">
            <button type="button" aria-pressed={active === a.accountId} aria-label={`${fmtHandle(a.username)} on ${PLATFORM_META[a.platform as Platform]?.name ?? a.platform}`} title={fmtHandle(a.username)} disabled={busy} onClick={() => onPick(a.accountId)} className={cn("grid min-h-11 min-w-11 place-items-center rounded-full p-1 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", FIT_ICON, active === a.accountId ? "bg-[hsl(var(--pick)/0.18)] ring-2 ring-[hsl(var(--pick))]" : "hairline hover:bg-secondary/70")}>
              <span className="relative" aria-hidden="true">
                {a.avatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.avatar} alt="" width={36} height={36} loading="lazy" decoding="async" className="h-9 w-9 rounded-full object-cover" referrerPolicy="no-referrer" />
                ) : (
                  <span className="grid h-9 w-9 place-items-center rounded-full bg-secondary text-sm font-semibold">{a.username.replace(/^@/, "").slice(0, 1).toUpperCase()}</span>
                )}
                <PlatformOrb platform={a.platform as Platform} size={16} ring className="absolute -bottom-0.5 -right-1" />
              </span>
            </button>
          </li>
        ))}
      </ul>
      <ul aria-label="Accounts" className="grid gap-2 max-sm:hidden sm:grid-cols-2 lg:grid-cols-4">
        <li className="w-[min(78%,280px)] shrink-0 snap-start sm:w-auto pwa:w-auto">
          <button type="button" aria-pressed={active === null} disabled={busy} onClick={() => onPick(null)} className={cn("flex min-h-[64px] w-full items-center gap-3 rounded-[18px] px-4 py-3 text-left pwa:min-h-11 pwa:gap-2 pwa:rounded-full pwa:py-1 pwa:pl-1 pwa:pr-3.5 hairline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", active === null ? "bg-[hsl(var(--pick)/0.18)] ring-2 ring-[hsl(var(--pick))]" : "hover:bg-secondary/70")}>
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-secondary text-sm font-semibold pwa:h-9 pwa:w-9 pwa:text-xs" aria-hidden="true">{accounts.length}</span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium pwa:text-sm">All accounts</span>
              <span className="block text-sm text-muted-foreground pwa:hidden">Combined</span>
            </span>
          </button>
        </li>
        {accounts.map((a) => (
          <li key={a.accountId} className="w-[min(78%,280px)] shrink-0 snap-start sm:w-auto pwa:w-auto">
            <button type="button" aria-pressed={active === a.accountId} disabled={busy} onClick={() => onPick(a.accountId)} className={cn("flex min-h-[64px] w-full items-center gap-3 rounded-[18px] px-4 py-3 text-left pwa:min-h-11 pwa:gap-2 pwa:rounded-full pwa:py-1 pwa:pl-1 pwa:pr-3.5 hairline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", active === a.accountId ? "bg-[hsl(var(--pick)/0.18)] ring-2 ring-[hsl(var(--pick))]" : "hover:bg-secondary/70")}>
              <span className="relative shrink-0">
                {a.avatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.avatar} alt="" width={40} height={40} loading="lazy" decoding="async" className="h-10 w-10 rounded-full object-cover pwa:h-9 pwa:w-9" referrerPolicy="no-referrer" />
                ) : (
                  <span className="grid h-10 w-10 place-items-center rounded-full bg-secondary text-sm font-semibold pwa:h-9 pwa:w-9" aria-hidden="true">{a.username.replace(/^@/, "").slice(0, 1).toUpperCase()}</span>
                )}
                <span className="absolute -bottom-1 -right-1"><PlatformOrb platform={a.platform as Platform} size={18} /></span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium pwa:max-w-[9rem] pwa:text-sm">{fmtHandle(a.username)}<span className="sr-only"> on {PLATFORM_META[a.platform as Platform]?.name ?? a.platform}</span></span>
                <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-secondary pwa:hidden" aria-hidden="true">
                  <span className="block h-full rounded-full lime-bg" style={{ width: `${(a.views / max) * 100}%` }} />
                </span>
              </span>
              <span className="shrink-0 text-right pwa:hidden">
                <AnimatedNumber value={a.views} id={`drill:${a.accountId}:views`} srSuffix=" views" className="block font-semibold" />
                <AnimatedNumber value={a.engagement} format="pct" id={`drill:${a.accountId}:eng`} srSuffix=" engaged" className="block text-sm text-muted-foreground" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
