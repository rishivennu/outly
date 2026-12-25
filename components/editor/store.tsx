"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { docDurationUs, docMediaIds, US, type ProjectDoc } from "@/lib/editor/doc-core";
import * as H from "@/lib/editor/history-core";
import type { EditorFile, ProjectDetail, ProjectView } from "@/lib/editor/projects";
import { allClips, snapDoc, type Result } from "@/lib/editor/timeline-core";
import type { LibraryFile } from "@/lib/media/library-core";
import { mediaPreviewBase } from "@/lib/media/preview-core";
import { Clock } from "./clock";
import { dropLocal, loadLocal, saveLocal, type LocalCopy } from "./local-store";

/**
 * R1563: one open project. The timeline with its undo history, what is selected, the playhead, the files it uses
 * and the saving: a change is kept on this device at once (IndexedDB), sent to the server about a second and a half
 * after the last one with the revision it started from, and never written over someone else's newer timeline: when
 * the server says the project moved on (409 STALE_REVISION) the screen asks which one to keep.
 */

/** How long after the last change the save goes out. */
export const SAVE_MS = 1500;
const LOCAL_MS = 300;
const RETRY_MS = 8000;

export type SaveState = "saved" | "saving" | "offline" | "retrying" | "conflict" | "failed";

/** What the media pipeline (GET /api/editor/media/[id]) knows about a file, when it exists: lighter files to edit with. */
export type MediaInfo = {
  proxyUrl: string | null;
  stripUrl: string | null;
  /** The thumbnail sheet: `frames` pictures in a grid of cols x rows, one every `every` seconds of the file. */
  strip: { cols: number; rows: number; frames: number; every: number; /** One picture's size in the sheet, when the pipeline says. */ w?: number; h?: number } | null;
  waveformUrl: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
};

export type ApplyOpts = {
  /** Changes with the same name close together are one undo step (a slider, typing). */
  merge?: string;
  /** Keep joining that step until `seal()` however long it takes (a drag). */
  hold?: boolean;
  /** Select the clips the change made or moved. */
  select?: boolean;
  /** Say nothing when the change is refused (a drag tries many times a second). */
  quiet?: boolean;
};

export type Ed = {
  id: string;
  doc: ProjectDoc;
  /** The timeline as it is this instant, also between two paints (a drag changes it many times a frame). */
  peek: () => ProjectDoc;
  clock: Clock;
  files: ReadonlyMap<string, EditorFile>;
  info: ReadonlyMap<string, MediaInfo>;
  sel: readonly string[];
  select: (ids: readonly string[], o?: { toggle?: boolean }) => void;
  apply: (r: Result | ProjectDoc, label: string, o?: ApplyOpts) => boolean;
  seal: () => void;
  /** R1580: back to a timeline that was on screen earlier (from `peek()`), dropping the steps since: a tool's Cancel. */
  rewind: (doc: ProjectDoc) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  snap: boolean;
  setSnap: (v: boolean) => void;
  save: SaveState;
  revision: number;
  /** The revision the server holds for this tab this instant (after an awaited save, before the next paint). */
  rev: () => number;
  editedAt: string;
  /** Set while the server holds a newer timeline than the one this tab started from. */
  conflict: boolean;
  resolve: (keep: "mine" | "theirs") => Promise<void>;
  /** A copy on this device that is newer than the server's, waiting for a yes or no. */
  offer: (LocalCopy & { behind: boolean }) | null;
  answerOffer: (restore: boolean) => void;
  retry: () => void;
  /** Saves now. True when the server has exactly what is on screen. */
  ensureSaved: () => Promise<boolean>;
  reload: () => Promise<void>;
  addFile: (f: EditorFile) => void;
  /** A file's length in microseconds, or null when it is not known. */
  sourceUs: (mediaId: string) => number | null;
  notify: (text: string, tone?: "ok" | "error" | "info") => void;
};

const Ctx = createContext<Ed | null>(null);
export const EdProvider = Ctx.Provider;
export function useEd(): Ed {
  const ed = useContext(Ctx);
  if (!ed) throw new Error("useEd outside the Editor");
  return ed;
}

