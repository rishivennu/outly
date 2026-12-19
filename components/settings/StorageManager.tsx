"use client";
import { useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { BellOff, FileImage, FileVideo, HardDrive, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { QuotaCard, type QuotaView } from "@/components/billing/QuotaCard";
import { fmtBytes, fmtDay } from "@/lib/storage/quota-core";
import type { SnoozeDays } from "@/lib/storage/notice-core";
import { POSTED_KEEP_DAYS } from "@/lib/storage/posted-core";
import { cn } from "@/lib/utils";

type FileRow = { id: string; name: string; kind: "video" | "image"; bytes: number; uploadedAt: string; status: "active" | "trash"; deletedAt: string | null; purgeAt: string | null; usedBy: { id: string; title: string; status: string; href: string }[]; freesBytes: number; posted?: boolean };
type DraftRow = { id: string; title: string; updatedAt: string; createdAt: string; href: string; mediaBytes: number; ownBytes: number; files: number };
type Listing = { usage: QuotaView; files: FileRow[]; drafts: DraftRow[]; totals: { activeBytes: number; trashBytes: number; files: number; trash: number; drafts: number }; paidStorage: boolean; reminder?: { snoozeUntil: string | null }; listedAt?: string; keepOriginals?: boolean; canChangeKeep?: boolean };
type Sort = "largest" | "oldest" | "recent" | "drafts";
type Pending = { kind: "trash" | "purge"; file: FileRow } | { kind: "draft"; draft: DraftRow } | { kind: "purgeAll" } | null;
type TrashResult = { done: number; failed: { id: string; name: string; error: string; retryable: boolean }[]; left: number; freedBytes: number };

const SNOOZES: { days: SnoozeDays; label: string }[] = [
  { days: 7, label: "7 days" },
  { days: 14, label: "14 days" },
  { days: 21, label: "21 days" },
  { days: 3, label: "Later" },
];

const SORTS: { id: Sort; label: string }[] = [
  { id: "largest", label: "Largest" },
  { id: "oldest", label: "Oldest" },
  { id: "recent", label: "Recently uploaded" },
  { id: "drafts", label: "Drafts" },
];

/** How a delete touches the plan, said plainly before it happens. */
function effect(paid: boolean, monthly: boolean, bytes: number, kind: "trash" | "purge" | "draft") {
  const parts: string[] = [];
  if (kind === "trash") parts.push(paid ? `It still counts toward your storage while it is in Trash. Delete it for good to free ${fmtBytes(bytes)} now. We ask you before anything in Trash is deleted for good.` : "You can keep it from Trash any time. We ask you before anything in Trash is deleted for good.");
  else if (paid) parts.push(bytes > 0 ? `This frees ${fmtBytes(bytes)} of your storage.` : "No storage is freed.");
  if (monthly) parts.push("Your monthly upload allowance is not given back by deleting.");
  return parts.join(" ");
}

/**
 * R1209: Settings, Storage. Every uploaded file and saved draft with its real size (GET /api/storage/files),
 * and the four actions: Trash, Restore, Delete for good, Delete draft (keeping or deleting its media).
 */
export function StorageManager() {
  const id = useId();
  const toast = useToast();
  const [sort, setSort] = useState<Sort>("largest");
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [dropMedia, setDropMedia] = useState(false);

  const load = useCallback(async (s: Sort) => {
    try {
      setData(await api<Listing>(`/api/storage/files?sort=${s}`));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "We couldn't load your files. Try again in a moment.");
    }
  }, []);
  useEffect(() => { void load(sort); }, [load, sort]);

  const paid = !!data?.paidStorage;
  const monthly = !!data?.usage.monthly && !data.usage.monthly.unlimited;

  type Freed = { freedBytes?: number; pendingBytes?: number };
  const run = async <R,>(key: string, fn: () => Promise<R>, done: (r: R) => string) => {
    setBusy(key);
    try {
      const r = await fn();
      toast(done(r));
      await load(sort);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "That didn't go through. Nothing changed.", "error");
    } finally {
      setBusy(null);
      setPending(null);
    }
  };

  /** Keep all or Delete all for good. Files that fail are named; one the bucket refused stays in Trash and is retried. */
  const decideAll = (action: "keep" | "purge") =>
    run("trash-all", () => api<TrashResult>("/api/storage/trash", { method: "POST", json: { action, ids: "all", before: data?.listedAt } }), (t) => {
      const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
      const head = action === "keep" ? `Kept ${files(t.done)}. ${t.done === 1 ? "It is" : "They are"} back with your files.` : `Deleted ${files(t.done)} for good.${paid && t.freedBytes ? ` ${fmtBytes(t.freedBytes)} of storage freed.` : ""}`;
      const retry = t.failed.filter((f) => f.retryable).length;
      const stuck = t.failed.length - retry;
      const tail = [
        retry ? `${files(retry)} couldn't be deleted yet. We'll keep trying in the background.` : "",
        stuck ? `${files(stuck)} couldn't be changed: ${t.failed.find((f) => !f.retryable)!.error}` : "",
        !t.failed.length && t.left ? `${files(t.left)} still in Trash. Choose it again for the rest.` : "",
      ].filter(Boolean);
      return [head, ...tail].join(" ");
    });

  const snooze = (days: SnoozeDays) =>
    run(`snooze-${days}`, () => api<{ snoozeUntil: string }>("/api/storage/reminder", { method: "POST", json: { days } }), (r) => `Got it. We'll remind you on ${fmtDay(r.snoozeUntil)}.`);

  const confirm = () => {
    const p = pending;
    if (!p) return;
    if (p.kind === "purgeAll") return decideAll("purge");
    if (p.kind !== "draft") {
      const f = p.file;
      if (p.kind === "trash") return run(f.id, () => api(`/api/media/${f.id}`, { method: "DELETE" }), () => "Moved to Trash. You can keep it or delete it for good from here.");
      return run(f.id, () => api<Freed>(`/api/media/${f.id}?purge=1`, { method: "DELETE" }), (r) => (paid && r.freedBytes ? `Deleted for good. ${fmtBytes(r.freedBytes)} of storage freed.` : "Deleted for good."));
    }
    const d = p.draft;
    return run(d.id, () => api<Freed>(`/api/posts/${d.id}?media=${dropMedia ? "delete" : "keep"}`, { method: "DELETE" }), (r) => (dropMedia ? (r.pendingBytes ? "Draft deleted. Its media is still being cleared from storage, so the space frees up shortly." : paid && r.freedBytes ? `Draft and its media deleted. ${fmtBytes(r.freedBytes)} of storage freed.` : "Draft and its media deleted.") : "Draft deleted. Its media is still in your files."));
  };

  const restore = (f: FileRow) => run(f.id, () => api(`/api/media/${f.id}/restore`, { method: "POST" }), () => (f.posted ? "Kept. This original stays with your files from now on." : "Kept. It is back with your files."));

  const keepSaved = (on: boolean, restored: number) => {
    const back = restored ? ` ${restored} video${restored === 1 ? "" : "s"} came back from Trash.` : "";
    toast(on ? `Original videos are kept after posting.${back}` : `Original videos now move to Trash ${POSTED_KEEP_DAYS} days after their post is live everywhere.`);
    void load(sort);
  };

  const dialog = (() => {
    if (!pending) return null;
    if (pending.kind === "purgeAll") {
      const n = data?.totals.trash ?? 0;
      const bytes = data?.totals.trashBytes ?? 0;
      const posted = data?.files.some((f) => f.status === "trash" && f.posted) ? " Posted videos lose only their original; their posts and thumbnails stay." : "";
      return { title: `Delete ${n} file${n === 1 ? "" : "s"} in Trash for good?`, body: `${effect(paid, monthly, bytes, "purge")}${posted} This can't be undone.`.trim(), label: "Delete all for good" };
    }
    if (pending.kind === "draft") {
      const d = pending.draft;
      return {
        title: `Delete "${d.title}"?`,
        body: dropMedia ? effect(paid, monthly, d.ownBytes, "draft") || "The draft and the media only it uses are deleted for good." : "The draft is deleted. Its media stays in your files, so it still counts toward your storage.",
        label: dropMedia ? "Delete draft and media" : "Delete draft",
      };
    }
    const f = pending.file;
    if (pending.kind === "purge" && f.posted)
      return { title: `Delete the original of "${f.name}"?`, body: `${effect(paid, monthly, f.bytes, "purge")} The post, its captions, numbers and thumbnail stay. To post this video again you'd upload it again. This can't be undone.`.trim(), label: "Delete original" };
    return pending.kind === "trash"
      ? { title: `Move "${f.name}" to Trash?`, body: effect(paid, monthly, f.bytes, "trash"), label: "Move to Trash" }
      : { title: `Delete "${f.name}" for good?`, body: `${effect(paid, monthly, f.bytes, "purge")} This can't be undone.`.trim(), label: "Delete for good" };
  })();

  return (
    <section id="storage" className="glass scroll-mt-24 rounded-[32px] p-6 sm:p-8" aria-labelledby={`${id}-h`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`${id}-h`} className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><HardDrive className="h-5 w-5" aria-hidden /> Storage</h2>
          <p className="mt-1 text-sm text-muted-foreground">Your uploaded videos and images, and the drafts that use them. Sizes are the real files.</p>
        </div>
      </div>

      {error && <p role="alert" className="mt-4 rounded-2xl bg-destructive/10 p-3 text-sm">{error}</p>}
      {!data && !error && <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> Loading your files</p>}

      {data && (
        <>
          <QuotaCard q={data.usage} manageHref="#storage-files" />
          {data.totals.trash > 0 && (
            <TrashCard
              id={`${id}-trash`}
              files={data.totals.trash}
              bytes={data.totals.trashBytes}
              paid={paid}
              purgeFrom={data.files.filter((f) => f.purgeAt).map((f) => f.purgeAt!).sort()[0] ?? null}
              posted={data.files.filter((f) => f.status === "trash" && f.posted).length}
              snoozeUntil={data.reminder?.snoozeUntil ?? null}
              busy={busy}
              onKeep={() => void decideAll("keep")}
              onPurge={() => setPending({ kind: "purgeAll" })}
              onSnooze={(d) => void snooze(d)}
            />
          )}
          <KeepOriginals id={`${id}-keep`} on={!!data.keepOriginals} canChange={data.canChangeKeep !== false} onSaved={keepSaved} />
          <div role="group" aria-label="Sort files" className="mt-6 flex flex-wrap gap-2">
            {SORTS.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={sort === s.id}
                onClick={() => setSort(s.id)}
                className={cn(
                  "min-h-11 rounded-full px-4 text-[13px] font-medium hairline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  sort === s.id ? "bg-foreground text-background" : "bg-secondary/50 [@media(hover:hover)]:hover:bg-secondary",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>

          {sort === "drafts" && (
            <div className="mt-5">
              <h3 className="text-[15px] font-semibold">Saved drafts ({data.drafts.length})</h3>
              {data.drafts.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">No saved drafts. Drafts are kept until you delete them.</p>
              ) : (
                <ul className="mt-2 divide-y divide-border/60">
                  {data.drafts.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
                      <span className="min-w-0 flex-1 basis-56">
                        <span className="block truncate text-[14px] font-medium">{d.title}</span>
                        <span className="block text-[12px] text-muted-foreground tabular">
                          {d.files} file{d.files === 1 ? "" : "s"}, {fmtBytes(d.mediaBytes)} · edited {fmtDay(d.updatedAt)}
                        </span>
                      </span>
                      <Button asChild size="sm" variant="outline" className="min-h-11"><Link href={d.href}>Resume draft</Link></Button>
                      <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={busy === d.id} onClick={() => { setDropMedia(false); setPending({ kind: "draft", draft: d }); }}>
                        <Trash2 className="h-4 w-4" aria-hidden /> Delete draft
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div id="storage-files" className="mt-5 scroll-mt-24">
            <h3 className="text-[15px] font-semibold">
              Files ({data.totals.files}){data.totals.trash > 0 && <span className="font-normal text-muted-foreground">, {data.totals.trash} in Trash ({fmtBytes(data.totals.trashBytes)})</span>}
            </h3>
            {data.files.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">Nothing uploaded yet.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border/60">
                {data.files.map((f) => {
                  const Icon = f.kind === "image" ? FileImage : FileVideo;
                  const trash = f.status === "trash";
                  return (
                    <li key={f.id} className="flex flex-wrap items-center gap-3 py-3">
                      <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary"><Icon className="h-5 w-5" /></span>
                      <span className="min-w-0 flex-1 basis-56">
                        <span className="block truncate text-[14px] font-medium">{f.name}</span>
                        <span className="block text-[12px] text-muted-foreground tabular">
                          {fmtBytes(f.bytes)} · uploaded {fmtDay(f.uploadedAt)}
                          {paid && !trash && ` · counts ${fmtBytes(f.bytes)} toward storage`}
                        </span>
                        <span className="mt-0.5 block text-[12px]">
                          {trash ? (
                            <span className="font-medium text-[hsl(0_72%_38%)] dark:text-destructive">
                              {f.posted ? `Posted video in Trash. The original goes for good from ${fmtDay(f.purgeAt!)} unless you keep it; the post and thumbnail stay` : `In Trash, deleted for good from ${fmtDay(f.purgeAt!)} unless you keep it`}
                            </span>
                          ) : f.usedBy.length ? (
                            <>
                              Used by{" "}
                              {f.usedBy.map((p, i) => (
                                <span key={p.id}>
                                  {i > 0 && ", "}
                                  <Link href={p.href} className="underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">{p.title}</Link>
                                  {p.status === "draft" ? " (draft)" : ""}
                                </span>
                              ))}
                            </>
                          ) : (
                            <span className="text-muted-foreground">Active, not used by any post or draft</span>
                          )}
                        </span>
                      </span>
                      <span className="flex flex-wrap gap-2">
                        {trash ? (
                          <>
                            <Button type="button" size="sm" variant="outline" className="min-h-11" aria-label={`Keep ${f.name}`} disabled={busy === f.id} onClick={() => restore(f)}>
                              <RotateCcw className="h-4 w-4" aria-hidden /> Keep
                            </Button>
                            <Button type="button" size="sm" variant="ghost" className="min-h-11" aria-label={f.posted ? `Delete the original of ${f.name}` : `Delete ${f.name} for good`} disabled={busy === f.id} onClick={() => setPending({ kind: "purge", file: f })}>
                              {f.posted ? "Delete original" : "Delete for good"}
                            </Button>
                          </>
                        ) : f.usedBy.length ? (
                          <span className="max-w-[16rem] text-[12px] text-muted-foreground">{f.usedBy.every((p) => p.status === "published") ? "Kept with its published post." : "Delete the draft to remove this file."}</span>
                        ) : (
                          <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={busy === f.id} onClick={() => setPending({ kind: "trash", file: f })}>
                            <Trash2 className="h-4 w-4" aria-hidden /> Delete file
                          </Button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}

      <ConfirmDialog
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
        title={dialog?.title ?? ""}
        body={dialog?.body ?? ""}
        confirmLabel={dialog?.label ?? "Delete"}
        cancelLabel={pending?.kind === "purgeAll" ? "Not now" : undefined}
        busy={!!busy}
        onConfirm={() => void confirm()}
        extra={
          pending?.kind === "draft" ? (
            <fieldset className="mt-1 space-y-2">
              <legend className="mb-1 text-[13px] font-medium">Its media</legend>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl bg-secondary/50 px-3 text-[13px]">
                <input type="radio" name={`${id}-media`} checked={!dropMedia} onChange={() => setDropMedia(false)} className="h-4 w-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" />
                Keep the media in my files
              </label>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl bg-secondary/50 px-3 text-[13px]">
                <input type="radio" name={`${id}-media`} checked={dropMedia} onChange={() => setDropMedia(true)} className="h-4 w-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" />
                Delete its media too ({fmtBytes(pending.draft.ownBytes)} only this draft uses)
              </label>
            </fieldset>
          ) : undefined
        }
      />
    </section>
  );
}

/** R1536: "Keep original videos after posting". Saved on change; a failed save puts the switch back. */
function KeepOriginals(p: { id: string; on: boolean; canChange: boolean; onSaved: (on: boolean, restored: number) => void }) {
  const toast = useToast();
  const [on, setOn] = useState(p.on);
  const [saving, setSaving] = useState(false);
  useEffect(() => setOn(p.on), [p.on]);
  const change = async (v: boolean) => {
    setOn(v);
    setSaving(true);
    try {
      const r = await api<{ keepOriginals: boolean; restored: number }>("/api/storage/keep-originals", { method: "POST", json: { on: v } });
      p.onSaved(r.keepOriginals, r.restored);
    } catch (e) {
      setOn(!v);
      toast(e instanceof ApiError ? e.message : "That didn't save. Nothing changed.", "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-6 flex items-start justify-between gap-4 rounded-2xl bg-secondary/50 p-4 hairline sm:p-5">
      <div className="min-w-0">
        <p id={`${p.id}-l`} className="text-[15px] font-medium">Keep original videos after posting</p>
        <p id={`${p.id}-d`} className="mt-0.5 text-[13px] text-muted-foreground">
          {on
            ? "Original videos stay in your files until you delete them."
            : `Off: a video's original moves to Trash ${POSTED_KEEP_DAYS} days after its post is live everywhere. We ask before it is deleted, and the post, captions, numbers and thumbnail stay.`}
          {!p.canChange && " Only the studio owner can change this."}
        </p>
      </div>
      <label className="flex min-h-[44px] shrink-0 cursor-pointer items-center">
        <input type="checkbox" role="switch" checked={on} disabled={saving || !p.canChange} aria-labelledby={`${p.id}-l`} aria-describedby={`${p.id}-d`} onChange={(e) => void change(e.target.checked)} className="peer sr-only" />
        <span aria-hidden className="relative h-7 w-12 shrink-0 rounded-full bg-muted transition-colors peer-checked:bg-lime peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-disabled:opacity-60 after:absolute after:left-1 after:top-1 after:h-5 after:w-5 after:rounded-full after:bg-background after:shadow after:transition-transform after:duration-300 peer-checked:after:translate-x-5 motion-reduce:after:transition-none" />
      </label>
    </div>
  );
}

/**
 * R1477: what is in Trash, what deleting it frees, and the three answers to the Trash notice: Keep all, Delete all
 * for good, or Remind me (7, 14, 21 days, or Later = 3 days).
 */
function TrashCard(p: { id: string; files: number; bytes: number; paid: boolean; purgeFrom: string | null; posted: number; snoozeUntil: string | null; busy: string | null; onKeep: () => void; onPurge: () => void; onSnooze: (d: SnoozeDays) => void }) {
  const n = `${p.files} file${p.files === 1 ? "" : "s"}`;
  const it = p.files === 1 ? "it" : "them";
  return (
    <section id="storage-trash" aria-labelledby={p.id} className="mt-6 scroll-mt-24 rounded-2xl bg-secondary/50 p-4 hairline sm:p-5">
      <h3 id={p.id} className="flex items-center gap-2 text-[15px] font-semibold"><Trash2 className="h-4 w-4" aria-hidden /> Trash: {n}, {fmtBytes(p.bytes)}</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {p.paid ? `${p.files === 1 ? "It still counts" : "They still count"} toward your storage. Delete ${it} for good to free ${fmtBytes(p.bytes)}, or keep ${it}.` : `${p.files === 1 ? "It still takes" : "They still take"} up ${fmtBytes(p.bytes)}. Delete ${it} for good to free that space, or keep ${it}.`}
        {p.purgeFrom && ` If you do nothing, files are deleted for good from ${fmtDay(p.purgeFrom)}.`}
        {p.posted > 0 && ` ${p.posted === p.files ? (p.files === 1 ? "It is a posted video" : "They are posted videos") : `${p.posted} of them are posted videos`}: only the original goes, the post and its thumbnail stay.`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={!!p.busy} onClick={p.onKeep}>
          {p.busy === "trash-all" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />} Keep all
        </Button>
        <Button type="button" size="sm" variant="danger" className="min-h-11" disabled={!!p.busy} onClick={p.onPurge}>
          <Trash2 className="h-4 w-4" aria-hidden /> Delete all for good
        </Button>
      </div>
      <div role="group" aria-labelledby={`${p.id}-remind`} className="mt-3 flex flex-wrap items-center gap-2">
        <span id={`${p.id}-remind`} className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><BellOff className="h-4 w-4" aria-hidden /> Remind me in</span>
        {SNOOZES.map((s) => (
          <button
            key={s.days}
            type="button"
            disabled={!!p.busy}
            onClick={() => p.onSnooze(s.days)}
            aria-label={s.days === 3 ? "Remind me later, in 3 days" : `Remind me in ${s.label}`}
            className="min-h-11 rounded-full bg-background/60 px-4 text-[13px] font-medium hairline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary"
          >
            {s.label}
          </button>
        ))}
      </div>
      {p.snoozeUntil && <p className="mt-2 text-[12px] text-muted-foreground" role="status">We'll remind you on {fmtDay(p.snoozeUntil)}.</p>}
    </section>
  );
}
