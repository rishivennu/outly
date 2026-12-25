import { US, type ProjectDoc } from "@/lib/editor/doc-core";

/**
 * R1581: the export's sound, made on the device. It follows the server's mix (lib/editor/export-core.ts, "sound"):
 * every clip with sound on a track that is not muted is trimmed to its part of the file, sped with the pitch kept
 * (atempo there, WSOLA here), cleaned when Reduce noise is on (highpass 80 Hz, then noise and level), levelled by
 * volume x track volume (at most 4), faded in and out in straight lines, put at its place and summed with the
 * others, and the sum is held under 0.95 (alimiter there, a peak limiter here). 48 kHz stereo.
 *
 * Close to the server, not bit-identical: ffmpeg's afftdn is a spectral denoiser and loudnorm a dynamic leveller;
 * here Reduce noise is a downward expander under the clip's measured noise floor and one gain that brings the
 * clip's measured loudness (ITU BS.1770, gated) to -16 LUFS.
 *
 * Everything here streams: a clip is pulled a block at a time, so a long video never sits decoded in memory.
 */

export const RATE = 48_000;
export const CHANNELS = 2;
export const GAIN_MAX = 4;
export const LIMIT = 0.95;
export const ENHANCE_LUFS = -16;
export const ENHANCE_HIGHPASS_HZ = 80;

export type Part = {
  clipId: string;
  mediaId: string;
  /** Timeline place and length, microseconds. */
  start: number;
  dur: number;
  /** Where in the file it starts, microseconds. */
  in: number;
  speed: number;
  /** volume x track volume, at most GAIN_MAX. */
  gain: number;
  fadeIn: number;
  fadeOut: number;
  enhance: boolean;
};

/** The clips the mix hears, in the server's order: tracks top to bottom of the list, then by start. */
export function soundParts(doc: ProjectDoc, hasAudio: (mediaId: string) => boolean | null | undefined): Part[] {
  const out: Part[] = [];
  for (const track of doc.tracks) {
    if (track.muted) continue;
    for (const c of [...track.clips].sort((a, b) => a.start - b.start)) {
      if ((c.kind !== "video" && c.kind !== "audio") || !c.mediaId) continue;
      if (!hasAudio(c.mediaId)) continue;
      const gain = (c.volume ?? 1) * (track.volume ?? 1);
      if (!(gain > 0)) continue;
      out.push({ clipId: c.id, mediaId: c.mediaId, start: c.start, dur: c.dur, in: c.in ?? 0, speed: c.speed ?? 1, gain: Math.min(GAIN_MAX, gain), fadeIn: c.fadeIn ?? 0, fadeOut: c.fadeOut ?? 0, enhance: Boolean(c.enhance) });
    }
  }
  return out;
}

/** The fade level at a time inside the clip (straight lines, like afade's default). */
export function fadeAt(p: Pick<Part, "dur" | "fadeIn" | "fadeOut">, tl: number): number {
  let a = 1;
  if (p.fadeIn > 0) a *= Math.min(1, Math.max(0, tl / p.fadeIn));
  if (p.fadeOut > 0) a *= Math.min(1, Math.max(0, (p.dur - tl) / p.fadeOut));
  return a;
}

/** Samples at RATE for a timeline time. */
export const sampleAt = (us: number) => Math.round((us * RATE) / US);

/** The source seconds a part reads: from its `in`, `dur x speed` of the file. */
export function sourceSpan(p: Pick<Part, "in" | "dur" | "speed">): { from: number; to: number } {
  return { from: p.in / US, to: (p.in + p.dur * p.speed) / US };
}

/* ------------------------------------------------------------------ planes */

export type Planes = Float32Array[];

export const silence = (n: number, ch = CHANNELS): Planes => Array.from({ length: ch }, () => new Float32Array(n));

/** Any channel count to stereo: mono to both sides, more than two keeps the first two. */
export function toStereo(p: Planes): Planes {
  if (p.length === 2) return p;
  if (p.length === 1) return [p[0]!, p[0]!.slice()];
  if (p.length === 0) return silence(0);
  return [p[0]!, p[1]!];
}

function join(a: Float32Array, b: Float32Array): Float32Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const o = new Float32Array(a.length + b.length);
  o.set(a);
  o.set(b, a.length);
  return o;
}

/* ------------------------------------------------------------------ resample */

