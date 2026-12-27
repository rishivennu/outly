"use client";
import { useEffect, useRef, useState } from "react";
import { Camera, Check, Film, ImageIcon, LoaderCircle, Search, Upload, X } from "lucide-react";
import { readVideo } from "@/components/create/frame";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { api } from "@/lib/client/api";
import { PHOTO_ACCEPT, looksLikePhoto, uploadPhoto } from "@/lib/client/image";
import { acceptAttr, formatProblem, limitsProblem, useUploadLimits } from "@/lib/client/upload";
import { uploads } from "@/lib/client/upload-manager";
import { fileLength, fileSize, type LibraryFile, type LibraryView } from "@/lib/media/library-core";
import { withBackoff } from "@/lib/media/thumb-retry";
import type { MediaView } from "@/lib/services";
import { cn } from "@/lib/utils";

type Kind = "all" | "video" | "image";
const KINDS: { value: Kind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "video", label: "Videos" },
  { value: "image", label: "Photos" },
];

/** A file on its way up from this device. */
type Sending = { key: string; name: string; progress: number; error?: string; ctrl: AbortController };

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : "The upload stopped. Try again.");

/** The file's kind and length, then its size in pixels and bytes: "Video · 0:12" and "1080 x 1920 · 5 MB". */
function cardLines(f: LibraryFile): [string, string] {
  const kind = f.kind === "image" ? "Photo" : "Video";
  const res = f.width && f.height ? `${f.width} x ${f.height}` : "";
  return [[kind, fileLength(f.duration)].filter(Boolean).join(" \u00b7 "), [res, f.bytes ? fileSize(f.bytes) : ""].filter(Boolean).join(" \u00b7 ")];
}

/**
 * R1562: pick a video or a photo from the media library (the same list and rules as Content > Library: inside a
 * workspace, its files and the shared ones). PDFs are left out; the Editor can't place them.
 *
 * R1579: with `onPickMany` the files are ticked instead (numbered in the order they were ticked) and go in together,
 * at the playhead or after the last clip. With `upload` a video or a photo can come straight from this device: it is
 * uploaded to the library (one at a time, a bar each) and then ticked, or picked when only one can be.
 */
