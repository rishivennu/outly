"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize, Minimize, Pause, Play, Scan, SkipBack, StepBack, StepForward } from "lucide-react";
import { PopMenu, type PopMenuItem } from "@/components/shared/PopMenu";
import { IDENTITY, docDurationUs } from "@/lib/editor/doc-core";
import { keyedAt } from "@/lib/editor/frame-core";
import { DropMeter, previewShort } from "@/lib/editor/preview-core";
import { findClip, frameOf, frameUs, setKey, updateClip } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { useClockState, usePlayhead } from "./clock";
import { lowerPreview, useDeviceTier, usePreviewQuality } from "./device";
import { Player, TURN_GAP } from "./player";
import { useEd } from "./store";
import { frameWords, ratio, safeAreasFor, shortTime, type SafeArea } from "./view-core";

/**
 * R1563: the picture. A canvas the size the device can keep smooth (360, 540 or 720 on its short side), fitted to
 * the room it has. Click a clip in the picture to select it, drag it to move it, drag a corner to resize it; it
 * sticks to the centre lines when it comes close. Under it: play, frame steps, the time, and the safe-area guides.
 *
 * R1578: its own stacking layer (isolate), like the timeline, and the guides are a small menu instead of a wide list,
 * so the controls stay one row on a 360px phone.
 *
 * R1579: the round knob above what is selected turns it (it sticks to every 45 degrees; hold Alt to turn freely).
 * On a touch screen two fingers move, resize and turn it at once. The last button shows the picture on the whole
 * screen (the browser's full screen, or the whole page where a browser has none, as on an iPhone).
 */

const ICON_BTN = "grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 touch:h-11 touch:w-11";

type Drag = { id: string; mode: "move" | "scale" | "turn"; x0: number; y0: number; x: number; y: number; scale: number; rotation: number; cx: number; cy: number; keyed: boolean; moved: boolean };
/** Two fingers on one clip: where they started, and the clip's place, size and turn then. */
type Pinch = { id: string; d0: number; a0: number; mx: number; my: number; x: number; y: number; scale: number; rotation: number; keyed: boolean };

/** Degrees kept between -180 and 180, as the inspector shows them. */
const wrapDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
/** Close to a multiple of 45 degrees it lands on it. */
const stick45 = (d: number, tol: number) => {
  const n = Math.round(d / 45) * 45;
  return Math.abs(d - n) <= tol ? n : d;
};

function Time() {
  const ed = useEd();
  const t = usePlayhead(ed.clock, 12);
  const fps = ed.doc.canvas.fps;
  return (
    <span className="tabular-nums text-[13px] text-muted-foreground" data-testid="editor-timecode" title={`Exact: ${frameWords(t, fps)} (${fps} frames a second)`}>
      <span className="font-semibold text-foreground">{shortTime(t)}</span> / {shortTime(docDurationUs(ed.doc), true)}
      <span className="sr-only">. Exact: {frameWords(t, fps)}.</span>
    </span>
  );
}

function Guides({ area }: { area: SafeArea }) {
  const pct = (n: number) => `${n * 100}%`;
  const band = "absolute bg-black/40";
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden>
      <div className={band} style={{ left: 0, right: 0, top: 0, height: pct(area.top) }} />
      <div className={band} style={{ left: 0, right: 0, bottom: 0, height: pct(area.bottom) }} />
      <div className={band} style={{ left: 0, top: pct(area.top), bottom: pct(area.bottom), width: pct(area.left) }} />
      <div className={band} style={{ right: 0, top: pct(area.top), bottom: pct(area.bottom), width: pct(area.right) }} />
      <div className="absolute border border-dashed border-white/80" style={{ left: pct(area.left), right: pct(area.right), top: pct(area.top), bottom: pct(area.bottom) }} />
      <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">{area.label} safe area</span>
    </div>
  );
}