/** Any rate to `to`, streaming, by cubic (Catmull-Rom) interpolation. The same rate passes through untouched. */
export class Resampler {
  private ratio: number;
  private hist: Planes;
  /** The next output's input position, counted from hist[0]. */
  private pos = 1;
  constructor(
    readonly from: number,
    readonly to: number,
    readonly ch = CHANNELS,
  ) {
    this.ratio = from / to;
    this.hist = Array.from({ length: ch }, () => new Float32Array(1));
  }
  process(input: Planes): Planes {
    if (this.from === this.to) return input;
    const buf = input.map((x, i) => join(this.hist[i]!, x));
    const n = buf[0]!.length;
    const outLen = Math.max(0, Math.floor((n - 3 - this.pos) / this.ratio) + 1);
    const out = Array.from({ length: this.ch }, () => new Float32Array(outLen));
    let pos = this.pos;
    for (let j = 0; j < outLen; j++, pos += this.ratio) {
      const i = Math.floor(pos);
      const f = pos - i;
      for (let c = 0; c < this.ch; c++) {
        const x = buf[c]!;
        const y0 = x[i - 1] ?? x[i]!;
        const y1 = x[i]!;
        const y2 = x[i + 1]!;
        const y3 = x[i + 2]!;
        out[c]![j] = y1 + 0.5 * f * (y2 - y0 + f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0)));
      }
    }
    const keep = Math.max(0, Math.floor(pos) - 1);
    this.hist = buf.map((x) => x.slice(keep));
    this.pos = pos - keep;
    return out;
  }
}

/* ------------------------------------------------------------------ speed, pitch kept */

/**
 * WSOLA: frames of 30 ms laid down every 15 ms of output, each taken from near where the speed says, nudged (up to
 * 10 ms) to the spot that best continues the frame before. Speed 1 passes through untouched.
 */
export class Stretch {
  private n: number;
  private hop: number;
  private tol: number;
  private win: Float32Array;
  private buf: Planes;
  /** Absolute input index of buf[0]. */
  private base = 0;
  /** Where the next frame should be read from, absolute. */
  private ideal = 0;
  /** Where the last frame was read from, absolute; -1 before the first. */
  private last = -1;
  private ola: Planes;
  private ended = false;
  private fed = 0;
  private made = 0;
  constructor(
    readonly speed: number,
    readonly rate = RATE,
    readonly ch = CHANNELS,
  ) {
    this.n = 2 * Math.round(rate * 0.015);
    this.hop = this.n / 2;
    this.tol = Math.round(rate * 0.01);
    this.win = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.n);
    this.buf = Array.from({ length: ch }, () => new Float32Array(0));
    this.ola = Array.from({ length: ch }, () => new Float32Array(this.n));
  }
  get passThrough() {
    return Math.abs(this.speed - 1) < 0.005;
  }
  push(input: Planes) {
    this.fed += input[0]?.length ?? 0;
    this.buf = this.buf.map((b, i) => join(b, input[i] ?? new Float32Array(input[0]?.length ?? 0)));
  }
  /** No more input: what is left comes out with the next pull. */
  end() {
    if (this.ended) return;
    this.ended = true;
    if (!this.passThrough) this.buf = this.buf.map((b) => join(b, new Float32Array(this.n + 2 * this.tol)));
  }
  /** Everything that is ready. */
  pull(): Planes {
    if (this.passThrough) {
      const out = this.buf;
      this.buf = this.buf.map(() => new Float32Array(0));
      this.made += out[0]!.length;
      return out;
    }
    const chunks: Planes[] = [];
    const len = () => this.base + this.buf[0]!.length;
    const want = this.ended ? Math.round(this.fed / this.speed) : Infinity;
    while (this.made < want) {
      const lo = Math.max(this.base, Math.round(this.ideal) - this.tol);
      if (lo + this.n + 2 * this.tol > len()) break;
      const at = this.last < 0 ? Math.max(this.base, Math.round(this.ideal)) : this.best(lo, Math.round(this.ideal) + this.tol);
      const step = Array.from({ length: this.ch }, () => new Float32Array(this.hop));
      for (let c = 0; c < this.ch; c++) {
        const src = this.buf[c]!;
        const o = this.ola[c]!;
        const off = at - this.base;
        for (let i = 0; i < this.n; i++) o[i]! += src[off + i]! * this.win[i]!;
        step[c]!.set(o.subarray(0, this.hop));
        o.copyWithin(0, this.hop);
        o.fill(0, this.n - this.hop);
      }
      const take = Math.min(this.hop, want - this.made);
      chunks.push(take < this.hop ? step.map((s) => s.slice(0, take)) : step);
      this.made += take;
      this.last = at;
      this.ideal += this.hop * this.speed;
      const drop = Math.min(this.last + this.hop, Math.round(this.ideal) - this.tol) - this.base;
      if (drop > 4096) {
        this.buf = this.buf.map((b) => b.slice(drop));
        this.base += drop;
      }
    }
    if (chunks.length === 0) return silence(0, this.ch);
    const total = chunks.reduce((a, s) => a + s[0]!.length, 0);
    const out = silence(total, this.ch);
    let w = 0;
    for (const s of chunks) {
      for (let c = 0; c < this.ch; c++) out[c]!.set(s[c]!, w);
      w += s[0]!.length;
    }
    return out;
  }
  /** The read position in [lo, hi] whose start best matches how the last frame goes on. */
  private best(lo: number, hi: number): number {
    const ref = this.last + this.hop - this.base;
    const L = this.hop;
    const a = this.buf[0]!;
    const b = this.ch > 1 ? this.buf[1]! : a;
    let bestAt = lo;
    let bestScore = -Infinity;
    for (let p = lo; p <= hi; p += 2) {
      const off = p - this.base;
      let dot = 0;
      let en = 1e-9;
      for (let k = 0; k < L; k += 4) {
        const r = a[ref + k]! + b[ref + k]!;
        const x = a[off + k]! + b[off + k]!;
        dot += r * x;
        en += x * x;
      }
      const score = dot / Math.sqrt(en);
      if (score > bestScore) {
        bestScore = score;
        bestAt = p;
      }
    }
    return bestAt;
  }
}

