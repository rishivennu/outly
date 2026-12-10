"use client";
/**
 * R1450: the hero of the Outlly Agent page, after the second reference (user 12-10): a seat by a window. The first
 * screen is the inside of a carriage. One wide window in a riveted steel frame fills it, its neighbours are cut off
 * at the edges, two seat backs stand in the bottom corners, and the headline sits in the glass over the view (the
 * shader's day picture). Scrolling carries the visitor through that window: the words lift away, the wall grows past
 * the screen, the seats (nearer) grow faster, the land outside streams by more slowly (depth, by how fast each thing
 * moves), day turns to night, and they land on the agent at work, the console on its band of light.
 *
 * The section is taller than the screen and its stage is CSS-sticky, as on /partners (no pin spacer under Lenis),
 * and one timeline follows the section's own scroll. It is the second scene on the site that follows the scroll
 * (tests/round-1119 lists them): the user asked for it by name ("parallax ... go through the window").
 * Reduced motion, or a screen too short for a window, gets no flight: one still window, then the console below it
 * in the ordinary run of the page. Everything in the console is sample data and says so.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { ArrowRight, ChevronDown, RotateCcw } from "lucide-react";
import { OutlyMark } from "@/components/brand/Logo";
import { SignupCta } from "@/components/marketing/SignupCta";
import { useSignedIn } from "@/components/marketing/useSignedIn";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { ShaderBackdrop } from "@/components/ui/lightswind/ShaderBackdrop";
import { TypingText } from "@/components/ui/lightswind/TypingText";
import { AGENT_PAGE, HERO, HERO_STORY, HERO_TASKS, SCENARIOS, STATUS_LABEL, type StepStatus } from "@/lib/marketing/agent-page";
import { MOTION_OK, reduced } from "@/lib/motion/prefs";
import { cn } from "@/lib/utils";
import { glideClick } from "./demo-store";
import { Mark, Tag, Thumb } from "./parts";
import s from "./agent.module.css";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const SHORT_INSTRUCTION = "Prepare this for Instagram, YouTube and Facebook, and schedule it for tomorrow.";
/** How many characters wide the console's progress bar is. */
const BAR = 20;

/** The flight needs motion and a screen tall enough for a window; agent.module.css draws the same line. */
const FLIGHT = `${MOTION_OK} and (min-height: 521px)`;
const STILL = "(prefers-reduced-motion: reduce), (max-height: 520px)";
/** Where on the section's scroll (0..1) each part of the flight happens. */
const AT = {
  /** The words in the glass are gone by here: read in full or not at all. */
  copy: { from: 0.03, span: 0.19 },
  /** The window's glass fills the screen by here (the visitor is through it); the seats, nearer, leave sooner. */
  wall: 0.5,
  seats: 0.42,
  /** The horizon slides to where the console will stand. */
  band: { from: 0.36, span: 0.36 },
  /** Day to night. */
  dusk: { from: 0.42, span: 0.3 },
  /** The console arrives and starts its run; the last stretch holds it still before the page moves on. */
  land: { from: 0.66, span: 0.2 },
  run: 0.74,
} as const;

/* ------------------------------------------------------------ the carriage
   Two drawings, one for a wide screen and one for a tall one. The numbers are the same ones agent.module.css keeps
   on .view (--vw, --wx, --wy, --ww, --wh): change them in both places. */
type Geo = { vw: number; wx: number; wy: number; ww: number; wh: number; r: number; gap: number };
const VH = 660;
const WIDE: Geo = { vw: 1000, wx: 60, wy: 46, ww: 880, wh: 592, r: 72, gap: 72 };
const TALL: Geo = { vw: 400, wx: 20, wy: 40, ww: 360, wh: 600, r: 52, gap: 40 };
/** How wide the steel frame round a window is. */
const FRAME = 15;