/** A library file as the Editor keeps it. Its address is the library's own preview path. */
export function fileFromLibrary(f: LibraryFile): EditorFile | null {
  if (f.kind !== "video" && f.kind !== "image") return null;
  return { id: f.id, name: f.name, kind: f.kind, duration: f.duration, width: f.width, height: f.height, url: mediaPreviewBase(f.id), thumbnailUrl: f.thumbnailUrl };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

function readInfo(raw: unknown): { info: MediaInfo; pending: boolean } | null {
  const outer = raw as { media?: unknown } | null;
  const m = (outer?.media ?? raw) as Record<string, unknown> | null;
  if (!m || typeof m !== "object") return null;
  const s = m.strip as Record<string, unknown> | null | undefined;
  const strip = s && num(s.cols) && num(s.rows) && num(s.frames) && num(s.every) ? { cols: s.cols as number, rows: s.rows as number, frames: s.frames as number, every: s.every as number, w: num(s.w) ?? undefined, h: num(s.h) ?? undefined } : null;
  const info: MediaInfo = { proxyUrl: str(m.proxyUrl), stripUrl: strip ? str(m.stripUrl) : null, strip, waveformUrl: str(m.waveformUrl), width: num(m.width), height: num(m.height), duration: num(m.duration) };
  return { info, pending: m.status === "queued" || m.status === "running" };
}

export function useProjectStore(initial: ProjectDetail, notify: Ed["notify"]): Ed {
  const id = initial.id;
  const url = `/api/editor/projects/${encodeURIComponent(id)}`;
  const first = useMemo(() => snapDoc(initial.doc), [initial.doc]);
  const [hist, setHist] = useState(() => H.startHistory(first));
  const histRef = useRef(hist);
  const savedRef = useRef<ProjectDoc>(first);
  const revRef = useRef(initial.revision);
  const [revision, setRevision] = useState(initial.revision);
  const [editedAt, setEditedAt] = useState(initial.editedAt);
  const [save, setSave] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState(false);
  const conflictRef = useRef<{ revision: number | null } | null>(null);
  const [offer, setOffer] = useState<Ed["offer"]>(null);
  const [files, setFiles] = useState<ReadonlyMap<string, EditorFile>>(() => new Map(initial.files.map((f) => [f.id, f])));
  const [info, setInfo] = useState<ReadonlyMap<string, MediaInfo>>(() => new Map());
  const [selRaw, setSel] = useState<readonly string[]>([]);
  const [snap, setSnap] = useState(true);
  const clock = useMemo(() => new Clock(), []);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const localTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const busy = useRef<Promise<boolean> | null>(null);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  /** Counts the saves sent, so a reload can tell one went out while it was reading. */
  const sent = useRef(0);
  /** False once the screen is gone: a save still goes out, a failed one is not tried again. */
  const alive = useRef(true);

  const doc = hist.doc;
  useEffect(() => clock.setDur(docDurationUs(doc)), [clock, doc]);
  useEffect(() => () => clock.dispose(), [clock]);

  const dirty = () => histRef.current.doc !== savedRef.current;

  /** After any change to the timeline: keep it here, then plan the save. */
  const touch = useCallback(() => {
    clearTimeout(localTimer.current);
    localTimer.current = setTimeout(() => void saveLocal({ id, doc: histRef.current.doc, revision: revRef.current, at: Date.now(), dirty: dirty() }), LOCAL_MS);
    clearTimeout(timer.current);
    if (conflictRef.current) return;
    if (!dirty()) return setSave("saved");
    setSave((s) => (s === "offline" || s === "retrying" ? s : "saving"));
    timer.current = setTimeout(() => void flushRef.current(), SAVE_MS);
  }, [id]);

  const put = useCallback(
    (h: H.History) => {
      if (h === histRef.current) return;
      const moved = h.doc !== histRef.current.doc;
      histRef.current = h;
      setHist(h);
      if (moved) touch();
    },
    [touch],
  );

  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    while (busy.current) await busy.current;
    if (conflictRef.current) return false;
    const sending = histRef.current.doc;
    if (sending === savedRef.current) {
      setSave("saved");
      return true;
    }
    setSave("saving");
    sent.current++;
    const run = (async () => {
      try {
        const r = await api<{ project: ProjectView }>(url, { method: "PATCH", json: { doc: sending, revision: revRef.current }, upsell: false });
        revRef.current = r.project.revision;
        savedRef.current = sending;
        setRevision(r.project.revision);
        setEditedAt(r.project.editedAt);
        void saveLocal({ id, doc: sending, revision: r.project.revision, at: Date.now(), dirty: false });
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.code === "STALE_REVISION") {
          const theirs = e.data?.revision;
          conflictRef.current = { revision: typeof theirs === "number" ? theirs : null };
          setConflict(true);
          setSave("conflict");
        } else if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) {
          // The server read the timeline and said no (a file that left the library, a project that is too large).
          setSave("failed");
          notifyRef.current(`${e.message} Your changes are kept on this device.`, "error");
        } else {
          const offline = !(e instanceof ApiError);
          setSave(offline ? "offline" : "retrying");
          if (alive.current) timer.current = setTimeout(() => void flushRef.current(), RETRY_MS);
        }
        return false;
      }
    })();
    busy.current = run;
    const ok = await run;
    busy.current = null;
    if (!ok) return false;
    if (dirty()) {
      touch();
      return false;
    }
    setSave("saved");
    return true;
  }, [id, url, touch]);
  flushRef.current = flush;

  const apply = useCallback<Ed["apply"]>(
    (r, label, o = {}) => {
      const next = "ok" in r ? (r.ok ? r.doc : null) : r;
      if (!next) {
        if (!o.quiet && "ok" in r && !r.ok) notifyRef.current(r.error, "error");
        return false;
      }
      const h = histRef.current;
      const at = o.merge && o.hold && h.open?.merge === o.merge ? h.open.at : Date.now();
      put(H.commit(h, next, label, { merge: o.merge, at }));
      if (o.select && "ok" in r && r.ok) setSel(r.ids);
      return true;
    },
    [put],
  );

  const seal = useCallback(() => put(H.seal(histRef.current)), [put]);
  const peek = useCallback(() => histRef.current.doc, []);
  const rev = useCallback(() => revRef.current, []);
  const rewind = useCallback((d: ProjectDoc) => put(H.rewind(histRef.current, d)), [put]);
  const undo = useCallback(() => put(H.undo(histRef.current)), [put]);
  const redo = useCallback(() => put(H.redo(histRef.current)), [put]);

  const select = useCallback<Ed["select"]>((ids, o) => {
    setSel((old) => {
      if (!o?.toggle) return ids;
      const out = new Set(old);
      for (const x of ids) {
        if (out.has(x)) out.delete(x);
        else out.add(x);
      }
      return [...out];
    });
  }, []);

  /** The server's copy becomes the one on screen (theirs was chosen, or an older version was restored). */
  const reload = useCallback(async () => {
    // A save on its way would land after the load and put the old timeline back: let it finish, then read. One
    // that went out while this was reading means what was read is already old, so read again.
    let r: { project: ProjectDetail };
    for (;;) {
      clearTimeout(timer.current);
      while (busy.current) await busy.current;
      const before = sent.current;
      r = await api<{ project: ProjectDetail }>(url);
      if (!busy.current && before === sent.current) break;
    }
    const fresh = snapDoc(r.project.doc);
    clearTimeout(timer.current);
    conflictRef.current = null;
    setConflict(false);
    savedRef.current = fresh;
    revRef.current = r.project.revision;
    const h = H.startHistory(fresh);
    histRef.current = h;
    setHist(h);
    setRevision(r.project.revision);
    setEditedAt(r.project.editedAt);
    setFiles((old) => new Map([...old, ...r.project.files.map((f) => [f.id, f] as const)]));
    setSave("saved");
    void dropLocal(id);
  }, [id, url]);

  const resolve = useCallback<Ed["resolve"]>(
    async (keep) => {
      try {
        if (keep === "theirs") return await reload();
        // Mine goes on top of theirs: saved from the revision the server holds now, so nothing is written blind.
        const known = conflictRef.current?.revision;
        revRef.current = known ?? (await api<{ project: ProjectView }>(url)).project.revision;
        conflictRef.current = null;
        setConflict(false);
        await flush();
      } catch (e) {
        notifyRef.current(e instanceof Error ? e.message : "Something went wrong. Try again.", "error");
      }
    },
    [flush, reload, url],
  );

  const retry = useCallback(() => void flush(), [flush]);
  const ensureSaved = flush;

  /* A copy on this device that the server never got: offer it once, when the project opens. */
  useEffect(() => {
    let live = true;
    void loadLocal(id).then((c) => {
      if (!live || !c) return;
      const newer = c.dirty && c.at > Date.parse(initial.editedAt) && JSON.stringify(c.doc) !== JSON.stringify(initial.doc);
      if (newer) setOffer({ ...c, behind: c.revision < initial.revision });
      else void dropLocal(id);
    });
    return () => {
      live = false;
    };
    // Only when the project opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const offerRef = useRef(offer);
  offerRef.current = offer;
  const answerOffer = useCallback<Ed["answerOffer"]>(
    (restore) => {
      const c = offerRef.current;
      if (!c) return;
      offerRef.current = null;
      setOffer(null);
      // One undo step on top of what the server has, so Undo brings that back.
      if (restore) put(H.commit(histRef.current, snapDoc(c.doc), "Restore unsaved changes"));
      else void dropLocal(id);
    },
    [id, put],
  );

  /* Leaving, sleeping, coming back online. */
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => {
      if (!dirty()) return;
      void flushRef.current();
      e.preventDefault();
    };
    const hide = () => {
      if (document.visibilityState === "hidden" && dirty()) void flushRef.current();
    };
    const online = () => {
      if (dirty()) void flushRef.current();
    };
    alive.current = true;
    window.addEventListener("beforeunload", leave);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("beforeunload", leave);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", hide);
      clearTimeout(timer.current);
      clearTimeout(localTimer.current);
      alive.current = false;
      // Leaving for another page inside the app fires neither event above: what is not saved yet goes out now,
      // and stays on this device in case it does not arrive.
      if (dirty()) {
        void saveLocal({ id, doc: histRef.current.doc, revision: revRef.current, at: Date.now(), dirty: true });
        void flushRef.current();
      }
    };
  }, []);

  /* Lighter files to edit with, when the media pipeline has them. A missing route or file is simply "none". */
  const asked = useRef(new Set<string>());
  const mediaKey = docMediaIds(doc).join(",");
  useEffect(() => {
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const ask = async (mediaId: string, tries: number) => {
      try {
        const res = await fetch(`/api/editor/media/${encodeURIComponent(mediaId)}`, { credentials: "same-origin" });
        const got = res.ok ? readInfo(await res.json().catch(() => null)) : null;
        if (!live || !got) return;
        setInfo((old) => new Map(old).set(mediaId, got.info));
        if (got.pending && tries < 24) timers.push(setTimeout(() => void ask(mediaId, tries + 1), 5000));
      } catch {
        // No pipeline, or no network: the file's own address is used.
      }
    };
    for (const mediaId of mediaKey ? mediaKey.split(",") : []) {
      if (asked.current.has(mediaId)) continue;
      asked.current.add(mediaId);
      void ask(mediaId, 0);
    }
    return () => {
      live = false;
      for (const t of timers) clearTimeout(t);
    };
  }, [mediaKey]);

  const addFile = useCallback<Ed["addFile"]>((f) => setFiles((old) => (old.has(f.id) ? old : new Map(old).set(f.id, f))), []);
  const sourceUs = useCallback<Ed["sourceUs"]>(
    (mediaId) => {
      const s = info.get(mediaId)?.duration ?? files.get(mediaId)?.duration ?? null;
      return s && s > 0 ? Math.round(s * US) : null;
    },
    [files, info],
  );

  const sel = useMemo(() => {
    if (!selRaw.length) return selRaw;
    const have = new Set(allClips(doc).map((c) => c.id));
    const kept = selRaw.filter((x) => have.has(x));
    return kept.length === selRaw.length ? selRaw : kept;
  }, [doc, selRaw]);

  return {
    id,
    doc,
    peek,
    clock,
    files,
    info,
    sel,
    select,
    apply,
    seal,
    rewind,
    undo,
    redo,
    canUndo: H.canUndo(hist),
    canRedo: H.canRedo(hist),
    undoLabel: H.undoLabel(hist),
    redoLabel: H.redoLabel(hist),
    snap,
    setSnap,
    save,
    revision,
    rev,
    editedAt,
    conflict,
    resolve,
    offer,
    answerOffer,
    retry,
    ensureSaved,
    reload,
    addFile,
    sourceUs,
    notify,
  };
}
