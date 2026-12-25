import { ASPECTS, DEFAULT_ASPECT, outSize, type Aspect } from "./settings-core";

/**
 * Reframing maths for 9:16, 1:1 and 16:9. A plan is what the creator (or auto-reframe) chose; `drawFor` gives the
 * one-rectangle view the editor preview and the in-tab render use; the server render turns Shot[] into a filter
 * graph (render-core.ts). Speaker tracking lives in auto-reframe (R1362) and only ever produces Shot[].
 */

export { ASPECTS, outSize, type Aspect };

export const REFRAME_MODES = ["auto", "crop", "pillarbox", "split"] as const;
export type ReframeMode = (typeof REFRAME_MODES)[number];

export interface ReframePlan {
  mode: ReframeMode;
  /** Horizontal position of the crop window, 0 = left edge, 1 = right edge, 0.5 = centre. */
  x: number;
  /** Vertical position for a source taller than the frame. */
  y: number;
  /** split: x centre of each speaker, 0..1 */
  a?: number;
  b?: number;
}

export type Layout = { kind: "crop"; x: number; y: number } | { kind: "blur" } | { kind: "split"; a: number; b: number };
/** One stretch of the clip with one framing. Seconds from the clip start; shots cover [0, duration) with no gaps. */
export interface Shot {
  from: number;
  to: number;
  layout: Layout;
}

export const DEFAULT_REFRAME: ReframePlan = { mode: "auto", x: 0.5, y: 0.5 };

const unit = (v: unknown, d: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : d;
};

/** Anything stored or posted -> a plan. An unknown or missing mode is "auto"; old `crop` and `pillarbox` keep theirs. */
export function reframeOf(input: unknown): ReframePlan {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const mode: ReframeMode = (REFRAME_MODES as readonly string[]).includes(o.mode as string) ? (o.mode as ReframeMode) : "auto";
  const plan: ReframePlan = { mode, x: unit(o.x, 0.5), y: unit(o.y, 0.5) };
  if (mode === "split") {
    plan.a = unit(o.a, 0.25);
    plan.b = unit(o.b, 0.75);
  }
  return plan;
}

export function parseReframe(raw: string | null | undefined): ReframePlan {
  if (!raw) return { ...DEFAULT_REFRAME };
  try {
    return reframeOf(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_REFRAME };
  }
}

/** The layout a manual plan gives for the whole clip (auto is decided at render time). */
/** Split layout: each speaker window is this share of the source's fitting height, its centre this far down (render and editor preview share them). */
export const SPLIT_ZOOM = 0.85;
export const SPLIT_Y = 0.35;
/** Split panels are stacked for 9:16 and 1:1, side by side for 16:9. */
export const splitStacked = (W: number, H: number) => H >= W;

export function layoutOf(plan: ReframePlan): Layout {
  if (plan.mode === "pillarbox") return { kind: "blur" };
  if (plan.mode === "split") return { kind: "split", a: plan.a ?? 0.25, b: plan.b ?? 0.75 };
  return { kind: "crop", x: plan.x, y: plan.y };
}

/** Shots repaired to cover [0, dur) with no gaps or overlaps, in order; empty or broken input -> one fallback shot. */
export function normalizeShots(shots: readonly Shot[] | null | undefined, dur: number, fallback: Layout): Shot[] {
  const D = Math.max(0, dur);
  const ok = (shots ?? [])
    .filter((s) => s && Number.isFinite(s.from) && Number.isFinite(s.to) && s.to > s.from && s.layout)
    .map((s) => ({ from: Math.max(0, Math.min(D, s.from)), to: Math.max(0, Math.min(D, s.to)), layout: s.layout }))
    .filter((s) => s.to - s.from > 0.001)
    .sort((a, b) => a.from - b.from);
  if (!ok.length) return [{ from: 0, to: D, layout: fallback }];
  const out: Shot[] = [];
  for (const s of ok) {
    const from = out.length ? out[out.length - 1].to : 0;
    if (s.to <= from) continue;
    out.push({ from, to: s.to, layout: s.layout });
  }
  out[out.length - 1].to = D;
  return out.filter((s) => s.to - s.from > 0.001);
}

