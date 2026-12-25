import { VIGNETTE_INNER, VIGNETTE_MAX, clamp01, cssFilter, warmthRgb, type Layer } from "@/lib/editor/frame-core";

/**
 * R1581: how one frame-core Layer is painted on a 2D canvas, shared by the preview (components/editor/player.ts) and
 * the device export (render.worker.ts), so the two make the same picture. Works on a page canvas and on an
 * OffscreenCanvas in a worker. `k` is the target's pixels per canvas pixel.
 */

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

/** A picture to draw from: its own size and a way to draw part of it (a video frame draws itself, turned upright). */
export type Pixels = {
  sw: number;
  sh: number;
  draw: (c: Ctx2D, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => void;
};

/** The grey a picture that has not loaded shows. */
export const BLANK = "#16181c";

export const imagePixels = (src: CanvasImageSource, sw: number, sh: number): Pixels => ({ sw, sh, draw: (c, sx, sy, w, h, dx, dy, dw, dh) => c.drawImage(src, sx, sy, w, h, dx, dy, dw, dh) });

/** The 2D `filter` is there (missing in some browsers, and off screen in some). */
export const hasFilter = (c: Ctx2D) => typeof (c as { filter?: unknown }).filter === "string";

/** The layer's pixels into the box x, y, w, h: a colour fills it, a text picture stretches over it, the rest is cropped first. */
export function blitLayer(c: Ctx2D, l: Layer, s: Pixels | null, x: number, y: number, w: number, h: number) {
  if (l.kind === "color") {
    c.fillStyle = l.color ?? "#000000";
    c.fillRect(x, y, w, h);
    return;
  }
  if (!s || !s.sw || !s.sh) {
    if (l.kind === "text") return;
    c.fillStyle = BLANK;
    c.fillRect(x, y, w, h);
    return;
  }
  if (l.kind === "text") return void s.draw(c, 0, 0, s.sw, s.sh, x, y, w, h);
  const cr = l.crop;
  s.draw(c, cr.l * s.sw, cr.t * s.sh, Math.max(1, (1 - cr.l - cr.r) * s.sw), Math.max(1, (1 - cr.t - cr.b) * s.sh), x, y, w, h);
}

/**
 * One layer, placed, turned, flipped and faded, with its colour changes when `filters` is on. Warmth and the
 * vignette touch only the clip's own pixels, so that clip is made on `scratch()` (a side canvas) first. `get` is
 * asked for the pixels only when the layer shows at all.
 */
export function paintLayer(ctx: Ctx2D, l: Layer, k: number, get: () => Pixels | null, filters: boolean, scratch: () => AnyCanvas | null) {
  const w = l.w * k;
  const h = l.h * k;
  if (w < 0.5 || h < 0.5 || l.opacity <= 0) return;
  const s = get();
  const f = filters ? l.filter : null;
  ctx.save();
  ctx.translate(l.cx * k, l.cy * k);
  if (l.rotation) ctx.rotate((l.rotation * Math.PI) / 180);
  if (l.flipH || l.flipV) ctx.scale(l.flipH ? -1 : 1, l.flipV ? -1 : 1);
  ctx.globalAlpha = clamp01(l.opacity);
  const off = f && (f.warmth !== 0 || f.vignette > 0) ? scratch() : null;
  const o = off ? (off.getContext("2d") as Ctx2D | null) : null;
  if (f && off && o) {
    const ow = Math.min(2048, Math.max(1, Math.ceil(w)));
    const oh = Math.min(2048, Math.max(1, Math.ceil(h)));
    if (off.width !== ow) off.width = ow;
    if (off.height !== oh) off.height = oh;
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.globalCompositeOperation = "source-over";
    o.globalAlpha = 1;
    o.filter = "none";
    o.clearRect(0, 0, ow, oh);
    o.filter = cssFilter(f, 1, k);
    blitLayer(o, l, s, 0, 0, ow, oh);
    o.filter = "none";
    if (f.warmth !== 0) {
      const [r, g, b] = warmthRgb(f.warmth);
      o.globalCompositeOperation = "multiply";
      o.fillStyle = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
      o.fillRect(0, 0, ow, oh);
      if (l.kind === "image" || l.kind === "text") {
        // The fill also coloured what was see-through: cut the clip's own shape back out.
        o.globalCompositeOperation = "destination-in";
        blitLayer(o, l, s, 0, 0, ow, oh);
      }
    }
    if (f.vignette > 0) {
      o.globalCompositeOperation = "source-atop";
      o.save();
      o.translate(ow / 2, oh / 2);
      o.scale(ow / 2, oh / 2);
      const g = o.createRadialGradient(0, 0, 0, 0, 0, Math.SQRT2);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(VIGNETTE_INNER, "rgba(0,0,0,0)");
      g.addColorStop(1, `rgba(0,0,0,${VIGNETTE_MAX * clamp01(f.vignette)})`);
      o.fillStyle = g;
      o.fillRect(-1, -1, 2, 2);
      o.restore();
    }
    if (l.dim < 1) ctx.filter = cssFilter(null, l.dim, k);
    ctx.drawImage(off, 0, 0, ow, oh, -w / 2, -h / 2, w, h);
  } else {
    if (filters) {
      const css = cssFilter(f, l.dim, k);
      if (css !== "none") ctx.filter = css;
    } else if (l.dim < 1) ctx.globalAlpha *= clamp01(l.dim);
    blitLayer(ctx, l, s, -w / 2, -h / 2, w, h);
  }
  ctx.restore();
}

/** The whole frame: the background, then every layer bottom to top. */
export function paintFrame(ctx: Ctx2D, width: number, height: number, background: string, layers: readonly Layer[], k: number, source: (l: Layer) => Pixels | null, filters: boolean, scratch: () => AnyCanvas | null) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  if (filters) ctx.filter = "none";
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  for (const l of layers) paintLayer(ctx, l, k, () => source(l), filters, scratch);
}
