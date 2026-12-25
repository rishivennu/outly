"use client";
import { directSrc, shouldReload } from "@/lib/client/media-src";
import { US, type Clip, type ProjectDoc } from "@/lib/editor/doc-core";
import { VIGNETTE_INNER, VIGNETTE_MAX, clamp01, cssFilter, frameAt, layerCorners, layerHit, soundAt, turnHandle, warmthRgb, type Layer, type MediaSize } from "@/lib/editor/frame-core";
import type { EditorFile } from "@/lib/editor/projects";
import { layoutText, textSvg } from "@/lib/editor/text-core";
import type { Clock } from "./clock";
import { fontCssFor, fontsReady, loadFonts } from "./fonts";
import type { MediaInfo } from "./store";

/**
 * R1563: the preview's engine, outside React. It draws lib/editor/frame-core's list of layers on a canvas each time
 * the playhead moves, and keeps the videos and the sound in step with it.
 *
 * VIDEO   one hidden <video> per clip on screen (and per clip about to start, so a cut does not stall). Paused, it
 *         is seeked to the exact source time; playing forwards, it runs at clip speed x play speed and is pulled
 *         back only when it drifts more than a fifth of a second. Backwards (J) it is seeked frame by frame, silent.
 *         The light copy is used when the media pipeline has one, else the file itself.
 * SOUND   through Web Audio: element -> gain (clip volume x track volume x fade) -> speakers, with a high-pass and
 *         a compressor in between when "enhance" is on (a stand-in for the export's own clean-up, close not equal).
 *         A file whose host refuses cross-origin reads is loaded the plain way instead and its level set on the
 *         element (so it can't go above 1).
 * TEXT    lib/editor/text-core's SVG, with the font files inside it, drawn as an image.
 * COLOUR  brightness, contrast, saturation, hue and blur with the canvas `filter`; warmth as a multiply fill and
 *         the vignette as a radial gradient on the clip's own pixels (frame-core's header has the numbers). A
 *         browser without canvas filters shows the clip as shot; the export is not affected.
 */

type Slot = {
  clipId: string;
  mediaId: string;
  /** The address asked for (the light copy or the file). */
  base: string;
  el: HTMLVideoElement;
  cors: boolean;
  /** The source time it should show, seconds. */
  want: number;
  node: MediaElementAudioSourceNode | null;
  gain: GainNode | null;
  fx: AudioNode[];
  enhance: boolean;
  usedAt: number;
  /** The time a stopped file was last sent to: one seek for each time asked, wherever the browser lands. */
  fixed?: number;
  reloadedAt?: number;
  dead: boolean;
};

type Pic = { img: HTMLImageElement; ok: boolean; url?: string };
type Want = { mediaId: string; srcUs: number; gain: number; enhance: boolean; live: boolean };

const IDLE_SLOTS = 4;
const WARM_US = 1.5 * US;
const TEXTS_MAX = 80;
const BLANK = "#16181c";
/** R1579: how far (CSS px) the turn handle sits from the top edge of what is selected. */
export const TURN_GAP = 26;

export class Player {
  doc: ProjectDoc | null = null;
  files: ReadonlyMap<string, EditorFile> = new Map();
  info: ReadonlyMap<string, MediaInfo> = new Map();
  sel: readonly string[] = [];
  /** Centre lines to show while a clip is dragged onto them. */
  guide = { x: false, y: false };
  /** The layers of the last frame drawn, bottom first. */
  layers: Layer[] = [];
  /** False when this browser can't filter a canvas: colour changes then show only in the export. */
  filters = true;

  private canvas: HTMLCanvasElement | null = null;
  // R1578: the canvas's width on screen (CSS px), told by the preview. Reading clientWidth on every frame forced a
  // layout each time, right after the timeline moved its playhead (172 ms over 5 s of playback at 4x throttling).
  private shownW = 0;
  private scratch: HTMLCanvasElement | null = null;
  private slots = new Map<string, Slot>();
  private pics = new Map<string, Pic>();
  private texts = new Map<string, Pic>();
  private lastText = new Map<string, Pic>();
  private blocks = new Map<string, { width: number; files: string[] }>();
  private sizes = new Map<string, MediaSize>();
  private byId = new Map<string, Clip>();
  private audio: AudioContext | null = null;
  private raf = 0;
  private tick = 0;
  private off: (() => void) | null = null;
  private lime = "#c5f04a";

