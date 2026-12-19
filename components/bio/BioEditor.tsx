"use client";
import { useId, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { CARD, SMALL_BTN } from "@/components/agent/bits";
import { api, ApiError } from "@/lib/client/api";
import { BIO_LABEL_MAX, BIO_THEMES, MAX_BIO_LINKS } from "@/lib/bio/core";
import type { BioEditorView } from "@/lib/bio";
import { cn } from "@/lib/utils";
import { BioView } from "./BioView";

const whole = new Intl.NumberFormat("en-US");
const fmt = (n: number) => whole.format(n);
const words = (e: unknown) => (e instanceof ApiError ? e.message : "That didn't go through. Check your connection and try again.");
type Link_ = BioEditorView["links"][number];

/**
 * R1457: the link-in-bio editor. Every change is saved at once and the server answers with the whole new state,
 * so the preview always shows what visitors will see. Name, picture, cover and bio are the profile's (Settings).
 */
export function BioEditor({ initial }: { initial: BioEditorView }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Link_ | null>(null);
  const toast = useToast();

  async function run(key: string, url: string, init: RequestInit & { json?: unknown }, done?: string) {
    setBusy(key);
    try {
      setV(await api<BioEditorView>(url, init));
      if (done) toast(done, "ok");
      return true;
    } catch (e) {
      toast(words(e), "error");
      return false;
    } finally {
      setBusy(null);
    }
  }

  const move = (i: number, by: number) => {
    const ids = v.links.map((l) => l.id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void run(`move:${ids[j]}`, "/api/settings/bio/links/order", { method: "POST", json: { ids } });
  };

  return (
    <div className="page-frame pb-20">
      <header className="mt-8 lg:mt-12">
        <h1 className="display st-title">Link in bio</h1>
        <p className="mt-2 max-w-[60ch] text-[14px] text-muted-foreground pwa:hidden">One page for every link you share. Put its address in your Instagram, TikTok or YouTube bio.</p>
      </header>

      {v.blocked && (
        <p role="alert" className="mt-6 rounded-2xl bg-destructive/10 px-4 py-3 text-[14px] text-[hsl(0_72%_38%)] dark:text-destructive">
          Outlly turned this page off{v.blockedNote ? `: ${v.blockedNote}` : "."} Visitors see a page-not-found message. Contact support to talk about it.
        </p>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22.5rem] lg:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          {v.handle ? <Address v={v} busy={busy} onPublish={(on) => void run("publish", "/api/settings/bio", { method: "PATCH", json: { published: on } }, on ? "Your page is live." : "Your page is off. Its address shows a page-not-found message.")} /> : <HandleCard onSaved={() => void run("reload", "/api/settings/bio", { method: "GET" })} />}
          <Stats v={v} />
          <section className={CARD} aria-labelledby="bio-links">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="bio-links" className="text-[15px] font-semibold">Buttons</h2>
              <p className="text-[12.5px] text-muted-foreground">{v.links.length} of {MAX_BIO_LINKS}</p>
            </div>
            {v.links.length > 0 && (
              <ol className="mt-3 flex flex-col gap-2">
                {v.links.map((l, i) => (
                  <LinkRow key={l.id} l={l} first={i === 0} last={i === v.links.length - 1} busy={busy} onMove={(by) => move(i, by)} onRemove={() => setRemoving(l)} onSave={(body, done) => run(`edit:${l.id}`, `/api/settings/bio/links/${l.id}`, { method: "PATCH", json: body }, done)} />
                ))}
              </ol>
            )}
            {v.links.length < MAX_BIO_LINKS ? <AddLink busy={busy === "add"} onAdd={(label, url) => run("add", "/api/settings/bio/links", { method: "POST", json: { label, url } }, "Button added.")} /> : <p className="mt-3 text-[13px] text-muted-foreground">That's the most a page holds. Remove a button to add another.</p>}
          </section>
          <Appearance v={v} busy={busy} onTheme={(theme) => void run("theme", "/api/settings/bio", { method: "PATCH", json: { theme } })} onSocial={(on) => void run("social", "/api/settings/bio", { method: "PATCH", json: { showSocial: on } })} />
        </div>
        <aside className="min-w-0 lg:sticky lg:top-[calc(1.5rem+var(--dtop-h,0px))]" aria-labelledby="bio-preview">
          <h2 id="bio-preview" className="mb-2 text-[13px] font-medium text-muted-foreground">Preview</h2>
          <div className="overflow-hidden rounded-[28px] hairline">
            {v.preview && <BioView data={v.preview} preview className="max-h-[42rem] overflow-y-auto" />}
          </div>
        </aside>
      </div>

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this button?"
        body={removing ? `"${removing.label}" leaves your page and its tap count goes with it.` : ""}
        confirmLabel="Remove"
        busy={!!removing && busy === `del:${removing.id}`}
        onConfirm={async () => {
          if (!removing) return;
          const ok = await run(`del:${removing.id}`, `/api/settings/bio/links/${removing.id}`, { method: "DELETE" }, "Button removed.");
          if (ok) setRemoving(null);
        }}
      />
    </div>
  );
}

function Switch({ on, label, busy, onChange, describedBy }: { on: boolean; label: string; busy?: boolean; onChange: (on: boolean) => void; describedBy?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={busy}
      onClick={() => onChange(!on)}
      className={cn("relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors before:absolute before:-inset-x-1 before:-inset-y-2 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 motion-reduce:transition-none", on ? "bg-lime" : "bg-muted")}
    >
      <span className={cn("inline-block h-5 w-5 rounded-full bg-background shadow transition-transform motion-reduce:transition-none", on ? "translate-x-6" : "translate-x-1")} aria-hidden />
    </button>
  );
}

function Address({ v, busy, onPublish }: { v: BioEditorView; busy: string | null; onPublish: (on: boolean) => void }) {
  const hint = useId();
  return (
    <section className={CARD} aria-labelledby="bio-address">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="bio-address" className="text-[15px] font-semibold">{v.published ? "Your page is live" : "Your page is off"}</h2>
          <p id={hint} className="mt-1 text-[13px] text-muted-foreground">{v.published ? "Anyone with the address can open it." : "Turn it on when your buttons are ready."}</p>
        </div>
        <Switch on={v.published} label="Page is live" busy={busy === "publish" || v.blocked} describedBy={hint} onChange={onPublish} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code className="min-w-0 max-w-full truncate rounded-xl bg-secondary/60 px-3 py-2 text-[13px]">{v.url}</code>
        <CopyButton text={v.url ?? ""} label="Copy address" what="Address" className={SMALL_BTN} />
        {v.published && v.url && (
          <a href={v.url} target="_blank" rel="noopener" className={SMALL_BTN}>
            <ExternalLink className="h-4 w-4" aria-hidden /> Open
          </a>
        )}
      </div>
      <p className="mt-2 text-[12.5px] text-muted-foreground">
        The address uses your handle. <Link href="/settings?tab=profile" className="underline underline-offset-4">Change it in your profile</Link>.
      </p>
    </section>
  );
}

function HandleCard({ onSaved }: { onSaved: () => void }) {
  const id = useId();
  const [h, setH] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await api("/api/settings/profile", { method: "PATCH", json: { handle: h } });
      onSaved();
    } catch (x) {
      setErr(words(x));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className={CARD} aria-labelledby={`${id}-t`}>
      <h2 id={`${id}-t`} className="text-[15px] font-semibold">Pick your handle</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">It becomes your page's address: outlly.com/@yourhandle.</p>
      <form onSubmit={save} className="mt-3 flex flex-wrap items-start gap-2">
        <label htmlFor={`${id}-h`} className="sr-only">Handle</label>
        <Input id={`${id}-h`} value={h} onChange={(e) => setH(e.target.value)} placeholder="yourhandle" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={31} aria-invalid={!!err} aria-describedby={err ? `${id}-e` : undefined} className="min-w-0 flex-1 sm:max-w-[18rem]" />
        <Button type="submit" variant="lime" disabled={saving || h.trim().length < 3}>Save handle</Button>
      </form>
      {err && <p id={`${id}-e`} role="alert" className="mt-2 text-[13px] text-[hsl(0_72%_38%)] dark:text-destructive">{err}</p>}
    </section>
  );
}

function Stats({ v }: { v: BioEditorView }) {
  const max = Math.max(1, ...v.chart.views.map((d) => d.n));
  return (
    <section className={CARD} aria-labelledby="bio-stats">
      <h2 id="bio-stats" className="text-[15px] font-semibold">Last 30 days</h2>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <div className="rounded-2xl bg-secondary/40 px-3 py-2"><dt className="text-[12px] text-muted-foreground">Views</dt><dd className="text-[15px] font-semibold tabular-nums">{fmt(v.chart.viewTotal)}</dd></div>
        <div className="rounded-2xl bg-secondary/40 px-3 py-2"><dt className="text-[12px] text-muted-foreground">Button taps</dt><dd className="text-[15px] font-semibold tabular-nums">{fmt(v.chart.tapTotal)}</dd></div>
        <div className="rounded-2xl bg-secondary/40 px-3 py-2"><dt className="text-[12px] text-muted-foreground">Views, all time</dt><dd className="text-[15px] font-semibold tabular-nums">{fmt(v.views)}</dd></div>
      </dl>
      {v.chart.viewTotal > 0 && (
        <div className="mt-3 flex h-14 items-end gap-[3px]" role="img" aria-label={`Views per day over the last 30 days, ${v.chart.viewTotal} in all, at most ${max} in one day.`}>
          {v.chart.views.map((d) => (
            <span key={d.day} className="flex-1 rounded-t-[3px] bg-lime/80" style={{ height: `${Math.max(4, (d.n / max) * 100)}%`, opacity: d.n ? 1 : 0.25 }} />
          ))}
        </div>
      )}
    </section>
  );
}

function LinkFields({ label, url, setLabel, setUrl, idBase }: { label: string; url: string; setLabel: (s: string) => void; setUrl: (s: string) => void; idBase: string }) {
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
      <div>
        <label htmlFor={`${idBase}-l`} className="mb-1 block text-[12.5px] text-muted-foreground">Button text</label>
        <Input id={`${idBase}-l`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={BIO_LABEL_MAX} placeholder="Shop my presets" />
      </div>
      <div>
        <label htmlFor={`${idBase}-u`} className="mb-1 block text-[12.5px] text-muted-foreground">Web address</label>
        <Input id={`${idBase}-u`} value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://" />
      </div>
    </div>
  );
}

function AddLink({ busy, onAdd }: { busy: boolean; onAdd: (label: string, url: string) => Promise<boolean> }) {
  const id = useId();
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  return (
    <form
      className="mt-4 flex flex-col gap-3 border-t border-border/60 pt-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onAdd(label, url)) (setLabel(""), setUrl(""));
      }}
    >
      <LinkFields idBase={id} label={label} url={url} setLabel={setLabel} setUrl={setUrl} />
      <div>
        <Button type="submit" variant="lime" disabled={busy || !label.trim() || !url.trim()}>
          <Plus className="h-4 w-4" aria-hidden /> Add button
        </Button>
      </div>
    </form>
  );
}

function LinkRow({ l, first, last, busy, onMove, onRemove, onSave }: { l: Link_; first: boolean; last: boolean; busy: string | null; onMove: (by: number) => void; onRemove: () => void; onSave: (body: Record<string, unknown>, done?: string) => Promise<boolean> }) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(l.label);
  const [url, setUrl] = useState(l.url);
  const working = busy === `edit:${l.id}` || busy === `move:${l.id}`;
  if (editing)
    return (
      <li className="rounded-2xl bg-secondary/40 p-3">
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await onSave({ label, url }, "Button saved.")) setEditing(false);
          }}
        >
          <LinkFields idBase={id} label={label} url={url} setLabel={setLabel} setUrl={setUrl} />
          <div className="flex gap-2">
            <Button type="submit" variant="lime" size="sm" disabled={working || !label.trim() || !url.trim()}>Save</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => (setEditing(false), setLabel(l.label), setUrl(l.url))}>Cancel</Button>
          </div>
        </form>
      </li>
    );
  return (
    <li className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-secondary/40 px-3 py-2.5", !l.enabled && "opacity-70")}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-medium">{l.label}{!l.enabled && <span className="ml-2 text-[12px] font-normal text-muted-foreground">Hidden</span>}</p>
        <p className="truncate text-[12.5px] text-muted-foreground">{l.url}</p>
      </div>
      <p className="text-[12.5px] tabular-nums text-muted-foreground">{fmt(l.clicks)} {l.clicks === 1 ? "tap" : "taps"}</p>
      <div className="flex items-center gap-1">
        <Switch on={l.enabled} label={`Show "${l.label}" on the page`} busy={working} onChange={(on) => void onSave({ enabled: on }, on ? "Button shown." : "Button hidden.")} />
        <Button type="button" variant="ghost" size="icon" aria-label={`Move "${l.label}" up`} disabled={first || !!busy} onClick={() => onMove(-1)}><ArrowUp className="h-4 w-4" aria-hidden /></Button>
        <Button type="button" variant="ghost" size="icon" aria-label={`Move "${l.label}" down`} disabled={last || !!busy} onClick={() => onMove(1)}><ArrowDown className="h-4 w-4" aria-hidden /></Button>
        <Button type="button" variant="ghost" size="icon" aria-label={`Edit "${l.label}"`} onClick={() => (setLabel(l.label), setUrl(l.url), setEditing(true))}><Pencil className="h-4 w-4" aria-hidden /></Button>
        <Button type="button" variant="ghost" size="icon" aria-label={`Remove "${l.label}"`} onClick={onRemove}><Trash2 className="h-4 w-4" aria-hidden /></Button>
      </div>
    </li>
  );
}

