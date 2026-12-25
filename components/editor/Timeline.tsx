"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Copy, Crosshair, Flag, Magnet, Maximize2, Scissors, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { PopMenu, type PopMenuItem } from "@/components/shared/PopMenu";
import { TRACK_HOLDS, US, docDurationUs, type Clip, type ClipKind, type Track } from "@/lib/editor/doc-core";
import { addFileClip, addTrack, findClip, frameUs, moveClip, shiftClips, snapSpan, snapTargets, snapTime, toFrame, trackLabel, trimEnd, trimStart } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { DRAG_MEDIA, deleteSelected, duplicateSelected, markerAtPlayhead, splitAtPlayhead } from "./actions";
import { ClipView, ROW_H, TrackHead, type ClipDown } from "./TimelineParts";
import { useCutMarks } from "./smart-store";
import { useEd } from "./store";
import { rulerLabel, rulerStep } from "./view-core";

/**
 * R1563: the timeline. Pictures stack as they are drawn (the top row is in front), sound sits under them. Drag a
 * clip to move it (onto another track of its kind too), drag an edge to trim; edges stick to other clips, the
 * playhead, the markers and the start while Snap is on (hold Alt to place freely). Click or drag the ruler to
 * move the playhead. On a phone a tap selects a clip, then it drags and its edges grow to finger size; a swipe
 * anywhere else scrolls.
 *
 * R1578: the section is its own stacking layer (isolate). The ruler, the playhead and the snap line stack inside it,
 * so none of them can ever paint over the preview, the header or a panel, whatever scrolls.
 *
 * R1580: "Centre" keeps the playhead in the middle and moves the timeline under it (on by default with a finger for
 * a pointer, as phone editors do). Room as wide as half the view sits before 0 and after the end, so the first and
 * the last frame can reach the middle too; a swipe scrolls the timeline and the playhead reads the moment under it.
 * Clip times are unchanged by it: the room is a spacer before the ruler and each track, not an offset in the clips.
 */

const CENTRE_KEY = "outlly.editor.centre";

const PPS_MIN = 2;
const PPS_MAX = 480;
const RULER_H = 28;
const SNAP_PX = 8;
const BTN = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-semibold text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 aria-pressed:bg-secondary aria-pressed:text-foreground touch:h-11 touch:px-3";

type Drag = { id: string; ids: string[]; mode: "move" | "start" | "end"; kind: ClipKind; x0: number; y0: number; scroll0: number; start: number; dur: number; moved: boolean; collapse: boolean };

const clampPps = (n: number) => Math.min(PPS_MAX, Math.max(PPS_MIN, n));