/* ------------------------------------------------------------------ filters */

/** One second-order section, direct form I, one channel. */
export class Biquad {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(
    private b0: number,
    private b1: number,
    private b2: number,
    private a1: number,
    private a2: number,
  ) {}
  /** RBJ highpass. */
  static highpass(f: number, rate = RATE, q = Math.SQRT1_2): Biquad {
    const w = (2 * Math.PI * f) / rate;
    const al = Math.sin(w) / (2 * q);
    const cw = Math.cos(w);
    const a0 = 1 + al;
    return new Biquad((1 + cw) / 2 / a0, -(1 + cw) / a0, (1 + cw) / 2 / a0, (-2 * cw) / a0, (1 - al) / a0);
  }
  /** The two ITU BS.1770 K-weighting stages, at 48 kHz. */
  static kWeighting(): [Biquad, Biquad] {
    return [new Biquad(1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585), new Biquad(1, -2, 1, -1.99004745483398, 0.99007225036621)];
  }
  process(x: Float32Array, out: Float32Array = x): Float32Array {
    let { x1, x2, y1, y2 } = this;
    const { b0, b1, b2, a1, a2 } = this;
    for (let i = 0; i < x.length; i++) {
      const v = x[i]!;
      const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = v;
      y2 = y1;
      y1 = y;
      out[i] = y;
    }
    Object.assign(this, { x1, x2, y1, y2 });
    return out;
  }
}

/** Integrated loudness (ITU BS.1770: K-weighted, 400 ms blocks every 100 ms, gated at -70 LUFS and 10 LU under). */
export class Loudness {
  private k: [Biquad, Biquad][];
  private sub: number[] = [];
  private acc = 0;
  private n = 0;
  private step: number;
  constructor(
    readonly rate = RATE,
    readonly ch = CHANNELS,
  ) {
    this.k = Array.from({ length: ch }, () => Biquad.kWeighting());
    this.step = Math.round(rate / 10);
  }
  push(p: Planes) {
    const len = p[0]?.length ?? 0;
    const w = p.map((x, c) => {
      const [s1, s2] = this.k[c]!;
      return s2.process(s1.process(x, new Float32Array(x.length)));
    });
    for (let i = 0; i < len; i++) {
      let e = 0;
      for (let c = 0; c < w.length; c++) e += w[c]![i]! * w[c]![i]!;
      this.acc += e;
      if (++this.n === this.step) {
        this.sub.push(this.acc / this.n);
        this.acc = 0;
        this.n = 0;
      }
    }
  }
  /** LUFS, or -Infinity for silence or less than one block. */
  lufs(): number {
    const blocks: number[] = [];
    for (let i = 0; i + 4 <= this.sub.length; i++) blocks.push((this.sub[i]! + this.sub[i + 1]! + this.sub[i + 2]! + this.sub[i + 3]!) / 4);
    const L = (e: number) => -0.691 + 10 * Math.log10(e);
    const abs = blocks.filter((e) => e > 0 && L(e) > -70);
    if (!abs.length) return -Infinity;
    const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
    const kept = abs.filter((e) => L(e) > rel);
    return kept.length ? L(kept.reduce((a, b) => a + b, 0) / kept.length) : -Infinity;
  }
}