  /** Touches nothing in the browser: the screen is first drawn on the server, where there is no document. */
  constructor(private clock: Clock) {}

  /** Starts following the clock. Runs again after dispose (React mounts every effect twice in development). */
  follow() {
    if (this.off) return;
    this.off = this.clock.on(() => {
      if (this.clock.playing) {
        this.sound();
        this.render();
      } else this.invalidate();
    });
    document.addEventListener("visibilitychange", this.hidden);
    this.invalidate();
  }

  private hidden = () => {
    // A hidden tab stops drawing but would keep playing sound.
    if (document.visibilityState === "hidden") this.clock.pause();
  };

  set(p: { doc: ProjectDoc; files: ReadonlyMap<string, EditorFile>; info: ReadonlyMap<string, MediaInfo>; sel: readonly string[] }) {
    if (p.doc !== this.doc) {
      this.byId.clear();
      for (const t of p.doc.tracks) for (const c of t.clips) this.byId.set(c.id, c);
    }
    this.doc = p.doc;
    this.files = p.files;
    this.info = p.info;
    this.sel = p.sel;
    this.invalidate();
  }

  attach(canvas: HTMLCanvasElement | null, width: number, height: number, shownW = 0) {
    this.canvas = canvas;
    this.shownW = shownW;
    if (!canvas) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    this.filters = !!ctx && "filter" in ctx;
    const lime = getComputedStyle(canvas).getPropertyValue("--lime").trim();
    if (lime) this.lime = `hsl(${lime})`;
    this.invalidate();
  }

  invalidate = () => {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  };