export interface Draw {
  /** Source rectangle to read. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Destination rectangle on the output canvas (outSize(aspect)). */
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  /** For pillarbox: the source is also drawn blurred and scaled to fill the canvas behind the picture. */
  backdrop: boolean;
}

/**
 * The draw rectangles for one frame of a w x h source under the plan, on the canvas for `aspect`. Integer pixels,
 * never outside the source. `auto` and `split` preview as a crop at x (their real framing is decided by the render).
 */
export function drawFor(w: number, h: number, plan: ReframePlan, aspect: Aspect = DEFAULT_ASPECT): Draw {
  const W = Math.max(1, Math.floor(w));
  const H = Math.max(1, Math.floor(h));
  const { w: OW, h: OH } = outSize(aspect);
  const target = OW / OH;
  const src = W / H;
  if (plan.mode === "pillarbox" || Math.abs(src - target) < 0.01) {
    // Whole picture, fitted inside the frame; bars (or the blurred backdrop) fill the rest.
    const scale = Math.min(OW / W, OH / H);
    const dw = Math.round(W * scale);
    const dh = Math.round(H * scale);
    return { sx: 0, sy: 0, sw: W, sh: H, dx: Math.round((OW - dw) / 2), dy: Math.round((OH - dh) / 2), dw, dh, backdrop: plan.mode === "pillarbox" && Math.abs(src - target) >= 0.01 };
  }
  if (src > target) {
    // Wider than the frame: full height, a window slid by x.
    const sw = Math.max(1, Math.round(H * target));
    const sx = Math.round((W - sw) * plan.x);
    return { sx, sy: 0, sw, sh: H, dx: 0, dy: 0, dw: OW, dh: OH, backdrop: false };
  }
  // Taller than the frame: full width, a window slid by y.
  const sh = Math.max(1, Math.round(W / target));
  const sy = Math.round((H - sh) * plan.y);
  return { sx: 0, sy, sw: W, sh, dx: 0, dy: 0, dw: OW, dh: OH, backdrop: false };
}

/**
 * R1582: one split-screen window, the same one the server render cuts (render-core layoutGraph): a speaker crop,
 * stacked for tall and square frames, side by side for wide ones; it keeps 85% of the source's short side, sits a
 * little above the middle, and is centred on `centre` (0..1 across), clamped inside the picture. The editor preview
 * (view-core splitDraw) and the device render both read it.
 */
export function splitWindow(w: number, h: number, aspect: Aspect, centre: number) {
  const o = outSize(aspect);
  const W = Math.max(1, Math.floor(w));
  const H = Math.max(1, Math.floor(h));
  const stacked = splitStacked(o.w, o.h);
  const pw = stacked ? o.w : Math.round(o.w / 2);
  const ph = stacked ? Math.round(o.h / 2) : o.h;
  const target = pw / ph;
  let sw: number;
  let sh: number;
  if (W / H > target) {
    sh = Math.round(H * SPLIT_ZOOM);
    sw = Math.round(Math.min(W, sh * target));
  } else {
    sw = Math.round(W * SPLIT_ZOOM);
    sh = Math.round(Math.min(H, sw / target));
  }
  const c = Math.min(1, Math.max(0, Number.isFinite(centre) ? centre : 0.5));
  const sx = Math.round(Math.min(W - sw, Math.max(0, W * c - sw / 2)));
  const sy = Math.round(Math.min(H - sh, Math.max(0, (H - sh) * SPLIT_Y)));
  return { sx, sy, sw, sh, dx: 0, dy: 0, dw: pw, dh: ph, half: { w: pw, h: ph }, stacked };
}

/** How much of the source the crop keeps (1 = all), for the editor's note. */
export const keptShare = (w: number, h: number, plan: ReframePlan, aspect: Aspect = DEFAULT_ASPECT): number => {
  const d = drawFor(w, h, plan, aspect);
  return Math.round(((d.sw * d.sh) / (Math.max(1, Math.floor(w)) * Math.max(1, Math.floor(h)))) * 100) / 100;
};