export function Preview({ className }: { className?: string }) {
  const ed = useEd();
  const tier = useDeviceTier();
  const quality = usePreviewQuality();
  const [loweredTo, setLoweredTo] = useState<number | null>(null);
  const { playing, rate } = useClockState(ed.clock);
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<Pinch | null>(null);
  const clearOnLift = useRef(false);
  const sectionRef = useRef<HTMLElement>(null);
  // Full screen: the browser's own (native), or the page-wide stand-in where the browser has none (fake).
  const [native, setNative] = useState(false);
  const [fake, setFake] = useState(false);
  const full = native || fake;
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [guide, setGuide] = useState("");
  const player = useMemo(() => new Player(ed.clock), [ed.clock]);
  useEffect(() => {
    player.follow();
    return () => player.dispose();
  }, [player]);
  useEffect(() => player.set({ doc: ed.doc, files: ed.files, info: ed.info, sel: ed.sel }), [player, ed.doc, ed.files, ed.info, ed.sel]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const read = () => setBox((old) => (old.w === el.clientWidth && old.h === el.clientHeight ? old : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const on = () => setNative(!!sectionRef.current && document.fullscreenElement === sectionRef.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  // The stand-in closes with Escape, as the real one does; it takes the key before the Editor's own keys see it.
  useEffect(() => {
    if (!fake) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      setFake(false);
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [fake]);

  async function toggleFull() {
    const el = sectionRef.current;
    if (!el) return;
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    if (fake) return setFake(false);
    if (document.fullscreenEnabled && el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        /* refused (an iframe, a setting): the stand-in below */
      }
    }
    setFake(true);
  }

  const { width: W, height: H, aspect, fps } = ed.doc.canvas;
  const shown = Math.max(0, Math.min(box.w, (box.h * W) / H));
  const size = { w: Math.floor(shown), h: Math.floor((shown * H) / W) };
  /** The canvas's short side in pixels, as last set: a step down has to go under it to change anything. */
  const drawn = useRef(0);
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !size.w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const short = Math.max(120, Math.min(previewShort(quality.choice, tier ?? "balanced", quality.lowered), Math.round(Math.min(size.w, size.h) * dpr)));
    drawn.current = short;
    const k = short / Math.min(W, H);
    player.attach(cv, Math.max(2, Math.round(W * k)), Math.max(2, Math.round(H * k)), size.w);
  }, [player, tier, quality.choice, quality.lowered, size.w, size.h, W, H]);

  // R1584: on Auto, playback that keeps missing frames steps the preview down a size (never the export).
  const live = useRef({ tier, fps });
  live.current = { tier, fps };
  useEffect(() => {
    const meter = new DropMeter();
    player.onFrame = (cost, gap) => {
      const t = live.current.tier ?? "balanced";
      if (meter.push(cost, gap, live.current.fps, performance.now()) && lowerPreview(t, drawn.current)) setLoweredTo(Date.now());
    };
    return () => {
      player.onFrame = null;
    };
  }, [player]);
  useEffect(() => {
    if (loweredTo === null) return;
    const t = setTimeout(() => setLoweredTo(null), 5000);
    return () => clearTimeout(t);
  }, [loweredTo]);

  const areas = safeAreasFor(aspect);
  const area = areas.find((a) => a.id === guide) ?? null;
  const guideItems: PopMenuItem[] = [{ id: "none", label: "No guides", checked: !area, onSelect: () => setGuide("") }, ...areas.map((a) => ({ id: a.id, label: a.label, checked: area?.id === a.id, onSelect: () => setGuide(a.id) }))];
  const empty = ed.doc.tracks.every((t) => t.clips.length === 0);

  /** A pointer's place on the canvas, in canvas pixels. */
  const at = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / Math.max(1, r.width)) * W, y: ((e.clientY - r.top) / Math.max(1, r.height)) * H, px: W / Math.max(1, r.width) };
  };

  /** A second finger on the picture: the clip being dragged (or the one selected) now follows both fingers. */
  function startPinch() {
    const id = drag.current?.id ?? (ed.sel.length === 1 ? ed.sel[0]! : null);
    const pts = [...fingers.current.values()];
    if (!id || pts.length < 2) return;
    const f = findClip(ed.peek(), id);
    if (!f || f.track.locked || f.clip.kind === "audio") return;
    const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
    const v = keyedAt(f.clip, Math.min(f.clip.dur, Math.max(0, ed.clock.t - f.clip.start)));
    if (drag.current?.moved) ed.seal();
    drag.current = null;
    clearOnLift.current = false;
    player.guide = { x: false, y: false };
    ed.clock.pause();
    pinch.current = { id, d0: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), a0: Math.atan2(b.y - a.y, b.x - a.x), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, x: v.x, y: v.y, scale: v.scale, rotation: v.rotation, keyed: !!f.clip.keys?.length };
  }

  function movePinch() {
    const pz = pinch.current;
    const pts = [...fingers.current.values()];
    if (!pz || pts.length < 2) return;
    const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
    const doc = ed.peek();
    const f = findClip(doc, pz.id);
    if (!f) return;
    const tl = Math.min(f.clip.dur, Math.max(0, ed.clock.t - f.clip.start));
    const scale = Math.min(10, Math.max(0.05, Math.round(((pz.scale * Math.hypot(b.x - a.x, b.y - a.y)) / pz.d0) * 1000) / 1000));
    const rotation = Math.round(stick45(wrapDeg(pz.rotation + ((Math.atan2(b.y - a.y, b.x - a.x) - pz.a0) * 180) / Math.PI), 3) * 10) / 10;
    const x = Math.round(pz.x + (a.x + b.x) / 2 - pz.mx);
    const y = Math.round(pz.y + (a.y + b.y) / 2 - pz.my);
    const next = pz.keyed ? setKey(doc, pz.id, tl, { x, y, scale, rotation }) : updateClip(doc, pz.id, { transform: { ...(f.clip.transform ?? IDENTITY), x, y, scale, rotation } });
    ed.apply(next, "Move, resize and turn", { merge: `pinch:${pz.id}`, hold: true, quiet: true });
  }

  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0) return;
    const p = at(e);
    if (e.pointerType === "touch") {
      // A first finger starts a new gesture: fingers left over from one whose lift never came are dropped.
      if (e.isPrimary) {
        fingers.current.clear();
        clearOnLift.current = false;
      }
      // Every finger is held by the canvas, so its lift always arrives here, wherever it happens.
      fingers.current.set(e.pointerId, { x: p.x, y: p.y });
      e.currentTarget.setPointerCapture(e.pointerId);
      if (fingers.current.size >= 2) {
        if (!pinch.current) startPinch();
        return;
      }
    }
    const touch = e.pointerType === "touch";
    const turn = player.turnHit(p.x, p.y, (touch ? 22 : 12) * p.px, TURN_GAP * p.px);
    const corner = turn ? null : player.cornerHit(p.x, p.y, (touch ? 22 : 12) * p.px);
    const l = turn ?? corner ?? player.hit(p.x, p.y);
    if (!l) {
      if (e.pointerType === "touch") clearOnLift.current = true;
      else ed.select([]);
      return;
    }
    if (e.shiftKey) return ed.select([l.clipId], { toggle: true });
    if (!ed.sel.includes(l.clipId)) ed.select([l.clipId]);
    const f = findClip(ed.peek(), l.clipId);
    if (!f || f.track.locked) return;
    ed.clock.pause();
    const v = keyedAt(f.clip, ed.clock.t - f.clip.start);
    drag.current = { id: l.clipId, mode: turn ? "turn" : corner ? "scale" : "move", x0: p.x, y0: p.y, x: v.x, y: v.y, scale: v.scale, rotation: v.rotation, cx: l.cx, cy: l.cy, keyed: !!f.clip.keys?.length, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.pointerType === "touch" && fingers.current.has(e.pointerId)) {
      const q = at(e);
      fingers.current.set(e.pointerId, { x: q.x, y: q.y });
      if (pinch.current) return movePinch();
    }
    const d = drag.current;
    if (!d) return;
    const p = at(e);
    if (!d.moved && Math.hypot(p.x - d.x0, p.y - d.y0) < 4 * p.px) return;
    d.moved = true;
    const doc = ed.peek();
    const f = findClip(doc, d.id);
    if (!f) return;
    const tl = Math.min(f.clip.dur, Math.max(0, ed.clock.t - f.clip.start));
    if (d.mode === "move") {
      let x = Math.round(d.x + p.x - d.x0);
      let y = Math.round(d.y + p.y - d.y0);
      // Close to the middle it lands on the middle (hold Alt to place it freely).
      const tol = e.altKey ? 0 : 8 * p.px;
      if (Math.abs(x) <= tol) x = 0;
      if (Math.abs(y) <= tol) y = 0;
      player.guide = { x: x === 0 && tol > 0, y: y === 0 && tol > 0 };
      const next = d.keyed ? setKey(doc, d.id, tl, { x, y }) : updateClip(doc, d.id, { transform: { ...(f.clip.transform ?? IDENTITY), x, y } });
      ed.apply(next, "Move", { merge: `move:${d.id}`, hold: true, quiet: true });
    } else if (d.mode === "turn") {
      // The angle the pointer has swept round the clip's centre since it went down.
      const swept = ((Math.atan2(p.y - d.cy, p.x - d.cx) - Math.atan2(d.y0 - d.cy, d.x0 - d.cx)) * 180) / Math.PI;
      const rotation = Math.round(stick45(wrapDeg(d.rotation + swept), e.altKey ? 0 : 4) * 10) / 10;
      const next = d.keyed ? setKey(doc, d.id, tl, { rotation }) : updateClip(doc, d.id, { transform: { ...(f.clip.transform ?? IDENTITY), rotation } });
      ed.apply(next, "Turn", { merge: `turn:${d.id}`, hold: true, quiet: true });
    } else {
      const from = Math.hypot(d.x0 - d.cx, d.y0 - d.cy);
      const to = Math.hypot(p.x - d.cx, p.y - d.cy);
      const scale = Math.min(10, Math.max(0.05, Math.round(((d.scale * to) / Math.max(1, from)) * 1000) / 1000));
      const next = d.keyed ? setKey(doc, d.id, tl, { scale }) : updateClip(doc, d.id, { transform: { ...(f.clip.transform ?? IDENTITY), scale } });
      ed.apply(next, "Resize", { merge: `size:${d.id}`, hold: true, quiet: true });
    }
  }

  function up(e: React.PointerEvent<HTMLCanvasElement>) {
    fingers.current.delete(e.pointerId);
    if (clearOnLift.current && fingers.current.size === 0) {
      clearOnLift.current = false;
      ed.select([]);
    }
    if (pinch.current) {
      // Lifting one of two fingers ends the gesture; the other does nothing until it is lifted too.
      if (fingers.current.size < 2) {
        pinch.current = null;
        ed.seal();
      }
      return;
    }
    if (!drag.current) return;
    drag.current = null;
    player.guide = { x: false, y: false };
    player.invalidate();
    ed.seal();
  }

  const step = (frames: number) => {
    ed.clock.pause();
    ed.clock.seek(frameUs(frameOf(ed.clock.t, fps) + frames, fps));
  };

  return (
    <section ref={sectionRef} aria-label="Preview" data-full={full || undefined} className={cn("isolate flex min-h-0 flex-col gap-2", className, full && "bg-background p-3", fake && "fixed inset-0 z-[80] rounded-none pb-[max(12px,var(--sa-b))] pl-[max(12px,var(--sa-l))] pr-[max(12px,var(--sa-r))] pt-[max(12px,var(--sa-t))]")}>
      <div ref={boxRef} className="relative grid min-h-0 flex-1 place-items-center overflow-hidden rounded-2xl bg-[hsl(var(--foreground)/0.06)]">
        <div className="relative overflow-hidden rounded-lg shadow-sm" style={{ width: size.w || undefined, height: size.h || undefined, aspectRatio: size.w ? undefined : ratio(aspect), background: ed.doc.canvas.background }}>
          <canvas ref={canvasRef} data-testid="editor-canvas" role="img" aria-label="The picture at the playhead. Click a clip to select it, drag to move it, drag the round knob to turn it." className="block h-full w-full touch-none select-none" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} />
          {area && <Guides area={area} />}
          {loweredTo !== null && (
            <span role="status" data-testid="editor-preview-lowered" className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">
              Preview lowered to {previewShort(quality.choice, tier ?? "balanced", quality.lowered)}p to keep playback smooth
            </span>
          )}
          {empty && (
            <p className="pointer-events-none absolute inset-0 grid place-items-center p-4 text-center text-[13px] text-white/70">Nothing on the timeline yet. Add a video or photo from Media.</p>
          )}
        </div>
        {/* On the picture's corner, so the controls under it stay one row on a 360px phone. */}
        <button type="button" className="absolute bottom-2 right-2 grid h-9 w-9 place-items-center rounded-full bg-black/55 text-white transition-colors hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:w-11" aria-label="Full screen" title={full ? "Leave full screen (Esc)" : "Full screen"} aria-pressed={full} data-testid="editor-fullscreen" onClick={() => void toggleFull()}>
          {full ? <Minimize className="h-4 w-4" aria-hidden /> : <Maximize className="h-4 w-4" aria-hidden />}
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-x-1 gap-y-1 sm:gap-x-2">
        <button type="button" className={ICON_BTN} aria-label="Go to the start" data-testid="editor-to-start" onClick={() => ed.clock.seek(0)}>
          <SkipBack className="h-4 w-4" aria-hidden />
        </button>
        <button type="button" className={ICON_BTN} aria-label="Back one frame" data-testid="editor-frame-back" onClick={() => step(-1)}>
          <StepBack className="h-4 w-4" aria-hidden />
        </button>
        <button type="button" className={cn(ICON_BTN, "h-11 w-11 bg-lime text-[hsl(var(--lime-foreground))] hover:bg-lime hover:text-[hsl(var(--lime-foreground))] hover:brightness-105")} aria-label={playing ? "Pause" : "Play"} aria-pressed={playing} data-testid="editor-play" disabled={empty} onClick={() => ed.clock.toggle()}>
          {playing ? <Pause className="h-5 w-5" aria-hidden /> : <Play className="h-5 w-5" aria-hidden />}
        </button>
        <button type="button" className={ICON_BTN} aria-label="Forward one frame" data-testid="editor-frame-forward" onClick={() => step(1)}>
          <StepForward className="h-4 w-4" aria-hidden />
        </button>
        <Time />
        {playing && rate !== 1 && <span className="rounded-full bg-secondary px-2 py-0.5 text-[12px] font-semibold tabular-nums">{rate < 0 ? `Back ${-rate}x` : `${rate}x`}</span>}
        {!full && <PopMenu label={area ? `Safe-area guides: ${area.label}` : "Safe-area guides: off"} items={guideItems} icon={Scan} side="top" testId="editor-guides" className={cn("h-9 w-9 touch:h-11 touch:w-11", area && "bg-secondary text-foreground")} />}
      </div>
    </section>
  );
}