export function Timeline({ className }: { className?: string }) {
  const ed = useEd();
  // R1567: the quiet parts Smart tools found, shaded on their clip until they are cut or cleared.
  const cutMarks = useCutMarks(ed.id);
  const edRef = useRef(ed);
  edRef.current = ed;
  const scroller = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const lanes = useRef(new Map<string, HTMLDivElement>());
  const drag = useRef<Drag | null>(null);
  const lastPointer = useRef("mouse");
  const anchor = useRef<{ sec: number; off: number } | null>(null);
  const fitted = useRef(false);
  const [pps, setPps] = useState(60);
  const ppsRef = useRef(pps);
  ppsRef.current = pps;
  const [viewW, setViewW] = useState(0);
  // The scroller's width, kept by its ResizeObserver, so the playhead never asks the layout for it on a frame.
  const widthRef = useRef(0);
  // Where it is scrolled to, kept by its scroll event (the layout is fresh then anyway). The playhead moves on every
  // frame, after the picture and the time have changed the page, so reading scrollLeft there forced a layout each time.
  const leftRef = useRef(0);
  const [view, setView] = useState({ left: -256, width: 2048 });
  const [snapAt, setSnapAt] = useState<number | null>(null);
  // R1580: the playhead in the middle. Null until asked: then it follows the pointer (a finger: on).
  const [centre, setCentre] = useState<boolean | null>(null);
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    setCoarse(window.matchMedia?.("(pointer: coarse)").matches ?? false);
    try {
      const v = localStorage.getItem(CENTRE_KEY);
      if (v === "1" || v === "0") setCentre(v === "1");
    } catch {
      // No storage (a private window): the default stands.
    }
  }, []);
  const fixed = centre ?? coarse;
  const fixedRef = useRef(fixed);
  fixedRef.current = fixed;
  // While a finger, the wheel or the scroll bar moves the timeline (and its fling after), not the playhead's own scrolling.
  const userScroll = useRef(false);
  const touching = useRef(false);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const doc = ed.doc;
  const fps = doc.canvas.fps;
  const dur = docDurationUs(doc);
  const compact = viewW > 0 && viewW < 640;
  const headW = compact ? 48 : 172;
  const headRef = useRef(headW);
  headRef.current = headW;
  // R1580: the room before 0 and after the end that lets any moment reach the middle. In Centre the lanes end with the
  // project, so the timeline can't be swiped past its last frame (the room after it is the pad).
  const pad = fixed ? Math.max(0, Math.round((viewW - headW) / 2)) : 0;
  const contentW = fixed ? Math.max(1, (dur / US) * pps) : Math.max(viewW - headW, (dur / US) * pps + Math.max(240, viewW * 0.5));
  const padRef = useRef(pad);
  padRef.current = pad;

  /** Pictures top-down as they are stacked (the last track is in front), then the sound tracks. */
  const rows = useMemo(() => [...doc.tracks.filter((t) => t.kind !== "audio").reverse(), ...doc.tracks.filter((t) => t.kind === "audio")], [doc.tracks]);

  const syncView = useCallback(() => {
    const sc = scroller.current;
    if (!sc) return;
    const left = Math.floor((sc.scrollLeft - padRef.current) / 256) * 256 - 256;
    const width = Math.ceil(sc.clientWidth / 256) * 256 + 768;
    setView((old) => (old.left === left && old.width === width ? old : { left, width }));
  }, []);

  /** Puts the playhead line where the clock is, without React. While playing the view follows it. */
  const place = useCallback(() => {
    const el = head.current;
    const sc = scroller.current;
    if (!el || !sc) return;
    const c = edRef.current.clock;
    const x = (c.t / US) * ppsRef.current;
    const room = (widthRef.current || sc.clientWidth) - headRef.current;
    const left = leftRef.current;
    if (fixedRef.current) {
      // R1580: the playhead stays in the middle and the timeline moves under it, unless a finger is moving it.
      if (!drag.current && !userScroll.current && Math.abs(x - left) > 0.5) sc.scrollLeft = leftRef.current = x;
    } else if (c.playing && !drag.current && (x < left || x > left + room - 24)) sc.scrollLeft = leftRef.current = Math.max(0, x - 40);
    // The content runs well past the end, so these jumps are never clamped; the scroll event that follows confirms them.
    el.style.transform = `translateX(${x}px)`;
    el.style.visibility = x + padRef.current < leftRef.current - 1 ? "hidden" : "visible";
  }, []);

  useEffect(() => ed.clock.on(place), [ed.clock, place]);

  /** R1580: a swipe is over. In Centre the timeline settles back under the playhead (a fling can't leave it off the end). */
  const endScroll = () => {
    userScroll.current = false;
    if (fixedRef.current) place();
  };

  /** R1580: in Centre, the moment under the middle after the user scrolled is the playhead. */
  const fromScroll = (v: number) => {
    if (!userScroll.current) return;
    clearTimeout(idle.current);
    if (!touching.current) idle.current = setTimeout(endScroll, 160);
    const E = edRef.current;
    E.clock.pause();
    E.clock.seek(toFrame(Math.max(0, (v / ppsRef.current) * US), E.peek().canvas.fps));
  };

  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const read = () => {
      widthRef.current = sc.clientWidth;
      leftRef.current = sc.scrollLeft;
      setViewW(widthRef.current);
      syncView();
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(sc);
    // Ctrl or Cmd + wheel zooms the timeline instead of the page.
    const settle = () => {
      clearTimeout(idle.current);
      idle.current = setTimeout(endScroll, 160);
    };
    const byHand = (on: boolean) => {
      touching.current = on;
      if (on) {
        clearTimeout(idle.current);
        userScroll.current = true;
      } else settle();
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) {
        userScroll.current = true;
        return settle();
      }
      e.preventDefault();
      zoomTo(ppsRef.current * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    };
    sc.addEventListener("wheel", wheel, { passive: false });
    // R1579: two fingers zoom it, holding still the moment that was between them when they landed (touch events,
    // not pointer events: the browser cancels a pointer as soon as it starts to scroll). Not while a clip is dragged.
    let pinch: { d0: number; pps0: number; sec: number } | null = null;
    let frame = 0;
    const apart = (t: TouchList) => Math.max(24, Math.abs(t[0]!.clientX - t[1]!.clientX));
    const mid = (t: TouchList) => Math.max(0, (t[0]!.clientX + t[1]!.clientX) / 2 - sc.getBoundingClientRect().left - headRef.current);
    const tStart = (e: TouchEvent) => {
      byHand(true);
      if (e.touches.length !== 2 || drag.current) return;
      // In Centre the zoom holds the playhead in the middle; else the moment between the fingers.
      pinch = { d0: apart(e.touches), pps0: ppsRef.current, sec: fixedRef.current ? edRef.current.clock.t / US : (sc.scrollLeft + mid(e.touches)) / ppsRef.current };
    };
    const tMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2 || drag.current) return;
      if (e.cancelable) e.preventDefault();
      const to = clampPps((pinch.pps0 * apart(e.touches)) / pinch.d0);
      const off = fixedRef.current ? padRef.current : mid(e.touches);
      const sec = pinch.sec;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (to === ppsRef.current) return;
        anchor.current = { sec, off };
        setPps(to);
      });
    };
    const tEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
      if (!e.touches.length) byHand(false);
    };
    // The scroll bar, dragged with a mouse.
    const pDown = (e: PointerEvent) => {
      if (e.target === sc && e.pointerType === "mouse") byHand(true);
    };
    const pUp = () => {
      if (touching.current) byHand(false);
    };
    sc.addEventListener("pointerdown", pDown);
    window.addEventListener("pointerup", pUp);
    sc.addEventListener("touchstart", tStart, { passive: true });
    sc.addEventListener("touchmove", tMove, { passive: false });
    sc.addEventListener("touchend", tEnd);
    sc.addEventListener("touchcancel", tEnd);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      sc.removeEventListener("wheel", wheel);
      sc.removeEventListener("touchstart", tStart);
      sc.removeEventListener("touchmove", tMove);
      sc.removeEventListener("touchend", tEnd);
      sc.removeEventListener("touchcancel", tEnd);
      sc.removeEventListener("pointerdown", pDown);
      window.removeEventListener("pointerup", pUp);
      clearTimeout(idle.current);
    };
    // zoomTo reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncView]);

  /** A new zoom that keeps the playhead (or, when it is off screen, the left edge) where it is. */
  function zoomTo(next: number) {
    const sc = scroller.current;
    const to = clampPps(next);
    if (!sc || to === ppsRef.current) return;
    const old = ppsRef.current;
    const x = (edRef.current.clock.t / US) * old;
    const seen = x >= sc.scrollLeft && x <= sc.scrollLeft + sc.clientWidth - headRef.current;
    if (fixedRef.current) anchor.current = { sec: x / old, off: padRef.current };
    else anchor.current = seen ? { sec: x / old, off: x - sc.scrollLeft } : { sec: sc.scrollLeft / old, off: 0 };
    setPps(to);
  }

  const fit = useCallback(() => {
    const sc = scroller.current;
    if (!sc) return;
    const room = sc.clientWidth - headRef.current - 48;
    anchor.current = { sec: 0, off: 0 };
    setPps(clampPps(room / Math.max(1, docDurationUs(edRef.current.peek()) / US)));
  }, []);

  useLayoutEffect(() => {
    const sc = scroller.current;
    if (sc && anchor.current) {
      sc.scrollLeft = Math.max(0, padRef.current + anchor.current.sec * pps - anchor.current.off);
      anchor.current = null;
    }
    // A zoom changes the content's width, which may clamp the scroll; this runs once per zoom, never on a frame.
    if (sc) leftRef.current = sc.scrollLeft;
    place();
    syncView();
  }, [pps, headW, pad, place, syncView]);

  // The first time the room is known, the whole timeline is shown (but never so tight that a clip is a sliver).
  useEffect(() => {
    if (fitted.current || !viewW) return;
    fitted.current = true;
    const room = viewW - headW - 48;
    const secs = Math.max(8, dur / US);
    setPps(clampPps(Math.max(12, Math.min(140, room / secs))));
    // Once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewW]);

  /* ------------------------------------------------------------------ the playhead */

  const seekTo = (clientX: number) => {
    const r = ruler.current?.getBoundingClientRect();
    if (!r) return;
    const e = edRef.current;
    const d = e.peek();
    let t = Math.max(0, ((clientX - r.left) / ppsRef.current) * US);
    if (e.snap) t = snapTime(t, d.markers ?? [], (6 / ppsRef.current) * US).t;
    e.clock.seek(toFrame(t, d.canvas.fps));
  };

  function scrub(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    // R1580: in Centre the ruler moves with the timeline, so a finger scrolls it and a click only jumps there.
    if (fixedRef.current) {
      if (e.pointerType !== "touch") {
        ed.clock.pause();
        seekTo(e.clientX);
      }
      return;
    }
    ed.clock.pause();
    e.currentTarget.setPointerCapture(e.pointerId);
    seekTo(e.clientX);
  }

  /** A file dragged from the Media tab lands where it is dropped: on that track when it fits there, else on one that does. */
  function dropFile(e: React.DragEvent, track: Track) {
    const raw = e.dataTransfer.getData(DRAG_MEDIA);
    const r = ruler.current?.getBoundingClientRect();
    if (!raw || !r) return;
    e.preventDefault();
    const audio = raw.startsWith("audio:");
    const file = ed.files.get(audio ? raw.slice(6) : raw);
    if (!file) return;
    const at = toFrame(Math.max(0, ((e.clientX - r.left) / pps) * US), fps);
    ed.apply(addFileClip(ed.peek(), file, { at, trackId: track.id, as: audio ? "audio" : undefined }), `Add ${file.name}`, { select: true });
  }

  /* ------------------------------------------------------------------ dragging clips */

  /** The track under the pointer, when it can hold that kind of clip and is not locked. */
  const trackUnder = (clientY: number, kind: ClipKind): string | undefined => {
    for (const [id, el] of lanes.current) {
      const r = el.getBoundingClientRect();
      if (clientY < r.top || clientY > r.bottom) continue;
      const t = edRef.current.peek().tracks.find((x) => x.id === id);
      return t && !t.locked && TRACK_HOLDS[t.kind].includes(kind) ? id : undefined;
    }
    return undefined;
  };

  const onMove = useCallback((e: PointerEvent) => {
    const d = drag.current;
    const sc = scroller.current;
    if (!d || !sc) return;
    const dx = e.clientX - d.x0 + (sc.scrollLeft - d.scroll0);
    if (!d.moved && Math.abs(dx) < 3 && Math.abs(e.clientY - d.y0) < 8) return;
    d.moved = true;
    const E = edRef.current;
    const now = E.peek();
    const zoom = ppsRef.current;
    const delta = (dx / zoom) * US;
    const thr = E.snap && !e.altKey ? (SNAP_PX / zoom) * US : 0;
    const targets = thr ? snapTargets(now, { skip: new Set(d.ids), playhead: E.clock.t }) : [];
    const o = { merge: `drag:${d.mode}:${d.id}`, hold: true, quiet: true };
    if (d.mode === "move") {
      const want = Math.max(0, d.start + delta);
      const s = thr ? snapSpan(want, d.dur, targets, thr) : { t: want, hit: null };
      setSnapAt(s.hit);
      if (d.ids.length > 1) {
        const cur = findClip(now, d.id);
        if (cur) E.apply(shiftClips(now, d.ids, s.t - cur.clip.start), "Move clips", o);
      } else E.apply(moveClip(now, d.id, { start: s.t, trackId: trackUnder(e.clientY, d.kind) }), "Move clip", o);
    } else {
      const want = Math.max(0, (d.mode === "start" ? d.start : d.start + d.dur) + delta);
      const s = thr ? snapTime(want, targets, thr) : { t: want, hit: null };
      setSnapAt(s.hit);
      E.apply(d.mode === "start" ? trimStart(now, d.id, s.t) : trimEnd(now, d.id, s.t, E.sourceUs), "Trim", o);
    }
  }, []);

  const onUp = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    setSnapAt(null);
    if (!d) return;
    if (d.moved) edRef.current.seal();
    else if (d.collapse) edRef.current.select([d.id]);
  }, [onMove]);

  useEffect(() => onUp, [onUp]);

  const onDown = useCallback<ClipDown>(
    (e, clip, track, mode) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const E = edRef.current;
      lastPointer.current = e.pointerType;
      const was = E.sel.includes(clip.id);
      const many = e.shiftKey || e.metaKey || e.ctrlKey;
      if (e.pointerType === "touch") {
        // A second finger is the pinch's, never a drag's.
        if (!e.isPrimary) return;
        // A tap selects (see onPick); only a clip that is already selected is dragged, so a swipe can scroll.
        if (!was) return;
      } else if (many) return E.select([clip.id], { toggle: true });
      else if (!was) E.select([clip.id]);
      if (track.locked) return;
      const group = mode === "move" && was && E.sel.length > 1;
      drag.current = { id: clip.id, ids: group ? [...E.sel] : [clip.id], mode, kind: clip.kind, x0: e.clientX, y0: e.clientY, scroll0: scroller.current?.scrollLeft ?? 0, start: clip.start, dur: clip.dur, moved: false, collapse: group && e.pointerType !== "touch" };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [onMove, onUp],
  );

  const onPick = useCallback((e: React.MouseEvent, clip: Clip) => {
    e.stopPropagation();
    if (lastPointer.current !== "touch") return;
    const E = edRef.current;
    if (!E.sel.includes(clip.id)) E.select([clip.id]);
  }, []);

  const onKey = useCallback((e: React.KeyboardEvent, clip: Clip) => {
    const E = edRef.current;
    if (e.key === "Enter") {
      e.preventDefault();
      return E.select([clip.id], { toggle: e.shiftKey });
    }
    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      // Alt + arrow moves the clip a frame (a second with Shift): the keyboard's way to drag.
      e.preventDefault();
      e.stopPropagation();
      const now = E.peek();
      const f = findClip(now, clip.id);
      if (!f) return;
      const step = e.shiftKey ? US : frameUs(1, now.canvas.fps);
      E.apply(moveClip(now, clip.id, { start: Math.max(0, f.clip.start + (e.key === "ArrowLeft" ? -step : step)) }), "Move clip", { merge: `nudge:${clip.id}` });
    }
  }, []);

  /* ------------------------------------------------------------------ drawing */

  const step = rulerStep(pps);
  const marks: number[] = [];
  const firstMark = Math.max(0, Math.floor(((view.left / pps) * US) / step.major));
  const lastMark = Math.ceil((((view.left + view.width) / pps) * US) / step.major);
  for (let i = firstMark; i <= lastMark && marks.length < 400; i++) marks.push(i * step.major);
  const minorPx = (step.minor / US) * pps;
  const none = ed.sel.length === 0;
  const tracksMenu: PopMenuItem[] = (["video", "text", "audio"] as const).map((k) => ({ id: k, label: `Add ${k === "audio" ? "an audio" : k === "video" ? "a video" : "a text"} track`, onSelect: () => void ed.apply(addTrack(ed.peek(), k), "Add track") }));
  const place2 = (t: Track, i: number, by: -1 | 1): number | null => {
    const other = rows[i + by];
    if (!other || (other.kind === "audio") !== (t.kind === "audio")) return null;
    return doc.tracks.findIndex((x) => x.id === other.id);
  };

  return (
    <section aria-label="Timeline" className={cn("isolate flex min-h-0 flex-col", className)}>
      <div className="flex items-center gap-0.5 overflow-x-auto px-1 pb-1" role="toolbar" aria-label="Timeline tools">
        <button type="button" className={BTN} data-testid="editor-split" title="Split at the playhead (S)" onClick={() => splitAtPlayhead(ed)}>
          <Scissors className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Split</span>
          <span className="sr-only sm:hidden">Split at the playhead</span>
        </button>
        <button type="button" className={BTN} data-testid="editor-delete" title="Delete (Del). Shift + Del also closes the gap." disabled={none} onClick={() => deleteSelected(ed)}>
          <Trash2 className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Delete</span>
          <span className="sr-only sm:hidden">Delete the selected clips</span>
        </button>
        <button type="button" className={BTN} data-testid="editor-duplicate" title="Duplicate (Ctrl + D)" disabled={none} onClick={() => duplicateSelected(ed)}>
          <Copy className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Duplicate</span>
          <span className="sr-only sm:hidden">Duplicate the selected clips</span>
        </button>
        <button type="button" className={BTN} data-testid="editor-marker" title="Marker at the playhead (M)" onClick={() => markerAtPlayhead(ed)}>
          <Flag className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Marker</span>
          <span className="sr-only sm:hidden">Add or remove a marker at the playhead</span>
        </button>
        <button type="button" className={BTN} data-testid="editor-snap" aria-pressed={ed.snap} title="Clips stick to edges, markers and the playhead" onClick={() => ed.setSnap(!ed.snap)}>
          <Magnet className="h-4 w-4" aria-hidden />
          <span>Snap</span>
        </button>
        <button
          type="button"
          className={BTN}
          data-testid="editor-centre"
          aria-pressed={fixed}
          title="Keep the playhead in the middle and move the timeline under it"
          onClick={() => {
            const next = !fixed;
            setCentre(next);
            try {
              localStorage.setItem(CENTRE_KEY, next ? "1" : "0");
            } catch {
              // Kept for this visit only.
            }
          }}
        >
          <Crosshair className="h-4 w-4" aria-hidden />
          <span>Centre</span>
        </button>
        <span className="flex-1" />
        <button type="button" className={BTN} data-testid="editor-zoom-out" aria-label="Zoom the timeline out" disabled={pps <= PPS_MIN} onClick={() => zoomTo(pps / 1.5)}>
          <ZoomOut className="h-4 w-4" aria-hidden />
        </button>
        <input type="range" aria-label="Timeline zoom" min={0} max={100} step={1} value={Math.round((Math.log(pps / PPS_MIN) / Math.log(PPS_MAX / PPS_MIN)) * 100)} onChange={(e) => zoomTo(PPS_MIN * Math.pow(PPS_MAX / PPS_MIN, Number(e.target.value) / 100))} className="hidden w-28 accent-[hsl(var(--lime))] md:block" />
        <button type="button" className={BTN} data-testid="editor-zoom-in" aria-label="Zoom the timeline in" disabled={pps >= PPS_MAX} onClick={() => zoomTo(pps * 1.5)}>
          <ZoomIn className="h-4 w-4" aria-hidden />
        </button>
        <button type="button" className={BTN} data-testid="editor-zoom-fit" aria-label="Show the whole timeline" onClick={fit}>
          <Maximize2 className="h-4 w-4" aria-hidden />
        </button>
        <PopMenu label="Add a track" items={tracksMenu} className="h-9 w-9 touch:h-11 touch:w-11" />
      </div>
      <div
        ref={scroller}
        data-lenis-prevent
        data-testid="editor-timeline"
        className="relative min-h-0 flex-1 select-none overflow-auto overscroll-contain rounded-2xl bg-card hairline"
        onScroll={(e) => {
          if (fixedRef.current) fromScroll(e.currentTarget.scrollLeft);
          leftRef.current = e.currentTarget.scrollLeft;
          syncView();
          place();
        }}
      >
        <div className="relative" style={{ width: headW + pad + contentW + pad, minHeight: "100%" }} data-centre={fixed || undefined}>
          <div className="sticky top-0 z-20 flex bg-card" style={{ height: RULER_H }}>
            <div className="sticky left-0 z-30 shrink-0 border-b border-r border-border/60 bg-card" style={{ width: headW }} />
            {pad > 0 && <div aria-hidden className="shrink-0 border-b border-border/60" style={{ width: pad }} />}
            <div ref={ruler} aria-hidden data-testid="editor-ruler" className={cn("relative shrink-0 cursor-col-resize select-none border-b border-border/60", fixed ? "touch-pan-x" : "touch-none")} style={{ width: contentW, backgroundImage: minorPx >= 4 ? `repeating-linear-gradient(to right, hsl(var(--border)) 0 1px, transparent 1px ${minorPx}px)` : undefined, backgroundSize: `auto 6px`, backgroundRepeat: "repeat-x", backgroundPosition: "left bottom" }} onPointerDown={scrub} onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && seekTo(e.clientX)}>
              {marks.map((m) => (
                <span key={m} className="pointer-events-none absolute bottom-0 top-0 border-l border-border pl-1 text-[10.5px] leading-[18px] text-muted-foreground tabular-nums" style={{ left: (m / US) * pps }}>
                  {rulerLabel(m, step.major)}
                </span>
              ))}
              {(doc.markers ?? []).map((m) => (
                <span key={m} data-testid="editor-marker-flag" aria-hidden className="pointer-events-none absolute bottom-0 h-2.5 w-2.5 -translate-x-1/2 rotate-45 rounded-[2px] bg-[hsl(var(--foreground))]" style={{ left: (m / US) * pps }} />
              ))}
            </div>
          </div>
          {rows.map((t, i) => (
            <div key={t.id} data-testid={`track-${t.id}`} data-kind={t.kind} role="group" aria-label={`${trackLabel(doc, t)}${t.locked ? ", locked" : ""}${t.muted ? ", muted" : ""}${t.hidden ? ", hidden" : ""}`} className="flex border-b border-border/40" style={{ height: ROW_H[t.kind] }}>
              <TrackHead ed={ed} doc={doc} track={t} width={headW} compact={compact} up={place2(t, i, -1)} down={place2(t, i, 1)} />
              {pad > 0 && <div aria-hidden className="shrink-0" style={{ width: pad }} onClick={() => ed.select([])} />}
              <div
                ref={(el) => {
                  if (el) lanes.current.set(t.id, el);
                  else lanes.current.delete(t.id);
                }}
                className={cn("relative shrink-0", t.locked && "bg-[repeating-linear-gradient(135deg,transparent_0_8px,hsl(var(--foreground)/0.05)_8px_16px)]")}
                style={{ width: contentW }}
                onDragOver={(e) => e.dataTransfer.types.includes(DRAG_MEDIA) && e.preventDefault()}
                onDrop={(e) => dropFile(e, t)}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  ed.select([]);
                  // In Centre a tap on an empty spot only lets go of the selection; the swipe moves the playhead.
                  if (!fixed) seekTo(e.clientX);
                }}
              >
                {t.clips.map((c) => {
                  const x = (c.start / US) * pps;
                  if (x > view.left + view.width || x + (c.dur / US) * pps < view.left) return null;
                  const file = c.mediaId ? ed.files.get(c.mediaId) : undefined;
                  return <ClipView key={c.id} clip={c} track={t} pps={pps} selected={ed.sel.includes(c.id)} viewFrom={view.left} viewTo={view.left + view.width} file={file} info={c.mediaId ? ed.info.get(c.mediaId) : undefined} missing={!!c.mediaId && !file} onDown={onDown} onPick={onPick} onKey={onKey} />;
                })}
                {cutMarks(t).map((r) => (
                  <div key={`cut-${r.start}`} aria-hidden data-testid="editor-cut-mark" className="pointer-events-none absolute inset-y-[3px] z-10 rounded-[3px] border-x-2 border-destructive bg-[repeating-linear-gradient(135deg,hsl(var(--destructive)/0.7)_0_3px,hsl(var(--background)/0.55)_3px_7px)]" style={{ left: (r.start / US) * pps, width: Math.max(2, ((r.end - r.start) / US) * pps) }} />
                ))}
              </div>
            </div>
          ))}
          {snapAt !== null && <div aria-hidden className="pointer-events-none absolute bottom-0 top-0 z-[24] w-px bg-[hsl(var(--foreground))]" style={{ left: headW + pad + (snapAt / US) * pps }} />}
          <div ref={head} aria-hidden data-testid="editor-playhead" className="pointer-events-none absolute bottom-0 top-0 z-[25] w-0" style={{ left: headW + pad }}>
            <span className="absolute -left-px top-0 h-full w-0.5 bg-lime" />
            <span className="absolute -left-[6px] top-0 h-3 w-3 rounded-b-[4px] bg-lime" />
          </div>
        </div>
      </div>
    </section>
  );
}