function Appearance({ v, busy, onTheme, onSocial }: { v: BioEditorView; busy: string | null; onTheme: (id: string) => void; onSocial: (on: boolean) => void }) {
  const hint = useId();
  return (
    <section className={CARD} aria-labelledby="bio-look">
      <h2 id="bio-look" className="text-[15px] font-semibold">Look</h2>
      <div role="group" aria-label="Theme" className="mt-3 flex flex-wrap gap-2">
        {BIO_THEMES.map((t) => {
          const on = v.theme === t.id;
          return (
            <button
              key={t.id}
              type="button"
              aria-pressed={on}
              disabled={busy === "theme"}
              onClick={() => !on && onTheme(t.id)}
              className={cn("flex min-h-11 items-center gap-2 rounded-full py-1.5 pl-1.5 pr-3.5 text-[13px] font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", on ? "bg-secondary ring-2 ring-ring" : "bg-secondary/40")}
            >
              <span className="grid h-8 w-8 place-items-center rounded-full border" style={{ background: t.bg, borderColor: t.edge }} aria-hidden>
                <span className="h-3 w-5 rounded-full" style={{ background: t.btn, boxShadow: `inset 0 0 0 1px ${t.edge}` }} />
              </span>
              {t.name}
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex items-start justify-between gap-4 border-t border-border/60 pt-4">
        <div className="min-w-0">
          <p className="text-[14px] font-medium">Profile icons</p>
          <p id={hint} className="mt-0.5 text-[13px] text-muted-foreground">Your connected accounts and profile links, as a row of icons.</p>
        </div>
        <Switch on={v.showSocial} label="Show profile icons" busy={busy === "social"} describedBy={hint} onChange={onSocial} />
      </div>
      <p className="mt-4 text-[12.5px] text-muted-foreground">
        Name, picture, cover and bio come from <Link href="/settings?tab=profile" className="underline underline-offset-4">your profile</Link>.
      </p>
    </section>
  );
}
