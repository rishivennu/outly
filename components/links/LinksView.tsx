"use client";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { CARD, SMALL_BTN } from "@/components/agent/bits";
import { api, ApiError } from "@/lib/client/api";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { SHORT_LABEL_MAX, sourceLabel } from "@/lib/short-links/core";
import type { ShortLinkRow, ShortLinksView } from "@/lib/short-links";
import { cn } from "@/lib/utils";

const whole = new Intl.NumberFormat("en-US");
const fmt = (n: number) => whole.format(n);
const words = (e: unknown) => (e instanceof ApiError ? e.message : "That didn't go through. Check your connection and try again.");
const platformName = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : null);
// createdDay is already the creator's own day (YYYY-MM-DD), so it is shown as that calendar day, read at noon UTC.
const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dayLabel = (day: string) => dateFmt.format(new Date(`${day}T12:00:00Z`));

export interface BioSummary {
  published: boolean;
  views: number;
  taps: number;
}

/**
 * R1458: Analytics, Links. The studio's tracked short links (outlly.com/l/<code>) with their taps, a form to make
 * one by hand, and the link-in-bio page's numbers for the owner. Create's "Track links" makes most of them.
 */
export function LinksView({ initial, bio, canManage }: { initial: ShortLinksView; bio: BioSummary | null; canManage: boolean }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ShortLinkRow | null>(null);
  const toast = useToast();

  async function run(key: string, url: string, init: RequestInit & { json?: unknown }, done?: string) {
    setBusy(key);
    try {
      setV(await api<ShortLinksView>(url, init));
      if (done) toast(done, "ok");
      return true;
    } catch (e) {
      toast(words(e), "error");
      return false;
    } finally {
      setBusy(null);
    }
  }

  const max = Math.max(1, ...v.chart.map((d) => d.n));
  return (
    <div className="page-frame pb-20">
      <header className="mt-6">
        <h1 className="display st-title">Links</h1>
        <p className="mt-2 max-w-[62ch] text-[14px] text-muted-foreground pwa:hidden">Short links count the taps on them (known link previews and crawlers left out). In Create, Track links swaps the links in a caption for short ones, so each post gets its own count.</p>
      </header>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <section className={CARD} aria-labelledby="ln-taps">
          <h2 id="ln-taps" className="text-[13px] font-medium text-muted-foreground">Short link taps, last 30 days</h2>
          <p className="mt-1 text-[28px] font-semibold tabular-nums leading-tight">{fmt(v.total30)}</p>
          {v.total30 > 0 && (
            <div className="mt-3 flex h-12 items-end gap-[3px]" role="img" aria-label={`Taps per day over the last 30 days, ${v.total30} in all, at most ${max} in one day.`}>
              {v.chart.map((d) => (
                <span key={d.day} className="flex-1 rounded-t-[3px] bg-lime/80" style={{ height: `${Math.max(4, (d.n / max) * 100)}%`, opacity: d.n ? 1 : 0.25 }} />
              ))}
            </div>
          )}
        </section>
        {bio && (
          <section className={CARD} aria-labelledby="ln-bio">
            <h2 id="ln-bio" className="text-[13px] font-medium text-muted-foreground">Link in bio, last 30 days</h2>
            {bio.published ? (
              <p className="mt-1 text-[15px]">
                <span className="text-[28px] font-semibold tabular-nums leading-tight">{fmt(bio.views)}</span> views, <span className="font-semibold tabular-nums">{fmt(bio.taps)}</span> button taps
              </p>
            ) : (
              <p className="mt-1 text-[14px] text-muted-foreground">Your page is off.</p>
            )}
            <Link href="/link-in-bio" className={cn(SMALL_BTN, "mt-3")}>{bio.published ? "Open the editor" : "Set up your page"}</Link>
          </section>
        )}
      </div>

      <section className={cn(CARD, "mt-4")} aria-labelledby="ln-new">
        <h2 id="ln-new" className="text-[15px] font-semibold">New short link</h2>
        <NewLink busy={busy === "add"} onAdd={(url, label) => run("add", "/api/links", { method: "POST", json: { url, label } }, "Short link made. Copy it from the list.")} />
      </section>

      <section className={cn(CARD, "mt-4")} aria-labelledby="ln-list">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="ln-list" className="text-[15px] font-semibold">Your short links</h2>
          <p className="text-[12.5px] text-muted-foreground">{v.links.length} of {v.max}</p>
        </div>
        {v.links.length === 0 ? (
          <p className="mt-3 text-[14px] text-muted-foreground">No short links yet. Make one above, or use Track links under a caption in Create.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {v.links.map((l) => (
              <Row key={l.id} l={l} busy={busy} canManage={canManage} onRemove={() => setRemoving(l)} onSave={(body, done) => run(`edit:${l.id}`, `/api/links/${l.id}`, { method: "PATCH", json: body }, done)} />
            ))}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this short link?"
        body={removing ? `Posts that carry ${removing.short.replace(/^https?:\/\//, "")} will send people to the Outlly home page instead, and its tap count goes.` : ""}
        confirmLabel="Remove"
        busy={!!removing && busy === `del:${removing.id}`}
        onConfirm={async () => {
          if (!removing) return;
          if (await run(`del:${removing.id}`, `/api/links/${removing.id}`, { method: "DELETE" }, "Short link removed.")) setRemoving(null);
        }}
      />
    </div>
  );
}

function NewLink({ busy, onAdd }: { busy: boolean; onAdd: (url: string, label: string) => Promise<boolean> }) {
  const id = useId();
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  return (
    <form
      className="mt-3 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onAdd(url, label)) (setUrl(""), setLabel(""));
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
        <div>
          <label htmlFor={`${id}-u`} className="mb-1 block text-[12.5px] text-muted-foreground">Web address</label>
          <Input id={`${id}-u`} value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://" />
        </div>
        <div>
          <label htmlFor={`${id}-l`} className="mb-1 block text-[12.5px] text-muted-foreground">Name (optional)</label>
          <Input id={`${id}-l`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={SHORT_LABEL_MAX} placeholder="Diwali sale" />
        </div>
      </div>
      <div>
        <Button type="submit" variant="lime" disabled={busy || !url.trim()}>Make short link</Button>
      </div>
    </form>
  );
}

function Row({ l, busy, canManage, onRemove, onSave }: { l: ShortLinkRow; busy: string | null; canManage: boolean; onRemove: () => void; onSave: (body: Record<string, unknown>, done?: string) => Promise<boolean> }) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(l.named ? l.label : "");
  const pencil = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  // Closing the rename form puts focus back on the pencil, so a keyboard user stays in this row.
  useEffect(() => {
    if (wasEditing.current && !editing) pencil.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const working = busy === `edit:${l.id}`;
  const shown = l.short.replace(/^https?:\/\//, "");
  return (
    <li className={cn("rounded-2xl bg-secondary/40 px-3 py-2.5", (!l.enabled || l.blocked) && "opacity-80")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          {editing ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await onSave({ label }, "Name saved.")) setEditing(false);
              }}
            >
              <div className="min-w-0 flex-1">
                <label htmlFor={`${id}-n`} className="mb-1 block text-[12.5px] text-muted-foreground">Name</label>
                <Input id={`${id}-n`} autoFocus value={label} onChange={(e) => setLabel(e.target.value)} maxLength={SHORT_LABEL_MAX} placeholder={l.url} />
              </div>
              <Button type="submit" variant="lime" size="sm" disabled={working}>Save</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => (setEditing(false), setLabel(l.named ? l.label : ""))}>Cancel</Button>
            </form>
          ) : (
            <>
              <p className="truncate text-[14px] font-medium">{l.label}</p>
              <p className="truncate text-[12.5px] text-muted-foreground">
                <span className="text-foreground/80">{shown}</span> goes to {l.url}
              </p>
            </>
          )}
        </div>
        <div className="text-right">
          <p className="text-[14px] font-semibold tabular-nums">{fmt(l.clicks)} {l.clicks === 1 ? "tap" : "taps"}</p>
          <p className="text-[12px] tabular-nums text-muted-foreground">{fmt(l.last30)} in 30 days</p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[12px] text-muted-foreground">
          {sourceLabel(l.source, platformName)}, {dayLabel(l.createdDay)}
          {l.blocked ? <span className="ml-2 font-medium text-[hsl(0_72%_38%)] dark:text-destructive">Turned off by Outlly{l.blockedNote ? `: ${l.blockedNote}` : ""}</span> : !l.enabled ? <span className="ml-2 font-medium">Off</span> : null}
        </p>
        <CopyButton text={l.short} label="Copy" what="Short link" className={SMALL_BTN} />
        {canManage && !editing && (
          <>
            <Button type="button" variant="ghost" size="sm" aria-label={`${l.enabled ? "Turn off" : "Turn on"} ${shown}`} disabled={working || l.blocked} onClick={() => void onSave({ enabled: !l.enabled }, l.enabled ? "Short link off. Taps go to the Outlly home page." : "Short link on.")}>
              {l.enabled ? "Turn off" : "Turn on"}
            </Button>
            <Button ref={pencil} type="button" variant="ghost" size="icon" aria-label={`Rename ${shown}`} onClick={() => (setLabel(l.named ? l.label : ""), setEditing(true))}><Pencil className="h-4 w-4" aria-hidden /></Button>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${shown}`} onClick={onRemove}><Trash2 className="h-4 w-4" aria-hidden /></Button>
          </>
        )}
      </div>
    </li>
  );
}