const n1 = (v: number) => Math.round(v * 10) / 10;
/** A rounded rectangle as a path, clockwise. */
const rr = (x: number, y: number, w: number, h: number, r: number) =>
  `M${n1(x + r)} ${n1(y)}h${n1(w - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${n1(h - 2 * r)}a${r} ${r} 0 0 1 -${r} ${r}h-${n1(w - 2 * r)}a${r} ${r} 0 0 1 -${r} -${r}v-${n1(h - 2 * r)}a${r} ${r} 0 0 1 ${r} -${r}z`;

/** Points spaced evenly round a rounded rectangle: where the rivets go. Rounded, so server and browser agree. */
function rivets(x: number, y: number, w: number, h: number, r: number, step: number) {
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const arc = (Math.PI * r) / 2;
  const legs = [sw, arc, sh, arc, sw, arc, sh, arc];
  const per = 2 * (sw + sh) + 4 * arc;
  const n = Math.max(8, Math.round(per / step));
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    let d = ((i + 0.5) / n) * per;
    let k = 0;
    while (k < 7 && d > legs[k]) d -= legs[k++];
    const a = (d / legs[k]) * (Math.PI / 2);
    const p: [number, number] =
      k === 0 ? [x + r + d, y]
      : k === 1 ? [x + w - r + r * Math.sin(a), y + r - r * Math.cos(a)]
      : k === 2 ? [x + w, y + r + d]
      : k === 3 ? [x + w - r + r * Math.cos(a), y + h - r + r * Math.sin(a)]
      : k === 4 ? [x + w - r - d, y + h]
      : k === 5 ? [x + r - r * Math.sin(a), y + h - r + r * Math.cos(a)]
      : k === 6 ? [x, y + h - r - d]
      : [x + r - r * Math.cos(a), y + r - r * Math.sin(a)];
    out.push([n1(p[0]), n1(p[1])]);
  }
  return out;
}