/** The gain that brings a measured loudness to the target, within +-20 dB; silence is left alone. */
export function levelGain(lufs: number, target = ENHANCE_LUFS): number {
  if (!Number.isFinite(lufs)) return 1;
  const db = Math.max(-20, Math.min(20, target - lufs));
  return Math.pow(10, db / 20);
}

/** The level that 10% of 50 ms stretches stay under: the clip's noise floor. Fed in blocks; read once at the end. */
export class Floor {
  private rms: number[] = [];
  private acc = 0;
  private n = 0;
  private step: number;
  constructor(readonly rate = RATE) {
    this.step = Math.round(rate / 20);
  }
  push(p: Planes) {
    const len = p[0]?.length ?? 0;
    for (let i = 0; i < len; i++) {
      let e = 0;
      for (const x of p) e += x[i]! * x[i]!;
      this.acc += e / p.length;
      if (++this.n === this.step) {
        this.rms.push(Math.sqrt(this.acc / this.n));
        this.acc = 0;
        this.n = 0;
      }
    }
  }
  floor(): number {
    if (!this.rms.length) return 0;
    const s = [...this.rms].sort((a, b) => a - b);
    return s[Math.floor(s.length * 0.1)]!;
  }
}

/**
 * Reduce noise: under `threshold` (the noise floor, doubled) the sound is turned down in proportion, to at most
 * -12 dB, opening in 5 ms and closing over 80 ms so words are not clipped.
 */
export class Gate {
  private env = 0;
  private g = 1;
  private att: number;
  private rel: number;
  private envA: number;
  constructor(
    readonly threshold: number,
    readonly rate = RATE,
    readonly floorGain = 0.25,
  ) {
    this.att = 1 - Math.exp(-1 / (0.005 * rate));
    this.rel = 1 - Math.exp(-1 / (0.08 * rate));
    this.envA = 1 - Math.exp(-1 / (0.01 * rate));
  }
  process(p: Planes): Planes {
    if (!(this.threshold > 0)) return p;
    const len = p[0]?.length ?? 0;
    for (let i = 0; i < len; i++) {
      let peak = 0;
      for (const x of p) peak = Math.max(peak, Math.abs(x[i]!));
      this.env += (peak - this.env) * this.envA;
      const want = this.env >= this.threshold ? 1 : Math.max(this.floorGain, this.env / this.threshold);
      this.g += (want - this.g) * (want > this.g ? this.att : this.rel);
      for (const x of p) x[i]! *= this.g;
    }
    return p;
  }
}

/** Keeps every sample at or under `limit`: down at once on a peak, back up over 50 ms. Works in place. */
export class Limiter {
  private g = 1;
  private rel: number;
  constructor(
    readonly limit = LIMIT,
    readonly rate = RATE,
  ) {
    this.rel = 1 - Math.exp(-1 / (0.05 * rate));
  }
  process(p: Planes): Planes {
    const len = p[0]?.length ?? 0;
    for (let i = 0; i < len; i++) {
      let peak = 0;
      for (const x of p) peak = Math.max(peak, Math.abs(x[i]!));
      const need = peak > this.limit ? this.limit / peak : 1;
      this.g = need < this.g ? need : this.g + (1 - this.g) * this.rel;
      const g = Math.min(this.g, need);
      if (g < 1) for (const x of p) x[i]! *= g;
    }
    return p;
  }
}

/** Adds `src` into `dst` from `at`, times gain x fade for the timeline time of each sample. */
export function addPart(dst: Planes, at: number, src: Planes, part: Pick<Part, "gain" | "dur" | "fadeIn" | "fadeOut">, tlFirstUs: number) {
  const n = Math.min(src[0]?.length ?? 0, (dst[0]?.length ?? 0) - at);
  const usPer = US / RATE;
  const flat = part.fadeIn <= 0 && part.fadeOut <= 0;
  for (let i = 0; i < n; i++) {
    const g = flat ? part.gain : part.gain * fadeAt(part, tlFirstUs + i * usPer);
    if (g === 0) continue;
    for (let c = 0; c < dst.length; c++) dst[c]![at + i]! += src[c]![i]! * g;
  }
}
