"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff, RotateCw, X } from "lucide-react";
import { makeJpeg } from "@/lib/client/image";
import { PHOTO_MAX, isHeicFile, precheck, roomFor, type Draft, type WirePhoto } from "@/lib/support/attachments-core";
import type { PhotoT } from "@/lib/i18n/support";
import { cn } from "@/lib/utils";

/** R1365: photos in the support chat. The composer's queue, the strip above the box, the grid in a bubble, the viewer. */

type Upload = { file: Blob; type: string; xhr?: XMLHttpRequest };
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--pc-ring,currentColor)]";
/** On the dark viewer the ring is white whatever the theme. */
const ringOnDark = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

/** Sends one photo as raw bytes with real progress. Resolves with the server's photo, rejects with its words. */
function put(u: Upload, onProgress: (pct: number) => void, p: PhotoT): Promise<WirePhoto> {
  return new Promise((ok, fail) => {
    const xhr = new XMLHttpRequest();
    u.xhr = xhr;
    xhr.open("POST", "/api/support/attachments");
    xhr.setRequestHeader("content-type", u.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100))); };
    xhr.onload = () => {
      let j: { photo?: WirePhoto; error?: string } = {};
      try { j = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 201 && j.photo) return ok(j.photo);
      fail(new Error(typeof j.error === "string" && j.error ? j.error : xhr.status === 413 ? p.size : xhr.status === 415 ? p.type : p.failed));
    };
    xhr.onerror = () => fail(new Error(p.network));
    xhr.onabort = () => fail(new Error("aborted"));
    xhr.send(u.file);
  });
}

/** The composer's photos: add (pick, paste, drop), upload with progress, retry, remove, and clear after sending. */
export function usePhotoDrafts(p: PhotoT, enabled: boolean) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [notice, setNotice] = useState("");
  const files = useRef(new Map<string, Upload>());
  const live = useRef<Draft[]>([]);
  live.current = drafts;
  const patch = (key: string, d: Partial<Draft>) => setDrafts((x) => x.map((y) => (y.key === key ? { ...y, ...d } : y)));

  const start = useCallback((key: string) => {
    const u = files.current.get(key);
    if (!u) return;
    patch(key, { status: "uploading", progress: 0, error: undefined });
    put(u, (progress) => patch(key, { progress }), p).then(
      (photo) => patch(key, { status: "done", progress: 100, photo }),
      (e: Error) => { if (e.message !== "aborted") patch(key, { status: "failed", error: e.message || p.failed }); },
    );
  }, [p]);

  const add = useCallback(async (list: File[]) => {
    if (!list.length) return;
    if (!enabled) { setNotice(p.signedOut); return; }
    const problems = new Set<string>();
    const fit = roomFor(live.current, list.length);
    if (fit.dropped) problems.add(p.tooMany(PHOTO_MAX));
    const next: Draft[] = [];
    for (const f of list.slice(0, fit.take)) {
      const why = precheck(f);
      if (why) { problems.add(why === "size" ? p.size : p.type); continue; }
      let blob: Blob = f;
      let type = f.type;
      // HEIC/HEIF: the browser's own converter (Safari), as the post editor does; elsewhere it says why.
      if (isHeicFile(f)) {
        try { blob = (await makeJpeg(f, "story")).blob; type = "image/jpeg"; } catch { problems.add(p.heic); continue; }
      }
      const key = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      files.current.set(key, { file: blob, type });
      next.push({ key, name: f.name, preview: URL.createObjectURL(blob), status: "uploading", progress: 0 });
    }
    setNotice([...problems].join(" "));
    if (!next.length) return;
    setDrafts((x) => [...x, ...next].slice(0, PHOTO_MAX));
    next.forEach((d) => start(d.key));
  }, [enabled, p, start]);

  const forget = (d: Draft, server: boolean) => {
    files.current.get(d.key)?.xhr?.abort();
    files.current.delete(d.key);
    URL.revokeObjectURL(d.preview);
    if (server && d.photo) fetch(`/api/support/attachments/${encodeURIComponent(d.photo.id)}`, { method: "DELETE" }).catch(() => {});
  };
  const remove = useCallback((key: string) => {
    const d = live.current.find((x) => x.key === key);
    if (d) forget(d, true);
    setDrafts((x) => x.filter((y) => y.key !== key));
    setNotice("");
  }, []);
  /** After a send went through (server: false), or a new chat (server: true, the uploads go now). */
  const clear = useCallback((server: boolean) => {
    live.current.forEach((d) => forget(d, server));
    setDrafts([]);
    setNotice("");
  }, []);
  useEffect(() => () => live.current.forEach((d) => URL.revokeObjectURL(d.preview)), []);

  return { drafts, notice, setNotice, add, retry: start, remove, clear };
}