/** The wall of the carriage with its windows cut out, their steel frames, and the panel under them. */
function Wall({ g, className }: { g: Geo; className: string }) {
  const k = `w${g.vw}`;
  const pitch = g.ww + g.gap;
  const xs = [-2, -1, 0, 1, 2].map((i) => g.wx + i * pitch);
  const win = (x: number) => rr(x, g.wy, g.ww, g.wh, g.r);
  const ring = (o: number) => rr(g.wx - o, g.wy - o, g.ww + 2 * o, g.wh + 2 * o, g.r + o);
  const sill = g.wy + g.wh + FRAME + 6;
  const dots = rivets(g.wx - FRAME / 2, g.wy - FRAME / 2, g.ww + FRAME, g.wh + FRAME, g.r + FRAME / 2, 50);
  const slant = g.wh * 0.42;
  const streak = (from: number, w: number) => `M${n1(g.wx + g.ww * from)} ${g.wy}h${n1(w)}l-${n1(slant)} ${g.wh}h-${n1(w)}z`;
  return (
    <svg className={className} viewBox={`0 0 ${g.vw} ${VH}`} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${k}wall`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={VH}>
          <stop offset="0" stopColor="#1b271f" />
          <stop offset="0.55" stopColor="#111a14" />
          <stop offset="1" stopColor="#0b120e" />
        </linearGradient>
        <linearGradient id={`${k}steel`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f0f4ee" />
          <stop offset="0.28" stopColor="#a9b4ab" />
          <stop offset="0.6" stopColor="#66726a" />
          <stop offset="0.82" stopColor="#929e95" />
          <stop offset="1" stopColor="#3c4640" />
        </linearGradient>
        <radialGradient id={`${k}rivet`} cx="0.36" cy="0.3" r="0.75">
          <stop offset="0" stopColor="#f6faf4" />
          <stop offset="0.55" stopColor="#8b978e" />
          <stop offset="1" stopColor="#2a332e" />
        </radialGradient>
        <linearGradient id={`${k}glass`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0a1a10" stopOpacity="0.3" />
          <stop offset="0.09" stopColor="#0a1a10" stopOpacity="0" />
          <stop offset="0.92" stopColor="#0a1a10" stopOpacity="0" />
          <stop offset="1" stopColor="#0a1a10" stopOpacity="0.2" />
        </linearGradient>
        <clipPath id={`${k}clip`}>
          <path d={win(g.wx)} />
        </clipPath>
        <pattern id={`${k}dots`} width="44" height="16" patternUnits="userSpaceOnUse" patternTransform={`translate(0 ${sill + 12})`}>
          <circle cx="22" cy="8" r="2.5" fill={`url(#${k}rivet)`} />
        </pattern>
        {/* One window's frame: its shadow on the wall, the steel ring, the dark seal against the glass, the rivets. */}
        <g id={`${k}frame`}>
          <path fillRule="evenodd" d={rr(g.wx - FRAME - 4, g.wy - FRAME - 2, g.ww + 2 * FRAME + 8, g.wh + 2 * FRAME + 11, g.r + FRAME + 4) + win(g.wx)} fill="#000" fillOpacity="0.4" />
          <path fillRule="evenodd" d={ring(FRAME) + win(g.wx)} fill={`url(#${k}steel)`} />
          <path d={ring(FRAME)} fill="none" stroke="#fff" strokeOpacity="0.4" strokeWidth="1" />
          <path d={win(g.wx)} fill="none" stroke="#050806" strokeWidth="5" />
          <path d={ring(-3.4)} fill="none" stroke="#fff" strokeOpacity="0.2" strokeWidth="0.8" />
          {dots.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r="2.7" fill={`url(#${k}rivet)`} />
          ))}
        </g>
      </defs>
      {/* The glass: the frame's shade along its top and foot, and two faint reflections across the middle window. */}
      {xs.map((x) => (
        <path key={x} d={win(x)} fill={`url(#${k}glass)`} />
      ))}
      <g clipPath={`url(#${k}clip)`} fill="#fff" fillOpacity="0.045">
        <path d={streak(0.6, g.ww * 0.1)} />
        <path d={streak(0.74, g.ww * 0.035)} />
      </g>
      {/* The wall, far wider than the drawing so it reaches the edge of any screen. */}
      <path fillRule="evenodd" d={`M-3000 -2000H4000V3000H-3000Z${xs.map((x) => win(x)).join("")}`} fill={`url(#${k}wall)`} />
      <rect x="-3000" y={g.wy - 30} width="7000" height="1.2" fill="#fff" fillOpacity="0.07" />
      {xs.map((x) => (
        <rect key={x} x={n1(x - g.gap / 2 - 0.6)} y="-2000" width="1.2" height="5000" fill="#000" fillOpacity="0.32" />
      ))}
      {/* The panel under the windows and its line of rivets. */}
      <rect x="-3000" y={sill} width="7000" height="2400" fill="#080d0a" />
      <rect x="-3000" y={sill} width="7000" height="1.4" fill="#fff" fillOpacity="0.16" />
      <rect x="-3000" y={sill + 12} width="7000" height="16" fill={`url(#${k}dots)`} />
      {xs.map((x) => (
        <use key={x} href={`#${k}frame`} x={x - g.wx} />
      ))}
    </svg>
  );
}

/** The two seat backs in the bottom corners: nearer than the wall, so they are their own layer and move faster. */
function Seats({ g, className }: { g: Geo; className: string }) {
  const k = `s${g.vw}`;
  const wide = g === WIDE;
  const w = wide ? 236 : 150;
  const top = wide ? 556 : 584;
  const r = wide ? 52 : 38;
  const back = (c: number, inset: number) => {
    const x = c - w / 2 + inset;
    const q = r - inset;
    return `M${n1(x)} 3000V${n1(top + inset + q)}a${q} ${q} 0 0 1 ${q} -${q}h${n1(w - 2 * inset - 2 * q)}a${q} ${q} 0 0 1 ${q} ${q}V3000z`;
  };
  return (
    <svg className={className} viewBox={`0 0 ${g.vw} ${VH}`} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${k}seat`} gradientUnits="userSpaceOnUse" x1="0" y1={top} x2="0" y2={top + 190}>
          <stop offset="0" stopColor="#43a362" />
          <stop offset="0.45" stopColor="#226a3a" />
          <stop offset="1" stopColor="#123c22" />
        </linearGradient>
      </defs>
      {[g.wx - g.gap / 2, g.wx + g.ww + g.gap / 2].map((c) => (
        <g key={c}>
          <path d={back(c, -6)} fill="#000" fillOpacity="0.42" />
          <path d={back(c, 0)} fill={`url(#${k}seat)`} />
          <path d={back(c, 0)} fill="none" stroke="#fff" strokeOpacity="0.24" strokeWidth="1.2" />
          <path d={back(c, 9)} fill="none" stroke="#b5ff00" strokeOpacity="0.6" strokeWidth="1.2" strokeDasharray="5 4" />
          <path d={`M${n1(c - w / 2 + 20)} ${top + 62}h${w - 40}`} fill="none" stroke="#08200f" strokeOpacity="0.55" strokeWidth="2" />
        </g>
      ))}
    </svg>
  );
}

