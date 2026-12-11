"use client";
import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";
import { TAU, TILT, drawLand, landPoints, paintBase, rot } from "@/components/waitlist/globe/core";
import { cn } from "@/lib/utils";
import { Title, type TitleLevel } from "./Title";
import { clampNum, facing, greatArc, pctText, vec } from "./core";

export type GlobeMarker = {
  id: string;
  label: string;
  lat: number;
  lon: number;
  /** Sizes the dot and gives its share; hubs may leave it out. */
  value?: number;
  /** "place" (default): a lime dot sized by value. "hub": a white ring, for an office or a home base. */
  kind?: "place" | "hub";
  /** One short extra, read with the marker ("New this week"). */
  tag?: string;
};
export type GlobeArc = { from: string; to: string };

export interface DotGlobeProps {
  markers: GlobeMarker[];
  /** Lime routes between two markers, drawn in once when the globe first comes on screen. */
  arcs?: GlobeArc[];
  /** How many of the biggest markers carry a name on the globe (default 3). */
  labels?: number;
  /** A marker lit in lime while nothing else is pointed at. */
  highlight?: string | null;
  /** Where the globe faces at rest; Home comes back here. */
  center?: { lat: number; lon: number };
  /** Degrees a second it turns by itself (default 6, 0 for still). Never under reduced motion. */
  autoRotate?: number;
  paused?: boolean;
  title?: string;
  /** The title's heading level (default h3) and an id for the section around it. */
  titleAs?: TitleLevel;
  titleId?: string;
  /** A headline next to the title, e.g. "48 countries". */
  value?: ReactNode;
  valueLabel?: string;
  caption?: ReactNode;
  /** What a value counts, lower case ("accounts"). */
  unit?: string;
  format?: (n: number) => string;
  onSelect?: (id: string | null) => void;
  /** Largest side in px (default 400). */
  size?: number;
  label?: string;
  className?: string;
}

const RAD = Math.PI / 180;
const HIT = 44;
const fmtDefault = (n: number) => n.toLocaleString("en-IN");
const HOME = { yaw: -78 * RAD, tilt: TILT }; // India facing you, as on the waitlist and live globes

/**
 * R1456 dotted globe: Outlly's dotted Earth (the waitlist kit) with a lime dot per place, sized by its value, white
 * rings for hubs and lime routes drawn in once. It turns slowly by itself and stops while you point at it, drag it or
 * use the keyboard. The globe is a focusable group (arrows turn and tilt it, Home goes back); every marker is a real
 * button over the canvas, 44px to hit, in a list ordered by value with arrow keys between them, and the globe swings
 * to face the one in focus. Reduced motion: no turning by itself, routes drawn in full, jumps instead of swings.
 * Off screen or in a background tab it stops drawing.
 */