  dispose() {
    this.off?.();
    this.off = null;
    document.removeEventListener("visibilitychange", this.hidden);
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const s of this.slots.values()) this.close(s);
    this.slots.clear();
    for (const t of this.texts.values()) if (t.url) URL.revokeObjectURL(t.url);
    this.texts.clear();
    this.lastText.clear();
    void this.audio?.close().catch(() => undefined);
    this.audio = null;
    this.canvas = null;
  }

  /** The size a file shows at: what the media pipeline measured, else what the browser read, else the library's. */
  private lookup = (mediaId: string): MediaSize | null => {
    const i = this.info.get(mediaId);
    if (i?.width && i.height) return i;
    return this.sizes.get(mediaId) ?? this.files.get(mediaId) ?? null;
  };

  /** The top layer under a point (canvas pixels), for picking a clip by clicking the picture. */
  hit(x: number, y: number): Layer | null {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const l = this.layers[i]!;
      if (!l.ghost && layerHit(l, x, y)) return l;
    }
    return null;
  }

  /** A selected layer one of whose corners is within `tol` canvas pixels of the point: the handle that resizes it. */
  cornerHit(x: number, y: number, tol: number): Layer | null {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const l = this.layers[i]!;
      if (l.ghost || !this.sel.includes(l.clipId)) continue;
      if (layerCorners(l).some(([cx, cy]) => Math.hypot(cx - x, cy - y) <= tol)) return l;
    }
    return null;
  }

  /** R1579: a selected layer whose turn handle is within `tol` canvas pixels of the point. `gap` is TURN_GAP in canvas pixels. */
  turnHit(x: number, y: number, tol: number, gap: number): Layer | null {
    const doc = this.doc;
    if (!doc || this.sel.length !== 1) return null;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const l = this.layers[i]!;
      if (l.ghost || !this.sel.includes(l.clipId)) continue;
      const h = turnHandle(l, gap, doc.canvas.width, doc.canvas.height);
      if (Math.hypot(h.x - x, h.y - y) <= tol) return l;
    }
    return null;
  }

  /* ------------------------------------------------------------------ sound */

  /** Called from a tap or a key (Play), which is when a browser lets sound start. */
  private sound() {
    if (!this.audio) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        this.audio = new AC();
      } catch {
        return;
      }
    }
    if (this.audio.state === "suspended") void this.audio.resume().catch(() => undefined);
  }

  private wire(s: Slot) {
    if (!this.audio || !s.cors || s.node) return;
    try {
      s.node = this.audio.createMediaElementSource(s.el);
      s.gain = this.audio.createGain();
      s.gain.gain.value = 0;
      s.node.connect(s.gain);
      s.gain.connect(this.audio.destination);
    } catch {
      s.node = null;
      s.gain = null;
    }
  }

  private level(s: Slot, gain: number, enhance: boolean) {
    if (!s.gain || !this.audio) {
      const v = Math.min(1, Math.max(0, gain));
      if (s.el.volume !== v) s.el.volume = v;
      return;
    }
    s.gain.gain.value = Math.max(0, gain);
    if (enhance === s.enhance) return;
    s.enhance = enhance;
    s.gain.disconnect();
    for (const n of s.fx) n.disconnect();
    s.fx = [];
    if (!enhance) return void s.gain.connect(this.audio.destination);
    const hp = this.audio.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 90;
    const comp = this.audio.createDynamicsCompressor();
    comp.threshold.value = -24;
    comp.ratio.value = 4;
    comp.attack.value = 0.005;
    comp.release.value = 0.2;
    s.gain.connect(hp);
    hp.connect(comp);
    comp.connect(this.audio.destination);
    s.fx = [hp, comp];
  }

  /* ------------------------------------------------------------------ videos */

  private baseOf(mediaId: string): string | null {
    return this.info.get(mediaId)?.proxyUrl ?? this.files.get(mediaId)?.url ?? null;
  }

  private open(clipId: string, mediaId: string): Slot | null {
    const base = this.baseOf(mediaId);
    if (!base) return null;
    const old = this.slots.get(clipId);
    if (old && old.mediaId === mediaId && old.base === base) return old;
    if (old) this.close(old);
    const s = this.make(clipId, mediaId, base, true);
    this.slots.set(clipId, s);
    return s;
  }

  private make(clipId: string, mediaId: string, base: string, cors: boolean): Slot {
    const el = document.createElement("video");
    el.playsInline = true;
    el.setAttribute("playsinline", "");
    el.preload = "auto";
    if (cors) el.crossOrigin = "anonymous";
    const s: Slot = { clipId, mediaId, base, el, cors, want: 0, node: null, gain: null, fx: [], enhance: false, usedAt: this.tick, dead: false };
    el.addEventListener("loadedmetadata", () => {
      if (el.videoWidth && el.videoHeight) this.sizes.set(mediaId, { width: el.videoWidth, height: el.videoHeight });
      if (Math.abs(el.currentTime - s.want) > 0.01) el.currentTime = s.want;
      this.invalidate();
    });
    el.addEventListener("seeked", () => {
      // A browser may land on the nearest frame it can show, not the time asked: park() asks once, never in a loop.
      if (el.paused) this.park(s, 0.02);
      this.invalidate();
    });
    el.addEventListener("loadeddata", this.invalidate);
    el.addEventListener("canplay", this.invalidate);
    el.addEventListener("error", () => this.failed(s));
    void this.load(s);
    return s;
  }

  /** Sends a stopped file to the time it should show, once for each time. */
  private park(s: Slot, slack: number) {
    const el = s.el;
    if (el.readyState < 1 || el.seeking || s.fixed === s.want || Math.abs(el.currentTime - s.want) <= slack) return;
    s.fixed = s.want;
    el.currentTime = s.want;
  }

  private async load(s: Slot) {
    s.fixed = undefined;
    const src = await directSrc(s.base).catch(() => s.base);
    if (s.dead) return;
    s.el.src = src;
  }

  /** A file that won't load: once without cross-origin reads (some hosts refuse them), then again when its link has aged out. */
  private failed(s: Slot) {
    if (s.dead || this.slots.get(s.clipId) !== s) return;
    if (s.cors) {
      this.close(s);
      this.slots.set(s.clipId, this.make(s.clipId, s.mediaId, s.base, false));
      return;
    }
    const now = Date.now();
    if (!shouldReload(s.reloadedAt, now)) return;
    s.reloadedAt = now;
    void this.load(s);
  }

  private close(s: Slot) {
    s.dead = true;
    try {
      s.el.pause();
      s.node?.disconnect();
      s.gain?.disconnect();
      for (const n of s.fx) n.disconnect();
      s.el.removeAttribute("src");
      s.el.load();
    } catch {
      // Already gone.
    }
  }

  private start(s: Slot) {
    this.wire(s);
    const p = s.el.play();
    if (!p) return;
    p.catch((e: unknown) => {
      // A phone that refuses sound it was not tapped for: keep the picture moving, without this clip's sound.
      if ((e as Error)?.name !== "NotAllowedError" || s.dead || s.el.muted) return;
      s.el.muted = true;
      void s.el.play().catch(() => undefined);
    });
  }

  private sync(layers: Layer[]) {
    const doc = this.doc!;
    const t = this.clock.t;
    const fps = doc.canvas.fps;
    const forwards = this.clock.playing && this.clock.rate > 0;
    this.tick++;
    const want = new Map<string, Want>();
    for (const l of layers) if (l.kind === "video" && l.mediaId && l.srcUs !== null) want.set(l.clipId, { mediaId: l.mediaId, srcUs: l.srcUs, gain: 0, enhance: false, live: !l.ghost });
    for (const s of soundAt(doc, t)) {
      const w = want.get(s.clipId);
      if (w) {
        w.gain = s.gain;
        w.enhance = s.enhance;
      } else want.set(s.clipId, { mediaId: s.mediaId, srcUs: s.srcUs, gain: s.gain, enhance: s.enhance, live: true });
    }
    for (const [clipId, w] of want) {
      const s = this.open(clipId, w.mediaId);
      if (!s) continue;
      s.usedAt = this.tick;
      const el = s.el;
      s.want = w.srcUs / US;
      if (forwards && w.live) {
        const rate = Math.min(16, Math.max(0.1, (this.byId.get(clipId)?.speed ?? 1) * this.clock.rate));
        if (el.playbackRate !== rate) el.playbackRate = rate;
        s.fixed = undefined;
        if (el.readyState >= 1) {
          if (!el.seeking && Math.abs(el.currentTime - s.want) > Math.max(0.2, 0.2 * rate)) el.currentTime = s.want;
          if (el.paused) this.start(s);
        }
        this.level(s, w.gain, w.enhance);
      } else {
        if (!el.paused) el.pause();
        this.level(s, 0, w.enhance);
        this.park(s, 0.5 / fps);
      }
    }
    // The clips about to start get their file ready, parked on their first frame.
    for (const track of doc.tracks) {
      for (const c of track.clips) {
        if ((c.kind !== "video" && c.kind !== "audio") || !c.mediaId || want.has(c.id)) continue;
        if (c.start <= t || c.start - t > WARM_US) continue;
        const s = this.open(c.id, c.mediaId);
        if (!s) continue;
        s.usedAt = this.tick;
        s.want = (c.in ?? 0) / US;
        if (!s.el.paused) s.el.pause();
        this.level(s, 0, s.enhance);
        this.park(s, 0.5 / fps);
      }
    }
    // The rest stop; only a few stay loaded, for scrubbing back and forth over a cut.
    const idle = [...this.slots.values()].filter((s) => s.usedAt !== this.tick).sort((a, b) => b.usedAt - a.usedAt);
    idle.forEach((s, i) => {
      if (!s.el.paused) s.el.pause();
      this.level(s, 0, s.enhance);
      if (i >= IDLE_SLOTS || !this.byId.has(s.clipId)) {
        this.close(s);
        this.slots.delete(s.clipId);
      }
    });
  }

  /* ------------------------------------------------------------------ pictures and text */

  private pic(key: string, src: string | null | undefined, fallback?: string | null, mediaId?: string): Pic | null {
    if (!src) return null;
    let p = this.pics.get(key);
    if (p) return p;
    const img = new Image();
    img.decoding = "async";
    const made: Pic = { img, ok: false };
    p = made;
    img.onload = () => {
      made.ok = true;
      if (mediaId && !this.sizes.has(mediaId) && img.naturalWidth) this.sizes.set(mediaId, { width: img.naturalWidth, height: img.naturalHeight });
      this.invalidate();
    };
    img.onerror = () => {
      if (fallback && img.src !== fallback && !img.src.endsWith(fallback)) img.src = fallback;
    };
    img.src = src;
    this.pics.set(key, p);
    return p;
  }

  private textPic(l: Layer, k: number): Pic | null {
    const W = this.doc!.canvas.width;
    const text = l.text ?? "";
    const style = l.style ?? undefined;
    const id = `${W}|${JSON.stringify(style ?? null)}|${text}`;
    let block = this.blocks.get(id);
    if (!block) {
      if (this.blocks.size > 400) this.blocks.clear();
      const b = layoutText(text, style, W);
      block = { width: b.width, files: b.files };
      this.blocks.set(id, block);
    }
    // Sharp enough for the size it is shown at, in whole steps so an animation does not make a picture per frame.
    const q = Math.round(k * Math.min(4, Math.max(1, Math.ceil(l.w / Math.max(1, block.width) - 0.05))) * 1000) / 1000;
    const key = `${q}|${id}`;
    let p = this.texts.get(key);
    if (!p) {
      const files = block.files;
      if (!fontsReady(files)) {
        void loadFonts(files).then(() => {
          const old = this.texts.get(key);
          if (old?.url) URL.revokeObjectURL(old.url);
          this.texts.delete(key);
          this.invalidate();
        });
      }
      const made = textSvg(text, style, W, q, { fontCss: fontCssFor(files) });
      const url = URL.createObjectURL(new Blob([made.svg], { type: "image/svg+xml" }));
      const img = new Image();
      const pic: Pic = { img, ok: false, url };
      p = pic;
      img.onload = () => {
        pic.ok = true;
        this.lastText.set(l.clipId, pic);
        this.invalidate();
      };
      img.src = url;
      this.texts.set(key, p);
      if (this.texts.size > TEXTS_MAX) {
        const first = this.texts.entries().next().value as [string, Pic] | undefined;
        if (first && first[1] !== p) {
          this.texts.delete(first[0]);
          if (first[1].url && ![...this.lastText.values()].includes(first[1])) URL.revokeObjectURL(first[1].url);
        }
      }
    }
    // While a new picture loads (typing), the one before stays up.
    return p.ok ? p : (this.lastText.get(l.clipId) ?? null);
  }

  /* ------------------------------------------------------------------ drawing */

  render() {
    const cv = this.canvas;
    const doc = this.doc;
    if (!cv || !doc) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const k = cv.width / doc.canvas.width;
    const layers = frameAt(doc, this.clock.t, this.lookup);
    this.layers = layers;
    this.sync(layers);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    if (this.filters) ctx.filter = "none";
    ctx.fillStyle = doc.canvas.background;
    ctx.fillRect(0, 0, cv.width, cv.height);
    for (const l of layers) this.paint(ctx, l, k);
    this.marks(ctx, layers, k, cv);
  }

  private source(l: Layer, k: number): { src: CanvasImageSource; sw: number; sh: number } | null {
    if (l.kind === "video" && l.mediaId) {
      const el = this.slots.get(l.clipId)?.el;
      if (el && el.readyState >= 2 && el.videoWidth) return { src: el, sw: el.videoWidth, sh: el.videoHeight };
      const f = this.files.get(l.mediaId);
      const p = this.pic(`thumb:${l.mediaId}`, f?.thumbnailUrl);
      return p?.ok ? { src: p.img, sw: p.img.naturalWidth, sh: p.img.naturalHeight } : null;
    }
    if (l.kind === "image" && l.mediaId) {
      const f = this.files.get(l.mediaId);
      const p = this.pic(`file:${l.mediaId}`, f?.url ?? f?.thumbnailUrl, f?.thumbnailUrl, l.mediaId);
      return p?.ok ? { src: p.img, sw: p.img.naturalWidth, sh: p.img.naturalHeight } : null;
    }
    if (l.kind === "text") {
      const p = this.textPic(l, k);
      return p ? { src: p.img, sw: p.img.naturalWidth || 1, sh: p.img.naturalHeight || 1 } : null;
    }
    return null;
  }

  private blit(c: CanvasRenderingContext2D, l: Layer, s: { src: CanvasImageSource; sw: number; sh: number } | null, x: number, y: number, w: number, h: number) {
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
    if (l.kind === "text") return void c.drawImage(s.src, x, y, w, h);
    const cr = l.crop;
    c.drawImage(s.src, cr.l * s.sw, cr.t * s.sh, Math.max(1, (1 - cr.l - cr.r) * s.sw), Math.max(1, (1 - cr.t - cr.b) * s.sh), x, y, w, h);
  }

  private paint(ctx: CanvasRenderingContext2D, l: Layer, k: number) {
    const w = l.w * k;
    const h = l.h * k;
    if (w < 0.5 || h < 0.5 || l.opacity <= 0) return;
    const s = this.source(l, k);
    const f = this.filters ? l.filter : null;
    ctx.save();
    ctx.translate(l.cx * k, l.cy * k);
    if (l.rotation) ctx.rotate((l.rotation * Math.PI) / 180);
    if (l.flipH || l.flipV) ctx.scale(l.flipH ? -1 : 1, l.flipV ? -1 : 1);
    ctx.globalAlpha = clamp01(l.opacity);
    if (f && (f.warmth !== 0 || f.vignette > 0)) {
      // Warmth and the vignette touch only the clip's own pixels, so the clip is made on a side canvas first.
      const off = (this.scratch ??= document.createElement("canvas"));
      const ow = Math.min(2048, Math.max(1, Math.ceil(w)));
      const oh = Math.min(2048, Math.max(1, Math.ceil(h)));
      if (off.width !== ow) off.width = ow;
      if (off.height !== oh) off.height = oh;
      const o = off.getContext("2d");
      if (o) {
        o.setTransform(1, 0, 0, 1, 0, 0);
        o.globalCompositeOperation = "source-over";
        o.globalAlpha = 1;
        o.filter = "none";
        o.clearRect(0, 0, ow, oh);
        o.filter = cssFilter(f, 1, k);
        this.blit(o, l, s, 0, 0, ow, oh);
        o.filter = "none";
        if (f.warmth !== 0) {
          const [r, g, b] = warmthRgb(f.warmth);
          o.globalCompositeOperation = "multiply";
          o.fillStyle = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
          o.fillRect(0, 0, ow, oh);
          if (l.kind === "image" || l.kind === "text") {
            // The fill also coloured what was see-through: cut the clip's own shape back out.
            o.globalCompositeOperation = "destination-in";
            this.blit(o, l, s, 0, 0, ow, oh);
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
      }
    } else {
      if (this.filters) {
        const css = cssFilter(f, l.dim, k);
        if (css !== "none") ctx.filter = css;
      } else if (l.dim < 1) ctx.globalAlpha *= clamp01(l.dim);
      this.blit(ctx, l, s, -w / 2, -h / 2, w, h);
    }
    ctx.restore();
  }

  /** The editing marks over the picture: an outline with corner handles on what is selected, centre lines while dragging. */
  private marks(ctx: CanvasRenderingContext2D, layers: Layer[], k: number, cv: HTMLCanvasElement) {
    const px = Math.max(1, cv.width / Math.max(1, this.shownW || cv.clientWidth || cv.width));
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.strokeStyle = this.lime;
    ctx.fillStyle = this.lime;
    ctx.lineWidth = 2 * px;
    for (const l of layers) {
      if (l.ghost || !this.sel.includes(l.clipId)) continue;
      const pts = layerCorners(l);
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
      ctx.closePath();
      ctx.stroke();
      const r = 5 * px;
      for (const [x, y] of pts) ctx.fillRect(x * k - r, y * k - r, 2 * r, 2 * r);
      // R1579: the turn handle, a round knob on a short stalk from the top edge.
      if (this.sel.length === 1 && this.doc) {
        const h = turnHandle(l, (TURN_GAP * px) / k, this.doc.canvas.width, this.doc.canvas.height);
        ctx.beginPath();
        ctx.moveTo(h.ex * k, h.ey * k);
        ctx.lineTo(h.x * k, h.y * k);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(h.x * k, h.y * k, 6 * px, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.lineWidth = px;
    if (this.guide.x) {
      ctx.beginPath();
      ctx.moveTo(cv.width / 2, 0);
      ctx.lineTo(cv.width / 2, cv.height);
      ctx.stroke();
    }
    if (this.guide.y) {
      ctx.beginPath();
      ctx.moveTo(0, cv.height / 2);
      ctx.lineTo(cv.width, cv.height / 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}