/** Images among pasted or dropped items. */
export function photoFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  return [...dt.files].filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
}

/** Above the box: each photo with its progress, why it failed, Try again and Remove. */
export function PhotoStrip({ drafts, p, onRemove, onRetry }: { drafts: Draft[]; p: PhotoT; onRemove: (key: string) => void; onRetry: (key: string) => void }) {
  if (!drafts.length) return null;
  return (
    <>
    <span className="sr-only" aria-live="polite">{p.added(drafts.length)}</span>
    <ul aria-label={p.strip} className="mb-1.5 flex flex-wrap gap-2 px-1.5 pt-1.5">
      {drafts.map((d, i) => (
        <li key={d.key} className="relative w-[72px]">
          <div className={cn("relative h-[72px] w-[72px] overflow-hidden rounded-xl border border-[color:var(--pc-line,rgba(127,127,127,.35))]", d.status === "failed" && "border-[color:var(--pc-err,#dc2626)]")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={d.preview} alt={p.pending(i + 1, drafts.length)} className={cn("h-full w-full object-cover", d.status !== "done" && "opacity-60")} />
            {d.status === "uploading" && (
              <div className="absolute inset-x-1.5 bottom-1.5 h-1.5 overflow-hidden rounded-full bg-black/40" role="progressbar" aria-label={p.pending(i + 1, drafts.length)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={d.progress} aria-valuetext={p.uploading(d.progress)}>
                <div className="h-full rounded-full bg-white transition-[width] motion-reduce:transition-none" style={{ width: `${Math.max(4, d.progress)}%` }} />
              </div>
            )}
            {d.status === "failed" && (
              <button type="button" onClick={() => onRetry(d.key)} aria-label={`${p.retry}: ${p.pending(i + 1, drafts.length)}`} title={p.retry} className={cn("absolute inset-0 grid place-items-center bg-black/55 text-white", ring)}>
                <RotateCw className="h-5 w-5" aria-hidden />
              </button>
            )}
          </div>
          <button type="button" onClick={() => onRemove(d.key)} aria-label={p.remove(i + 1)} title={p.remove(i + 1)} className={cn("absolute -end-3 -top-3 grid h-11 w-11 place-items-center rounded-full", ring)}>
            <span className="grid h-6 w-6 place-items-center rounded-full bg-black/75 text-white shadow"><X className="h-3.5 w-3.5" aria-hidden /></span>
          </button>
          {d.status === "uploading" && <span className="sr-only" aria-live="polite">{p.uploading(d.progress)}</span>}
          {d.status === "failed" && <p role="alert" className="pc-error mt-1 text-[11.5px] leading-tight">{d.error || p.failed}</p>}
        </li>
      ))}
    </ul>
    </>
  );
}

/**
 * Photos in a message bubble: one large, or a grid. A link that has expired gets fresh ones once (onRefresh);
 * a photo that still fails says so, and nothing loops.
 */
export function PhotoGrid({ photos, alt, broken, onOpen, onRefresh }: { photos: WirePhoto[]; alt: (i: number, n: number) => string; broken: string; onOpen: (i: number) => void; onRefresh?: (ids: string[]) => Promise<void> }) {
  const tried = useRef(false);
  const [dead, setDead] = useState<string[]>([]);
  const fail = async (id: string) => {
    if (!tried.current && onRefresh) {
      tried.current = true;
      await onRefresh(photos.map((x) => x.id)).catch(() => {});
      return;
    }
    setDead((d) => (d.includes(id) ? d : [...d, id]));
  };
  const n = photos.length;
  return (
    <div className={cn("grid gap-1", n === 1 ? "grid-cols-1" : "grid-cols-2")} style={{ width: n === 1 ? "min(240px, 100%)" : "min(260px, 100%)" }}>
      {photos.map((ph, i) => (
        <button
          key={ph.id}
          type="button"
          onClick={() => onOpen(i)}
          className={cn("relative block overflow-hidden rounded-xl bg-black/10", n === 3 && i === 0 && "col-span-2", ring)}
          style={{ aspectRatio: n === 1 && ph.w && ph.h ? `${ph.w} / ${ph.h}` : n === 3 && i === 0 ? "2 / 1" : "1 / 1", maxHeight: n === 1 ? 280 : undefined }}
        >
          {dead.includes(ph.id) ? (
            <span className="grid h-full w-full place-items-center p-2 text-center text-[12px]"><span><ImageOff className="mx-auto mb-1 h-5 w-5" aria-hidden />{broken}</span><span className="sr-only">{alt(i + 1, n)}</span></span>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={ph.thumb} alt={alt(i + 1, n)} loading="lazy" decoding="async" onError={() => fail(ph.id)} className="h-full w-full object-cover" />
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * The larger view. A dialog with its own focus: Escape closes it (before anything around it hears the key),
 * arrows move between photos, Tab stays inside, and focus goes back to the photo that opened it.
 * `contained` fills the chat sheet (absolute) instead of the whole window.
 */
export function PhotoViewer({ photos, index, alt, labels, onClose, onRefresh, contained }: {
  photos: WirePhoto[]; index: number; alt: (i: number, n: number) => string; labels: Pick<PhotoT, "close" | "prev" | "next" | "broken">;
  onClose: () => void; onRefresh?: (ids: string[]) => Promise<void>; contained?: boolean;
}) {
  const [i, setI] = useState(index);
  const [failed, setFailed] = useState(false);
  const tried = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const n = photos.length;
  const ph = photos[Math.min(i, n - 1)];
  // Read through refs: the effect runs once per opening, so focus is taken (and given back) exactly once.
  const closeCb = useRef(onClose);
  closeCb.current = onClose;
  const count = useRef(n);
  count.current = n;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeCb.current(); return; }
      const rtl = box.current ? getComputedStyle(box.current).direction === "rtl" : false;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault(); e.stopImmediatePropagation();
        const fwd = (e.key === "ArrowRight") !== rtl;
        setI((x) => (fwd ? Math.min(count.current - 1, x + 1) : Math.max(0, x - 1)));
        setFailed(false);
        return;
      }
      if (e.key === "Tab" && box.current) {
        e.stopImmediatePropagation();
        const f = [...box.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || !box.current.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || !box.current.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("keydown", key, true); requestAnimationFrame(() => back?.focus?.()); };
  }, []);
  if (!ph) return null;
  const label = alt(i + 1, n);
  const onError = async () => {
    if (!tried.current && onRefresh) { tried.current = true; await onRefresh(photos.map((x) => x.id)).catch(() => {}); return; }
    setFailed(true);
  };
  const nav = "grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/15 text-white hover:bg-white/25 disabled:opacity-40";
  return (
    <div className={cn(contained ? "absolute" : "fixed", "inset-0 z-[70] flex flex-col bg-black/90 text-white")} onClick={onClose}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={label} className="flex min-h-0 flex-1 flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 p-2">
          <p className="min-w-0 truncate px-2 text-[13px]" aria-hidden>{label}</p>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={labels.close} title={labels.close} className={cn(nav, ringOnDark)}><X className="h-5 w-5" aria-hidden /></button>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center px-2 pb-3">
          {failed ? (
            <p className="flex items-center gap-2 text-[14px]"><ImageOff className="h-5 w-5" aria-hidden />{labels.broken}</p>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={ph.full} src={ph.full} alt={label} onError={onError} className="max-h-full max-w-full rounded-lg object-contain" />
          )}
        </div>
        {n > 1 && (
          <div className="flex items-center justify-center gap-3 pb-3">
            <button type="button" onClick={() => { setI((x) => Math.max(0, x - 1)); setFailed(false); }} disabled={i === 0} aria-label={labels.prev} title={labels.prev} className={cn(nav, ringOnDark)}><ChevronLeft className="h-5 w-5 rtl:rotate-180" aria-hidden /></button>
            <span className="min-w-[3.5rem] text-center text-[13px] tabular-nums" aria-hidden>{i + 1} / {n}</span>
            <button type="button" onClick={() => { setI((x) => Math.min(n - 1, x + 1)); setFailed(false); }} disabled={i === n - 1} aria-label={labels.next} title={labels.next} className={cn(nav, ringOnDark)}><ChevronRight className="h-5 w-5 rtl:rotate-180" aria-hidden /></button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Fresh short-lived links for photos already on screen (`admin` for the console). */
export async function photoLinks(q: { ids: string[]; admin?: boolean } | { ticketId: string }): Promise<WirePhoto[]> {
  const qs = "ticketId" in q ? `ticketId=${encodeURIComponent(q.ticketId)}` : `${q.admin ? "as=admin&" : ""}ids=${encodeURIComponent(q.ids.join(","))}`;
  try {
    const r = await fetch(`/api/support/attachments?${qs}`, { cache: "no-store" });
    if (!r.ok) return [];
    return ((await r.json()) as { items?: WirePhoto[] }).items ?? [];
  } catch {
    return [];
  }
}