export function DotGlobe({ markers, arcs = [], labels = 3, highlight = null, center, autoRotate = 6, paused = false, title, titleAs, titleId, value, valueLabel, caption, unit = "", format = fmtDefault, onSelect, size = 400, label, className }: DotGlobeProps) {
  const reduce = !!useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const btns = useRef(new Map<string, HTMLButtonElement | null>());
  const [hover, setHover] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  const active = hover ?? focused ?? highlight;
  const ranked = useMemo(() => [...markers].sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || a.label.localeCompare(b.label)), [markers]);
  const total = useMemo(() => markers.reduce((t, m) => t + (m.kind === "hub" ? 0 : Math.max(0, m.value ?? 0)), 0), [markers]);
  const api = useRef<{ face: (id: string) => void; reset: () => void; update: () => void } | null>(null);
  const live = useRef({ ranked, arcs, active, paused, autoRotate, labels, center });
  live.current = { ranked, arcs, active, paused, autoRotate, labels, center };

  useEffect(() => {
    const el = box.current;
    const canvas = cv.current;
    const ctx = canvas?.getContext("2d", { alpha: true });
    if (!el || !canvas || !ctx) return;
    const home = () => (live.current.center ? facing(live.current.center.lat, live.current.center.lon) : HOME);
    let w = 1;
    let h = 1;
    let dpr = 1;
    let R = 1;
    let base: HTMLCanvasElement | null = null;
    let baseR = 0;
    let pts = new Float32Array(0);
    let { yaw, tilt } = home();
    let want: { yaw: number; tilt: number } | null = null;
    let lastTouch = -1e9;
    let arcStart = -1;
    type M = GlobeMarker & { v: [number, number, number]; rank: number };
    let mk: M[] = [];
    let max = 1;
    let routes: [number, number, number][][] = [];
    const prep = () => {
      const L = live.current;
      const byId = new Map(L.ranked.map((m) => [m.id, m]));
      mk = L.ranked.map((m, rank) => ({ ...m, v: vec(m.lat, m.lon), rank }));
      max = Math.max(1, ...mk.map((m) => (m.kind === "hub" ? 0 : m.value ?? 0)));
      routes = L.arcs.flatMap((a) => {
        const A = byId.get(a.from);
        const B = byId.get(a.to);
        return A && B && A !== B ? [greatArc(vec(A.lat, A.lon), vec(B.lat, B.lon), 48, 0.2)] : [];
      });
    };
    prep();
    const size = () => {
      const b = el.getBoundingClientRect();
      w = Math.max(1, b.width);
      h = Math.max(1, b.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      R = Math.min(w, h) * 0.42;
      base = null;
      if (!pts.length) pts = landPoints(w < 360 ? 8_000 : 11_000);
    };
    size();

    const v = [0, 0, 0];
    const draw = (now: number, dt: number) => {
      if (want) {
        if (reduce) {
          yaw = want.yaw;
          tilt = want.tilt;
          want = null;
        } else {
          const k = 1 - Math.exp(-dt / 200);
          let dy = ((want.yaw - yaw + Math.PI) % TAU) - Math.PI;
          if (dy < -Math.PI) dy += TAU;
          yaw += dy * k;
          tilt += (want.tilt - tilt) * k;
          if (Math.abs(dy) < 0.002 && Math.abs(want.tilt - tilt) < 0.002) want = null;
        }
      }
      if (!base || Math.abs(baseR - R) > 0.5) {
        base = paintBase(w, h, R, dpr);
        baseR = R;
      }
      const cyaw = Math.cos(yaw);
      const syaw = Math.sin(yaw);
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);
      const cx = w / 2;
      const cy = h / 2;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(base, 0, 0, w, h);
      drawLand(ctx, pts, cx, cy, R, cyaw, syaw, ct, st);
      const ds = Math.max(1, Math.min(2, R / 190));

      // Routes: drawn in once, one after another, then they stay.
      routes.forEach((route, i) => {
        const p = reduce ? 1 : arcStart < 0 ? 0 : clampNum((now - arcStart - i * 160) / 1300, 0, 1);
        const upto = Math.round((1 - (1 - p) ** 3) * (route.length - 1));
        let prev: [number, number, boolean] | null = null;
        ctx.lineWidth = 1.4 * ds;
        ctx.lineCap = "round";
        for (let s = 0; s <= upto; s++) {
          rot(route[s], 0, cyaw, syaw, ct, st, v);
          const seen = v[2] >= 0 || v[0] * v[0] + v[1] * v[1] > 1;
          const px = cx + v[0] * R;
          const py = cy - v[1] * R;
          if (prev && prev[2] && seen) {
            ctx.beginPath();
            ctx.moveTo(prev[0], prev[1]);
            ctx.lineTo(px, py);
            ctx.strokeStyle = `rgba(200,255,80,${(0.35 + 0.5 * (s / (route.length - 1))).toFixed(3)})`;
            ctx.stroke();
          }
          prev = [px, py, seen];
        }
      });

      // Markers, smallest first so the big ones sit on top; each button follows its dot.
      const act = live.current.active;
      const nLabels = live.current.labels;
      for (let i = mk.length - 1; i >= 0; i--) {
        const m = mk[i];
        rot(m.v, 0, cyaw, syaw, ct, st, v);
        const px = cx + v[0] * R;
        const py = cy - v[1] * R;
        const vis = v[2] > 0.04;
        const btn = btns.current.get(m.id);
        if (btn) {
          btn.style.transform = `translate3d(${(px - HIT / 2).toFixed(1)}px,${(py - HIT / 2).toFixed(1)}px,0)`;
          btn.dataset.back = vis ? "0" : "1";
        }
        if (!vis) continue;
        const face = 0.55 + 0.45 * v[2];
        const on = m.id === act;
        if (m.kind === "hub") {
          ctx.beginPath();
          ctx.arc(px, py, 4 * ds, 0, TAU);
          ctx.fillStyle = "rgba(4,18,10,0.9)";
          ctx.fill();
          ctx.lineWidth = 2 * ds;
          ctx.strokeStyle = `rgba(255,255,255,${(0.75 + 0.25 * face).toFixed(3)})`;
          ctx.stroke();
        } else {
          const r = (2.2 + 5.2 * Math.sqrt(Math.max(0, m.value ?? 0) / max)) * ds;
          if (on) {
            const halo = ctx.createRadialGradient(px, py, 0, px, py, r * 4);
            halo.addColorStop(0, "rgba(200,255,80,0.55)");
            halo.addColorStop(1, "rgba(200,255,80,0)");
            ctx.fillStyle = halo;
            ctx.beginPath();
            ctx.arc(px, py, r * 4, 0, TAU);
            ctx.fill();
          }
          ctx.beginPath();
          ctx.arc(px, py, r, 0, TAU);
          ctx.fillStyle = on ? "rgba(236,255,184,1)" : `rgba(200,255,80,${(0.6 + 0.4 * face).toFixed(3)})`;
          ctx.fill();
        }
        if (on) {
          ctx.beginPath();
          ctx.arc(px, py, 11 * ds, 0, TAU);
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = "rgba(255,255,255,0.9)";
          ctx.stroke();
        }
        if (on || m.rank < nLabels) {
          ctx.font = `600 ${Math.round(11 * Math.min(1.2, ds))}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textBaseline = "middle";
          const tx = px + 9 * ds;
          ctx.lineWidth = 3;
          ctx.lineJoin = "round";
          ctx.strokeStyle = "rgba(4,18,10,0.9)";
          ctx.strokeText(m.label, tx, py);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(m.label, tx, py);
        }
      }
    };

    let raf = 0;
    let last = 0;
    let running = false;
    let onScreen = false;
    const spinning = (now: number) => {
      const L = live.current;
      return !reduce && !L.paused && L.autoRotate > 0 && !want && !L.active && now - lastTouch > 4000;
    };
    const frame = (now: number) => {
      raf = 0;
      const dt = last ? Math.min(100, now - last) : 16.7;
      last = now;
      if (spinning(now)) yaw += (live.current.autoRotate * RAD * dt) / 1000;
      draw(now, dt);
      const drawingArcs = !reduce && arcStart >= 0 && now - arcStart < 1300 + routes.length * 160 + 100;
      const waiting = !reduce && !live.current.paused && live.current.autoRotate > 0 && now - lastTouch <= 4000;
      if (running && (spinning(now) || want || drawingArcs || waiting)) raf = requestAnimationFrame(frame);
      else running = false;
    };
    const start = () => {
      if (running || !onScreen || document.hidden) return;
      running = true;
      last = 0;
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    const kick = () => {
      if (running) return;
      if (!onScreen || document.hidden) return;
      start();
    };
    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
      if (onScreen) {
        if (arcStart < 0) arcStart = performance.now() + 250;
        kick();
      } else stop();
    });
    io.observe(el);
    const vis = () => (document.hidden ? stop() : kick());
    document.addEventListener("visibilitychange", vis);
    const ro = new ResizeObserver(() => {
      size();
      if (!running) draw(performance.now(), 16.7);
      kick();
    });
    ro.observe(el);

    // Drag to turn (sideways only on touch, so a vertical swipe still scrolls the page).
    let drag: { id: number; x: number; y: number } | null = null;
    const turn = (dYaw: number, dTilt: number) => {
      yaw += dYaw;
      tilt = clampNum(tilt + dTilt, -1.1, 1.25);
      want = null;
      lastTouch = performance.now();
      if (!running) draw(lastTouch, 16.7);
      kick();
    };
    const pdown = (e: PointerEvent) => {
      if (e.target !== canvas) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
    };
    const pmove = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      turn(dx / R, e.pointerType === "touch" ? 0 : dy / R);
    };
    const pup = (e: PointerEvent) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      canvas.style.cursor = "grab";
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.target !== el) return;
      const step = 0.16;
      if (e.key === "ArrowLeft") turn(-step, 0);
      else if (e.key === "ArrowRight") turn(step, 0);
      else if (e.key === "ArrowUp") turn(0, -step * 0.75);
      else if (e.key === "ArrowDown") turn(0, step * 0.75);
      else if (e.key === "Home") {
        want = home();
        lastTouch = performance.now();
        kick();
      } else return;
      e.preventDefault();
    };
    canvas.addEventListener("pointerdown", pdown);
    canvas.addEventListener("pointermove", pmove);
    canvas.addEventListener("pointerup", pup);
    canvas.addEventListener("pointercancel", pup);
    el.addEventListener("keydown", key);

    api.current = {
      face: (id) => {
        const m = mk.find((x) => x.id === id);
        if (!m) return;
        want = facing(m.lat, m.lon);
        lastTouch = performance.now();
        if (!running) draw(lastTouch, 16.7);
        kick();
      },
      reset: () => {
        want = home();
        kick();
      },
      update: () => {
        prep();
        if (!running) draw(performance.now(), 16.7);
        kick();
      },
    };
    draw(performance.now(), 16.7);

    return () => {
      stop();
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", vis);
      canvas.removeEventListener("pointerdown", pdown);
      canvas.removeEventListener("pointermove", pmove);
      canvas.removeEventListener("pointerup", pup);
      canvas.removeEventListener("pointercancel", pup);
      el.removeEventListener("keydown", key);
      api.current = null;
    };
  }, [reduce]);

  // New data, a new active marker or a pause flows into the running loop without restarting it.
  useEffect(() => api.current?.update(), [ranked, arcs, active, paused, autoRotate, labels]);

  const share = (m: GlobeMarker) => (m.kind !== "hub" && m.value !== undefined && total > 0 ? pctText(m.value, total) : null);
  const describe = (m: GlobeMarker) => {
    const parts = [m.label];
    if (m.value !== undefined) parts.push(`${format(m.value)}${unit ? ` ${unit}` : ""}`);
    const s = share(m);
    if (s) parts.push(`${s} of all`);
    if (m.tag) parts.push(m.tag);
    return parts.join(", ");
  };
  const am = active ? markers.find((m) => m.id === active) ?? null : null;
  const top = ranked.filter((m) => m.kind !== "hub").slice(0, 3);
  const move = (i: number) => {
    const k = clampNum(i, 0, ranked.length - 1);
    setTab(k);
    btns.current.get(ranked[k]?.id)?.focus();
  };
  const onMarkerKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") move(i + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(ranked.length - 1);
    else if (e.key === "Escape") {
      setFocused(null);
      box.current?.focus();
    } else return;
    e.preventDefault();
  };

  return (
    <figure className={cn("m-0 w-full min-w-0", className)}>
      {(title || value !== undefined) && (
        <div className="mb-3 flex items-start justify-between gap-4">
          {title && <Title as={titleAs} id={titleId} className="min-w-0 truncate">{title}</Title>}
          {value !== undefined && (
            <div className="shrink-0 text-right">
              <div className="text-[22px] font-semibold leading-7 tracking-[-0.02em] tabular-nums">{value}</div>
              {valueLabel && <p className="text-[12px] leading-4 text-muted-foreground">{valueLabel}</p>}
            </div>
          )}
        </div>
      )}
      <div
        ref={box}
        tabIndex={0}
        role="group"
        aria-roledescription="globe"
        aria-label={`${label ?? title ?? "Globe"}. Arrow keys turn it, Home turns it back.`}
        className="relative mx-auto aspect-square w-full overflow-hidden rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
        style={{ maxWidth: size }}
      >
        <canvas ref={cv} aria-hidden="true" className="absolute inset-0 block size-full" style={{ cursor: "grab", touchAction: "pan-y" }} />
        <ul aria-label={`${title ?? "Places"} on the globe`} className="absolute inset-0 m-0 list-none p-0" style={{ pointerEvents: "none" }}>
          {ranked.map((m, i) => (
            <li key={m.id}>
              <button
                ref={(el) => { btns.current.set(m.id, el); }}
                type="button"
                tabIndex={i === tab ? 0 : -1}
                aria-label={describe(m)}
                aria-pressed={highlight === m.id || undefined}
                onFocus={(e: FocusEvent<HTMLButtonElement>) => { setTab(i); setFocused(m.id); if (e.currentTarget.matches(":focus-visible")) api.current?.face(m.id); }}
                onBlur={() => setFocused((c) => (c === m.id ? null : c))}
                onKeyDown={(e) => onMarkerKey(e, i)}
                onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover(m.id); }}
                onPointerLeave={() => setHover((c) => (c === m.id ? null : c))}
                onClick={() => { api.current?.face(m.id); onSelect?.(m.id); }}
                className="pointer-events-auto absolute left-0 top-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white data-[back='1']:pointer-events-none data-[back='1']:opacity-0"
                style={{ width: HIT, height: HIT, transform: "translate3d(-100px,-100px,0)" }}
              />
            </li>
          ))}
        </ul>
      </div>
      <p role="status" aria-live="polite" className="mt-3 min-h-5 text-center text-[13px] leading-5 text-muted-foreground">
        {am ? (
          <>
            <span className="font-semibold text-foreground">{am.label}</span>
            {am.value !== undefined && <span className="tabular-nums">{` \u00b7 ${format(am.value)}${unit ? ` ${unit}` : ""}`}</span>}
            {share(am) && <span className="tabular-nums">{` \u00b7 ${share(am)}`}</span>}
            {am.tag && <span>{` \u00b7 ${am.tag}`}</span>}
          </>
        ) : (
          top.length > 0 && <span className="tabular-nums">{top.map((m) => `${m.label} ${share(m) ?? format(m.value ?? 0)}`).join("  \u00b7  ")}</span>
        )}
      </p>
      {caption && <figcaption className="mt-1 text-center text-[12px] leading-4 text-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}