export function FilePicker({ open, onOpenChange, onPick, onPickMany, upload, title = "Pick from your library", busyId }: { open: boolean; onOpenChange: (o: boolean) => void; onPick: (f: LibraryFile) => void; onPickMany?: (files: LibraryFile[], where: "playhead" | "end") => void; upload?: boolean; title?: string; busyId?: string | null }) {
  const toast = useToast();
  const [kind, setKind] = useState<Kind>("all");
  const [q, setQ] = useState("");
  const [view, setView] = useState<LibraryView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosen, setChosen] = useState<LibraryFile[]>([]);
  const [fresh, setFresh] = useState<LibraryFile[]>([]);
  const [sending, setSending] = useState<Sending[]>([]);
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  // R1580: the camera, on a phone or a tablet; what it records goes up like any other upload.
  const camera = useRef<HTMLInputElement>(null);
  /** R1596: each row's upload-manager job, so Stop cancels it there. The manager queues and shares the uplink. */
  const jobIds = useRef(new Map<string, string>());
  /** Photos are resized on a canvas, so they still go one at a time. */
  const photos = useRef<Promise<void>>(Promise.resolve());
  const ctrls = useRef(new Map<string, AbortController>());
  const openRef = useRef(open);
  openRef.current = open;
  const multiRef = useRef(!!onPickMany);
  multiRef.current = !!onPickMany;
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  // Each opening of the window is a new session; an upload only ticks or picks itself in the one it started in.
  const session = useRef(0);
  const upSeq = useRef(0);
  const posters = useRef<string[]>([]);
  const lim = useUploadLimits(open && !!upload);

  const load = async (cursor?: string) => {
    const n = ++seq.current;
    setLoading(true);
    const p = new URLSearchParams({ kind });
    if (q.trim()) p.set("q", q.trim());
    if (cursor) p.set("cursor", cursor);
    try {
      const v = await api<LibraryView>(`/api/library?${p}`);
      if (n !== seq.current) return;
      setView((old) => (cursor && old ? { ...v, files: [...old.files, ...v.files] } : v));
      setProblem(null);
    } catch (e) {
      if (n === seq.current) setProblem(e instanceof Error ? e.message : "Couldn't load your library.");
    } finally {
      if (n === seq.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
    // load reads kind and q itself; these three are its triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind, q]);

  // Each time it opens, nothing is ticked yet.
  useEffect(() => {
    if (open) setChosen([]);
    session.current++;
  }, [open]);

  // Leaving the Editor stops what is still going up (pick it again: a big video picks up where it stopped).
  useEffect(() => {
    const all = ctrls.current;
    const urls = posters.current;
    return () => {
      all.forEach((c) => c.abort());
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const toggle = (f: LibraryFile) => setChosen((c) => (c.some((x) => x.id === f.id) ? c.filter((x) => x.id !== f.id) : [...c, f]));

  /** One file up to the library, then into the list (ticked, or picked when only one can be). */
  async function send(key: string, file: File, from: number) {
    const ctrl = ctrls.current.get(key) ?? new AbortController();
    const set = (patch: Partial<Sending>) => setSending((s) => s.map((x) => (x.key === key ? { ...x, ...patch } : x)));
    try {
      let got: LibraryFile;
      const base = { pages: null, createdAt: new Date().toISOString(), uploader: null, mine: true, workspace: null, uses: 0, usedBy: [] };
      if (looksLikePhoto(file)) {
        set({ progress: 0.3 });
        const r = await uploadPhoto(file, "story", ctrl.signal);
        got = { ...base, id: r.media.id, name: r.media.filename || file.name, kind: "image", bytes: r.media.size ?? file.size, duration: null, width: r.width, height: r.height, thumbnailUrl: r.preview };
      } else {
        const url = URL.createObjectURL(file);
        // The length, the size and a poster are read here while the file goes up, as Create does.
        const meta = readVideo(url)
          .catch(() => null)
          .finally(() => URL.revokeObjectURL(url));
        const { media } = await uploads().upload<MediaView>(file, (p) => set({ progress: p }), ctrl.signal, { source: "editor", onJob: (id) => jobIds.current.set(key, id) });
        const m = await meta;
        if (ctrl.signal.aborted) throw new DOMException("Stopped", "AbortError");
        const duration = m?.duration && m.duration > 0 ? Math.min(m.duration, 3 * 3600) : (media.duration ?? null);
        const width = m?.width ? Math.round(m.width) : (media.width ?? null);
        const height = m?.height ? Math.round(m.height) : (media.height ?? null);
        const facts = { ...(duration ? { duration } : {}), ...(width && height ? { width, height } : {}) };
        if (Object.keys(facts).length) void withBackoff(() => api(`/api/media/${media.id}`, { method: "PATCH", json: facts })).catch(() => {});
        const poster = m?.poster ?? null;
        if (poster) void withBackoff(() => api(`/api/media/${media.id}/thumbnail`, { method: "PUT", body: poster, headers: { "content-type": "image/jpeg" } })).catch(() => {});
        got = { ...base, id: media.id, name: media.filename || file.name, kind: "video", bytes: media.size ?? file.size, duration, width, height, thumbnailUrl: poster ? keep(URL.createObjectURL(poster)) : media.thumbnailUrl };
      }
      if (ctrl.signal.aborted) throw new DOMException("Stopped", "AbortError");
      ctrls.current.delete(key);
      setSending((s) => s.filter((x) => x.key !== key));
      setFresh((old) => [got, ...old.filter((x) => x.id !== got.id)]);
      if (!openRef.current || session.current !== from) toast(`${got.name} is in your library now.`, "ok");
      else if (multiRef.current) setChosen((c) => (c.some((x) => x.id === got.id) ? c : [...c, got]));
      else pickRef.current(got);
    } catch (e) {
      ctrls.current.delete(key);
      if (ctrl.signal.aborted) return setSending((s) => s.filter((x) => x.key !== key));
      set({ error: errText(e) });
    }
  }

  const keep = (u: string) => (posters.current.push(u), u);

  function addFiles(list: FileList | null) {
    const files = [...(list ?? [])];
    if (input.current) input.current.value = "";
    const ok: File[] = [];
    for (const f of files) {
      const bad = looksLikePhoto(f) ? null : lim ? (limitsProblem(f, lim)?.message ?? null) : formatProblem(f, lim);
      if (bad) toast(`${f.name}: ${bad}`, "error");
      else ok.push(f);
    }
    if (!ok.length) return;
    const add = ok.map((file) => ({ key: `u${++upSeq.current}-${file.name}`, file, ctrl: new AbortController() }));
    for (const a of add) ctrls.current.set(a.key, a.ctrl);
    setSending((s) => [...s, ...add.map((a) => ({ key: a.key, name: a.file.name, progress: 0, ctrl: a.ctrl }))]);
    const from = session.current;
    for (const a of add) {
      if (looksLikePhoto(a.file)) photos.current = photos.current.then(() => send(a.key, a.file, from));
      else void send(a.key, a.file, from);
    }
  }

  const stop = (s: Sending) => {
    s.ctrl.abort();
    ctrls.current.delete(s.key);
    const job = jobIds.current.get(s.key);
    if (job) void uploads().cancel(job);
    jobIds.current.delete(s.key);
    setSending((all) => all.filter((x) => x.key !== s.key));
  };

  const listed = (view?.files ?? []).filter((f) => f.kind !== "document");
  const seen = new Set(listed.map((f) => f.id));
  const newOnes = fresh.filter((f) => !seen.has(f.id) && (kind === "all" || f.kind === kind) && (!q.trim() || f.name.toLowerCase().includes(q.trim().toLowerCase())));
  const files = [...newOnes, ...listed];
  const multi = !!onPickMany;

  const footer = multi ? (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 bg-background/90 px-6 py-3" data-testid="editor-library-footer">
      <p className="w-full text-[13px] font-semibold tabular-nums sm:mr-auto sm:w-auto" role="status">
        {chosen.length === 0 ? "None chosen" : `${chosen.length} chosen`}
      </p>
      <Button variant="subtle" size="sm" className="flex-1 sm:flex-none" disabled={!chosen.length} data-testid="editor-library-add-end" onClick={() => onPickMany!(chosen, "end")}>
        Add to the end
      </Button>
      <Button variant="lime" size="sm" className="flex-1 sm:flex-none" disabled={!chosen.length} data-testid="editor-library-add-playhead" onClick={() => onPickMany!(chosen, "playhead")}>
        Add at the playhead
      </Button>
    </div>
  ) : undefined;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={title} description="Videos and photos you uploaded. Nothing is copied: the project uses the file where it is." footer={footer}>
      <div className="space-y-3 pt-2">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative flex-1">
            <span className="sr-only">Search files</span>
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value.slice(0, 100))} placeholder="Search by name" className="pl-9" />
          </label>
          <div role="radiogroup" aria-label="File type" className="inline-flex rounded-full bg-secondary/60 p-1">
            {KINDS.map((k) => (
              <button key={k.value} type="button" role="radio" aria-checked={kind === k.value} onClick={() => setKind(k.value)} className={cn("min-h-11 flex-1 rounded-full px-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-none", kind === k.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {k.label}
              </button>
            ))}
          </div>
        </div>
        {upload && (
          <div className="space-y-2">
            <input ref={input} type="file" multiple={multi} accept={`${acceptAttr(lim)},${PHOTO_ACCEPT}`} className="sr-only" tabIndex={-1} aria-hidden data-testid="editor-library-file" onChange={(e) => addFiles(e.target.files)} />
            <div className="flex flex-wrap gap-2">
              <Button variant="subtle" size="sm" data-testid="editor-library-upload" onClick={() => input.current?.click()}>
                <Upload className="h-4 w-4" aria-hidden />
                Upload from this device
              </Button>
              <input
                ref={camera}
                type="file"
                accept="video/*,image/*"
                capture="environment"
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                data-testid="editor-library-camera-file"
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <Button variant="subtle" size="sm" data-testid="editor-library-camera" className="[@media(pointer:fine)]:hidden" onClick={() => camera.current?.click()}>
                <Camera className="h-4 w-4" aria-hidden />
                Use the camera
              </Button>
            </div>
            {sending.length > 0 && (
              <ul className="space-y-1.5" aria-label="Uploads">
                {sending.map((s) => (
                  <li key={s.key} className="flex items-center gap-2 rounded-2xl bg-secondary/50 px-3 py-2">
                    {s.error ? <X className="h-4 w-4 shrink-0 text-destructive" aria-hidden /> : <LoaderCircle className="h-4 w-4 shrink-0 motion-safe:animate-spin" aria-hidden />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium">{s.name}</span>
                      {s.error ? (
                        <span className="block text-[12px] text-destructive">{s.error}</span>
                      ) : (
                        <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-background" role="progressbar" aria-label={`Uploading ${s.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.progress * 100)}>
                          <span className="block h-full rounded-full bg-lime transition-[width] duration-300" style={{ width: `${Math.max(4, Math.round(s.progress * 100))}%` }} />
                        </span>
                      )}
                    </span>
                    <button type="button" onClick={() => stop(s)} aria-label={s.error ? `Dismiss ${s.name}` : `Stop uploading ${s.name}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:w-11">
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {problem && <p className="text-sm text-destructive">{problem}</p>}
        {!view && loading && <p className="text-sm text-muted-foreground">Loading your files…</p>}
        {view && files.length === 0 && !loading && <p className="text-sm text-muted-foreground">{q ? "No file has that name." : upload ? "No videos or photos yet. Upload one from this device." : "No videos or photos yet. Upload one in Create or Content first."}</p>}
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {files.map((f) => {
            const busy = busyId === f.id;
            const n = multi ? chosen.findIndex((x) => x.id === f.id) + 1 : 0;
            const [first, second] = cardLines(f);
            return (
              <li key={f.id}>
                <button type="button" disabled={!!busyId} onClick={() => (multi ? toggle(f) : onPick(f))} aria-pressed={multi ? n > 0 : undefined} aria-label={multi ? `${f.name}, ${first}` : `Use ${f.name}`} data-testid={`editor-library-${f.id}`} className={cn("group block w-full overflow-hidden rounded-2xl bg-secondary text-left hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60", n > 0 && "ring-2 ring-lime")}>
                  <span className="relative block aspect-square w-full bg-muted">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {f.thumbnailUrl ? <img src={f.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span className="grid h-full place-items-center text-muted-foreground">{f.kind === "video" ? <Film className="h-6 w-6" aria-hidden /> : <ImageIcon className="h-6 w-6" aria-hidden />}</span>}
                    {f.kind === "video" && f.duration ? <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">{fileLength(f.duration)}</span> : null}
                    {multi && (
                      <span aria-hidden className={cn("absolute left-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-full text-[12px] font-bold tabular-nums", n > 0 ? "bg-lime text-[hsl(var(--lime-foreground))]" : "bg-black/45 text-white ring-2 ring-white/80")}>
                        {n > 0 ? chosen.length > 1 ? n : <Check className="h-4 w-4" /> : null}
                      </span>
                    )}
                    {busy && <span className="absolute inset-0 grid place-items-center bg-background/70 text-[13px] font-semibold">Opening…</span>}
                  </span>
                  <span className="block px-2.5 py-2">
                    <span className="block truncate text-[13px] font-medium">{f.name}</span>
                    <span className="block truncate text-[12px] text-muted-foreground">{first}</span>
                    {second && <span className="block truncate text-[12px] text-muted-foreground">{second}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {view?.nextCursor && (
          <Button variant="subtle" size="sm" disabled={loading} onClick={() => load(view.nextCursor!)}>
            {loading ? "Loading…" : "Load more"}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