/* ------------------------------------------------------------ the console */

/** True once the element has been on screen, and whether it is on screen now. */
function useSeen<T extends HTMLElement>(threshold = 0.3) {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      setLive(e.isIntersecting);
      if (e.isIntersecting) setSeen(true);
    }, { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return { ref, seen, live };
}

/** `armed`: the visitor has arrived. Until then the console is behind the window and must not start its run. */
function Console({ armed }: { armed: boolean }) {
  const { ref, seen } = useSeen<HTMLDivElement>(0.35);
  const on = seen && armed;
  const total = HERO_TASKS.length;
  const last = total - 1;
  const [n, setN] = useState(0);
  const [ok, setOk] = useState(false);
  const file = SCENARIOS.main;

  useEffect(() => {
    if (!on || n >= last) return;
    if (reduced()) return setN(last);
    const id = window.setTimeout(() => setN((v) => v + 1), n === 0 ? 2000 : 850);
    return () => window.clearTimeout(id);
  }, [on, n, last]);

  const working = on && n < last;
  const statusOf = (i: number): StepStatus => (i < n ? "done" : i === n ? (i === last ? (ok ? "done" : "approval") : on ? "progress" : "waiting") : "waiting");
  const done = ok ? total : n;
  const filled = Math.round((done / total) * BAR);
  const headline = !on ? "ready" : working ? "working" : ok ? "approved" : "waiting for you";

  return (
    <div ref={ref} className={s.console}>
      <div className={s.consoleBar}>
        <OutlyMark size={16} tone="dark" />
        <span className="font-bold text-foreground">outlly-agent</span>
        <span className={s.consoleState} aria-live="polite">
          {headline}
        </span>
        <Tag className="ml-auto">Demo</Tag>
      </div>

      <div className="flex gap-3 px-3 pb-2.5 pt-3">
        <Thumb kind={file.thumb} className="w-[42px] shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] text-muted-foreground">
            <span className={s.lime} aria-hidden="true">
              +{" "}
            </span>
            {file.file}, {file.length}, sample file uploaded
          </p>
          <p className="mt-1 flex gap-[1ch] text-[13px] leading-snug text-foreground">
            <span className={s.lime} aria-hidden="true">
              $
            </span>
            <TypingText text={SHORT_INSTRUCTION} play={on} duration={1.7} className="min-w-0 flex-1" />
          </p>
        </div>
      </div>

      <ol className={cn(s.rule, "py-1.5")} aria-label="What the agent is doing">
        {HERO_TASKS.map((t, i) => {
          const st = statusOf(i);
          return (
            <li key={t} className={s.task} data-s={st}>
              <span className={st === "done" ? "text-[#7fe39b]" : st === "waiting" ? undefined : s.lime}>
                <Mark status={st} />
              </span>
              <span className="min-w-0 truncate">{t}</span>
              <i className={cn(s.lead, "max-[479px]:hidden")} aria-hidden="true" />
              <span className={cn("text-[11px] font-bold uppercase tracking-[0.06em] max-[479px]:sr-only", st === "approval" ? "bg-lime px-1.5 py-0.5 text-black" : st === "done" ? "text-[#7fe39b]" : st === "progress" ? "text-[#dcff85]" : undefined)}>{STATUS_LABEL[st]}</span>
            </li>
          );
        })}
      </ol>

      <div className={cn(s.rule, "flex min-h-[54px] items-center gap-3 px-3 py-2")}>
        <p className="min-w-0 flex-1 text-[12px] leading-snug text-muted-foreground">
          <span className="block whitespace-pre text-foreground" aria-hidden="true">
            [<span className={s.lime}>{"#".repeat(filled)}</span>
            {".".repeat(BAR - filled)}] {done}/{total}
          </span>
          {ok ? "Approved in this demo. Nothing was published." : "Nothing is scheduled until you approve."}
        </p>
        {ok ? (
          <button
            type="button"
            className={cn(s.btn, s.btnGhost, s.btnSm, "shrink-0")}
            onClick={() => {
              setOk(false);
              setN(0);
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Replay
          </button>
        ) : (
          <button type="button" className={cn(s.btn, s.btnLime, s.btnSm, "shrink-0")} disabled={n < last} onClick={() => setOk(true)}>
            Approve
          </button>
        )}
      </div>
    </div>
  );
}

/** A floating note: a file name, then what is in it. */
function Note({ at, name, children }: { at: string; name: string; children: React.ReactNode }) {
  return (
    <div className={cn(s.tile, s.note, at)} aria-hidden="true">
      <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-lime">{name}</p>
      <p className="mt-1.5 text-[12px] leading-snug text-white/85">{children}</p>
    </div>
  );
}

/* ------------------------------------------------------------ the hero */

export function AgentHero() {
  const signedIn = useSignedIn();
  const root = useRef<HTMLElement>(null);
  // What the shader reads every frame. One object for the life of the page: the shader keeps the reference.
  const drive = useRef({ day: 1, fly: 0, band: 0.3 });
  const [arrived, setArrived] = useState(false);
  const [live, setLive] = useState(true);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setLive(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useGSAP(
    () => {
      const el = root.current;
      if (!el) return;
      const q = (k: string) => el.querySelector<HTMLElement>(`[data-hero="${k}"]`);
      const stage = q("stage");
      const view = q("view");
      const sky = q("sky");
      const night = q("night");
      const hz = q("hz");
      const wall = q("wall");
      const seats = q("seats");
      const copy = q("copy");
      const land = q("land");
      const spot = q("spot");
      if (!stage || !view || !sky || !night || !hz || !wall || !seats || !copy || !land || !spot) return;
      const d = drive.current;
      // The horizon in the window, and the middle of the console, as the shader counts them (0 foot, 1 top).
      const horizon = () => 1 - hz.offsetTop / Math.max(1, view.offsetHeight);
      const centre = () => 1 - (spot.offsetTop + spot.offsetHeight / 2) / Math.max(1, land.offsetHeight);
      // How much the wall must grow for the window's glass to cover the whole screen, rounded corners included.
      // The words' box is exactly the window's box, so it is the thing to measure.
      const through = () => {
        const w = copy.offsetWidth;
        const h = copy.offsetHeight;
        const cy = copy.offsetTop + h / 2;
        const cut = 0.3 * 0.14 * Math.min(w, h);
        return 1.05 * Math.max(view.offsetWidth / 2 / Math.max(1, w / 2 - cut), Math.max(cy, view.offsetHeight - cy) / Math.max(1, h / 2 - cut));
      };

      const mm = gsap.matchMedia();
      mm.add(FLIGHT, () => {
        const mix = { k: 0 };
        let from = horizon();
        let to = centre();
        const apply = () => {
          d.band = from + (to - from) * mix.k;
        };
        const measure = () => {
          from = horizon();
          to = centre();
          apply();
        };
        const tl = gsap.timeline({
          defaults: { ease: "none", duration: 1 },
          onUpdate: apply,
          scrollTrigger: { trigger: el, start: "top top", end: "bottom bottom", scrub: 0.6, invalidateOnRefresh: true, onRefresh: measure },
        });
        tl.fromTo(copy, { autoAlpha: 1, y: 0, scale: 1 }, { autoAlpha: 0, y: -30, scale: 1.08, duration: AT.copy.span, ease: "power1.in" }, AT.copy.from)
          .fromTo(wall, { scale: 1 }, { scale: through, duration: AT.wall, ease: "power2.in" }, 0)
          .fromTo(seats, { scale: 1, yPercent: 0 }, { scale: () => through() * 2.2, yPercent: 6, duration: AT.seats, ease: "power2.in" }, 0)
          // Through the glass: its sheen and reflections go with the frame.
          .fromTo(wall, { autoAlpha: 1 }, { autoAlpha: 0, duration: 0.02 }, AT.wall - 0.02)
          .fromTo(seats, { autoAlpha: 1 }, { autoAlpha: 0, duration: 0.01 }, AT.seats)
          .fromTo(d, { fly: 0 }, { fly: 1, duration: 0.84, ease: "power1.inOut" }, 0.02)
          .fromTo(mix, { k: 0 }, { k: 1, duration: AT.band.span, ease: "power1.inOut" }, AT.band.from)
          .fromTo(d, { day: 1 }, { day: 0, duration: AT.dusk.span }, AT.dusk.from)
          // With no WebGL the picture is CSS: its night layer comes up instead. Either way the foot of the picture
          // thins out as the console lands, so the hero has no bottom edge.
          .fromTo(night, { opacity: 0 }, { opacity: 1, duration: AT.dusk.span }, AT.dusk.from)
          .fromTo(sky, { "--agp-fade": 0 }, { "--agp-fade": 1, duration: AT.land.span }, AT.land.from)
          .fromTo(land, { autoAlpha: 0, scale: 0.94, y: 28 }, { autoAlpha: 1, scale: 1, y: 0, duration: AT.land.span, ease: "power2.out" }, AT.land.from);
        measure();

        const arrive = ScrollTrigger.create({
          trigger: el,
          start: () => `top+=${Math.round(AT.run * (el.offsetHeight - stage.offsetHeight))} top`,
          onEnter: () => setArrived(true),
        });

        // A fine pointer leans the viewer a little: the wall slides against the cursor, the seats (nearer) further.
        // The drawings move, not their clipped layers, so no edge of the wall ever comes into view.
        let onMove: ((e: PointerEvent) => void) | undefined;
        let onLeave: (() => void) | undefined;
        if (window.matchMedia("(pointer: fine)").matches) {
          const opts = { duration: 0.9, ease: "power3.out" };
          const set = [
            { nodes: wall.querySelectorAll("svg"), dx: -7, dy: -4 },
            { nodes: seats.querySelectorAll("svg"), dx: -18, dy: -9 },
          ].map(({ nodes, dx, dy }) => ({ x: gsap.quickTo(nodes, "x", opts), y: gsap.quickTo(nodes, "y", opts), dx, dy }));
          onMove = (e) => {
            const nx = (e.clientX / window.innerWidth) * 2 - 1;
            const ny = (e.clientY / window.innerHeight) * 2 - 1;
            for (const p of set) {
              p.x(nx * p.dx);
              p.y(ny * p.dy);
            }
          };
          onLeave = () => {
            for (const p of set) {
              p.x(0);
              p.y(0);
            }
          };
          el.addEventListener("pointermove", onMove, { passive: true });
          el.addEventListener("pointerleave", onLeave, { passive: true });
        }
        let on = true;
        void document.fonts?.ready.then(() => on && ScrollTrigger.refresh());
        return () => {
          on = false;
          arrive.kill();
          tl.scrollTrigger?.kill();
          tl.kill();
          if (onMove) el.removeEventListener("pointermove", onMove);
          if (onLeave) el.removeEventListener("pointerleave", onLeave);
        };
      });
      mm.add(STILL, () => {
        // No flight: the day view stands still in the window and the console waits below it.
        const rest = () => {
          d.day = 1;
          d.fly = 0;
          d.band = horizon();
        };
        rest();
        setArrived(true);
        window.addEventListener("resize", rest);
        return () => window.removeEventListener("resize", rest);
      });
    },
    { scope: root },
  );

  return (
    <section ref={root} className={s.hero} aria-labelledby="agent-h1" data-live={live ? "1" : "0"}>
      <div data-hero="stage" className={s.stage}>
        <div data-hero="view" className={s.view}>
          <div data-hero="sky" className={s.sky} aria-hidden="true">
            <div data-hero="night" className={s.night} />
            <ShaderBackdrop drive={drive} />
          </div>
          <i data-hero="hz" className={s.hz} aria-hidden="true" />
          <div data-hero="wall" className={s.cabin}>
            <Wall g={WIDE} className={s.cabinWide} />
            <Wall g={TALL} className={s.cabinTall} />
          </div>
          <div data-hero="seats" className={s.cabin}>
            <Seats g={WIDE} className={s.cabinWide} />
            <Seats g={TALL} className={s.cabinTall} />
          </div>

          <div data-hero="copy" className={s.copy}>
            <p className={s.badge}>
              {HERO.eyebrow}
              <span className={s.caret} aria-hidden="true" />
            </p>
            <h1 id="agent-h1" className={cn("display", s.h1)}>
              <span>{HERO.lead}</span> {HERO.rest} <span className={cn("accent-serif", s.accentInk)}>{HERO.accent}</span>
            </h1>
            <p className={s.heroBody}>{HERO.body}</p>
            <div className={s.ask}>
              <span className={s.askTag}>Sample</span>
              <span className={s.askText}>
                <TypingText text={SHORT_INSTRUCTION} duration={2.4} />
              </span>
              {signedIn ? (
                <Link href={AGENT_PAGE.app} className={s.go}>
                  {HERO.primaryIn}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              ) : (
                <SignupCta next={AGENT_PAGE.app} label={HERO.primary} className={s.go}>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </SignupCta>
              )}
            </div>
            <a href="#demo" onClick={glideClick("demo")} className={s.hint}>
              {HERO.secondary}
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
        </div>

        <div data-hero="land" className={s.land}>
          <div className={s.landBand} aria-hidden="true" />
          <p className={s.landTag}>Sample run: one instruction, five jobs, your approval</p>
          <div data-hero="spot" className={s.landIn}>
            <div className={cn(s.tile, s.cube, s.tA)} aria-hidden="true">
              <PlatformGlyph platform="instagram" surface="dark" className="h-9 w-9" />
            </div>
            <Note at={s.tB} name="caption.txt">
              My 5-minute desk reset that makes Monday feel lighter.
            </Note>
            <Note at={s.tC} name="schedule">
              Tomorrow, 9:00 AM. Waits for your approval.
            </Note>
            <div className={cn(s.tile, s.cube, s.tD)} aria-hidden="true">
              <PlatformGlyph platform="youtube" surface="dark" className="h-9 w-9" />
            </div>
            <Note at={s.tE} name="inbox">
              3 replies drafted. 1 message needs you.
            </Note>
            <div className={cn(s.tile, s.cube, s.tF)} aria-hidden="true">
              <PlatformGlyph platform="facebook" surface="dark" className="h-9 w-9" />
            </div>
            <Console armed={arrived} />
          </div>
          <ul className={cn(s.landPills, "hidden max-w-[1176px] flex-wrap items-center justify-center gap-x-6 gap-y-2 md:flex")}>
            {HERO_STORY.map((x) => (
              <li key={x.no} className="flex items-center gap-2.5">
                <span className={s.pill}>
                  <span className={s.lime}>{x.no}</span>
                  {x.name}
                </span>
                <span className="text-[13px] leading-snug text-muted-foreground">{x.text}</span>
              </li>
            ))}
          </ul>
          <i className={s.landLine} aria-hidden="true" />
        </div>
      </div>
    </section>
  );
}
