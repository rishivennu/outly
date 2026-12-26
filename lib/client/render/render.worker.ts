import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  Conversion,
  EncodedPacketSink,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  StreamTarget,
  UrlSource,
  VideoSampleSink,
  canEncodeAudio,
  canEncodeVideo,
  type InputAudioTrack,
  type InputVideoTrack,
  type StreamTargetChunk,
  type VideoSample,
} from "mediabunny";
import { EXPORT_P, US } from "@/lib/editor/doc-core";
import { VCODECS, BENCH_FRAMES, BENCH_H, BENCH_MAX_MS, BENCH_W } from "@/lib/render/caps-core";
import { frameAt, type Layer } from "@/lib/editor/frame-core";
import { AUDIO_BPS, KEEP_MS, MB_CODEC, encoderTripped, frameUs, packetCounts, videoBitrate, type CheckItem, type FromWorker, type Probe, type RenderSpec, type ScanResult, type SplitSource, type SplitSpec, type TextPics, type ToWorker } from "@/lib/render/job-core";
import { Biquad, CHANNELS, ENHANCE_HIGHPASS_HZ, Floor, Gate, Limiter, Loudness, RATE, Resampler, Stretch, addPart, levelGain, sampleAt, silence, soundParts, sourceSpan, toStereo, type Part, type Planes } from "@/lib/render/mix-core";
import { DEFAULT_MODE, Pacer, Rate, fullSpeedMs, type Lag } from "@/lib/render/modes-core";
import { hasFilter, imagePixels, paintFrame, type Pixels } from "./compose";

/**
 * R1581: the device export. Decodes each file a little at a time (mediabunny over WebCodecs), paints every frame
 * with the preview's own painter on an OffscreenCanvas, encodes it (the encoder picks hardware when it has it),
 * mixes the sound in blocks, and writes an MP4 with its index at the start straight into the browser's private
 * storage (OPFS), so neither the decoded video nor the finished file has to sit in memory.
 */

type Scope = { postMessage(m: FromWorker, transfer?: Transferable[]): void; addEventListener(t: "message", f: (e: MessageEvent<ToWorker>) => void): void };
const scope = self as unknown as Scope;
const post = (m: FromWorker, transfer?: Transferable[]) => scope.postMessage(m, transfer ?? []);

/** A problem with words for the person. Anything else is reported in general terms. */
class Problem extends Error {}
/** R1584: the encoder refused this exact frame; the page remembers it and doesn't offer it again. */
class EncoderProblem extends Problem {}
class Canceled extends Error {}

const DIR = "outlly-renders";
type SyncHandle = { write(d: BufferSource, o?: { at?: number }): number; flush(): void; close(): void; getSize(): number; truncate(n: number): void };
type FileH = FileSystemFileHandle & { createSyncAccessHandle?: () => Promise<SyncHandle> };
type DirH = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };

const opfsOk = () => typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function" && typeof FileSystemFileHandle !== "undefined" && "createSyncAccessHandle" in FileSystemFileHandle.prototype;

async function folder(): Promise<DirH> {
  const root = await navigator.storage.getDirectory();
  return (await root.getDirectoryHandle(DIR, { create: true })) as DirH;
}

/** Removes renders older than a day (and never the one named `keep`). */
async function sweep(keep?: string) {
  if (!opfsOk()) return;
  try {
    const dir = await folder();
    const now = Date.now();
    for await (const [name, h] of dir.entries()) {
      if (name === keep || h.kind !== "file") continue;
      try {
        const f = await (h as FileSystemFileHandle).getFile();
        if (now - f.lastModified > KEEP_MS) await dir.removeEntry(name);
      } catch {
        // A file another tab still writes can't be read or removed; the next sweep gets it.
      }
    }
  } catch {}
}

/* ------------------------------------------------------------------ what the device can do */

function filterWorks(): boolean {
  try {
    const c = new OffscreenCanvas(4, 4);
    const x = c.getContext("2d", { willReadFrequently: true });
    if (!x || !hasFilter(x)) return false;
    x.filter = "brightness(0.5)";
    x.fillStyle = "#ffffff";
    x.fillRect(0, 0, 4, 4);
    const v = x.getImageData(1, 1, 1, 1).data[0] ?? 255;
    return v > 90 && v < 170;
  } catch {
    return false;
  }
}

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));

async function probe(): Promise<Probe> {
  // Sound is checked on its own (audio.aac, and each file's track when it opens): some browsers make video but not sound.
  const webcodecs = typeof VideoEncoder !== "undefined" && typeof VideoDecoder !== "undefined" && typeof VideoFrame !== "undefined";
  let offscreen = false;
  try {
    offscreen = typeof OffscreenCanvas !== "undefined" && !!new OffscreenCanvas(2, 2).getContext("2d");
  } catch {}
  const encode: Probe["encode"] = { h264: {}, h265: {} };
  const decode: Probe["decode"] = { h264: false, h265: false, vp9: false, av1: false };
  const audio: Probe["audio"] = { aac: false, opus: false };
  if (webcodecs) {
    const yes = (p: Promise<boolean>) => p.catch(() => false);
    for (const codec of VCODECS)
      for (const p of EXPORT_P) {
        // Both ways up: some encoders take 1920 x 1080 and refuse 1080 x 1920.
        const sizes = [
          { width: even((p * 16) / 9), height: p },
          { width: p, height: even((p * 16) / 9) },
        ];
        const bitrate = videoBitrate({ p, codec, quality: "standard" }, 30);
        const all = async (o: object) => (await Promise.all(sizes.map((s) => yes(canEncodeVideo(MB_CODEC[codec], { ...s, bitrate, frameRate: 30, ...o }))))).every(Boolean);
        const ok = await all({});
        encode[codec][p] = { ok, hw: ok ? await all({ hardwareAcceleration: "prefer-hardware" }) : false };
      }
    const dec = (codec: string) => VideoDecoder.isConfigSupported({ codec }).then((r) => Boolean(r.supported)).catch(() => false);
    [decode.h264, decode.h265, decode.vp9, decode.av1] = await Promise.all([dec("avc1.640028"), dec("hvc1.1.6.L120.B0"), dec("vp09.00.40.08"), dec("av01.0.08M.08")]);
    audio.aac = await yes(canEncodeAudio("aac", { numberOfChannels: CHANNELS, sampleRate: RATE, bitrate: AUDIO_BPS }));
    audio.opus = await yes(canEncodeAudio("opus", { numberOfChannels: CHANNELS, sampleRate: RATE, bitrate: 128_000 }));
  }
  return { webcodecs, offscreen, canvasFilter: offscreen && filterWorks(), opfs: opfsOk(), encode, decode, audio };
}

/** R1584: the encoder's own answer for exact frames (a project's shape and frames a second), by key. */
async function check(items: CheckItem[]): Promise<Record<string, { ok: boolean; hw: boolean }>> {
  const out: Record<string, { ok: boolean; hw: boolean }> = {};
  for (const it of items) {
    const can = (o: object) => canEncodeVideo(MB_CODEC[it.codec], { width: it.width, height: it.height, bitrate: it.bitrate, frameRate: it.fps, ...o }).catch(() => false);
    const ok = typeof VideoEncoder !== "undefined" && (await can({}));
    out[it.key] = { ok, hw: ok ? await can({ hardwareAcceleration: "prefer-hardware" }) : false };
  }
  return out;
}

/** Frames a second drawn and encoded at 720p, over at most BENCH_FRAMES frames or BENCH_MAX_MS. */
async function bench(): Promise<number | null> {
  if (typeof VideoEncoder === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  const cv = new OffscreenCanvas(BENCH_W, BENCH_H);
  const g = cv.getContext("2d");
  if (!g) return null;
  const config: VideoEncoderConfig = { codec: "avc1.4d401f", width: BENCH_W, height: BENCH_H, bitrate: 3_000_000, framerate: 30, latencyMode: "quality" };
  const ok = await VideoEncoder.isConfigSupported(config).then((r) => r.supported, () => false);
  if (!ok) return null;
  let out = 0;
  let failed = false;
  const enc = new VideoEncoder({ output: () => void out++, error: () => void (failed = true) });
  enc.configure(config);
  const t0 = performance.now();
  let n = 0;
  try {
    while (n < BENCH_FRAMES && performance.now() - t0 < BENCH_MAX_MS && !failed) {
      const grad = g.createLinearGradient(0, 0, BENCH_W, BENCH_H);
      grad.addColorStop(0, `hsl(${(n * 6) % 360} 70% 40%)`);
      grad.addColorStop(1, `hsl(${(n * 6 + 180) % 360} 70% 30%)`);
      g.fillStyle = grad;
      g.fillRect(0, 0, BENCH_W, BENCH_H);
      for (let i = 0; i < 24; i++) {
        g.fillStyle = `hsl(${(i * 15 + n * 3) % 360} 80% 60%)`;
        g.fillRect((i * 97 + n * 11) % BENCH_W, (i * 53 + n * 7) % BENCH_H, 120, 80);
      }
      g.font = "bold 64px sans-serif";
      g.fillStyle = "#fff";
      g.fillText(`Outlly ${n}`, 80 + (n % 200), 360);
      const f = new VideoFrame(cv, { timestamp: Math.round((n * US) / 30) });
      enc.encode(f, { keyFrame: n % 60 === 0 });
      f.close();
      n++;
      while (enc.encodeQueueSize > 3) await new Promise((r) => setTimeout(r, 1));
    }
    await enc.flush();
  } catch {
    failed = true;
  } finally {
    try {
      enc.close();
    } catch {}
  }
  const ms = performance.now() - t0;
  if (failed || out === 0 || ms <= 0) return null;
  return Math.round((out / (ms / 1000)) * 10) / 10;
}

/* ------------------------------------------------------------------ links that run out */

const links = new Map<string, string>();
const waiting = new Map<string, (url: string) => void>();

/** Asks the page for a new signed link (they live minutes; a long render outlives one). */
function relink(id: string): Promise<string> {
  return new Promise((ok) => {
    waiting.set(id, ok);
    post({ type: "relink", id });
    setTimeout(() => {
      if (waiting.get(id) === ok) {
        waiting.delete(id);
        ok(links.get(id) ?? "");
      }
    }, 20_000);
  });
}

function fetchFor(id: string): typeof fetch {
  return async (_input, init) => {
    const res = await fetch(links.get(id)!, init);
    if (res.status !== 401 && res.status !== 403 && res.status !== 410) return res;
    void res.body?.cancel().catch(() => {});
    const fresh = await relink(id);
    if (fresh) links.set(id, fresh);
    return fetch(links.get(id)!, init);
  };
}

/* ------------------------------------------------------------------ the picture */

/** One clip's frames in order: the frame showing at each asked time, decoded once. */
class Channel {
  private it: AsyncGenerator<VideoSample, void, unknown>;
  private cur: VideoSample | null = null;
  private next: VideoSample | null = null;
  private ended = false;
  constructor(track: InputVideoTrack, fromSec: number) {
    this.it = new VideoSampleSink(track).samples(Math.max(0, fromSec));
  }
  private async pull(): Promise<VideoSample | null> {
    if (this.ended) return null;
    const r = await this.it.next();
    if (r.done) {
      this.ended = true;
      return null;
    }
    return r.value;
  }
  /** True when the clip asks for a time well before the frame it holds (it can only go forward). */
  behind(sec: number): boolean {
    return !!this.cur && sec < this.cur.timestamp - 0.25;
  }
  async at(sec: number): Promise<VideoSample | null> {
    if (!this.cur) this.cur = await this.pull();
    for (;;) {
      if (!this.next) this.next = await this.pull();
      if (this.next && this.next.timestamp <= sec + 1e-6) {
        this.cur?.close();
        this.cur = this.next;
        this.next = null;
        continue;
      }
      return this.cur;
    }
  }
  close() {
    this.cur?.close();
    this.next?.close();
    this.cur = this.next = null;
    void this.it.return(undefined).catch(() => {});
  }
}

const samplePixels = (s: VideoSample): Pixels => ({ sw: s.displayWidth, sh: s.displayHeight, draw: (c, sx, sy, sw, sh, dx, dy, dw, dh) => s.draw(c, sx, sy, sw, sh, dx, dy, dw, dh) });

/* ------------------------------------------------------------------ the sound */

/** One clip's sound at 48 kHz stereo, sped and cleaned, handed out a block at a time. */
class Voice {
  private it: AsyncGenerator<AudioSample, void, unknown> | null = null;
  private rs: Resampler;
  private st: Stretch;
  private hp: Biquad[] | null = null;
  private gate: Gate | null = null;
  private level = 1;
  private ready: Planes = silence(0);
  private done = false;
  /** The next source second expected, to fill a gap in the file with silence. */
  private expect: number;
  private span: { from: number; to: number };
  constructor(
    private part: Part,
    private track: InputAudioTrack,
    private rate: number,
  ) {
    this.rs = new Resampler(rate, RATE, CHANNELS);
    this.st = new Stretch(part.speed, RATE, CHANNELS);
    this.span = sourceSpan(part);
    this.expect = this.span.from;
  }
  /** Reduce noise measures the clip first: its loudness and its noise floor. */
  async open() {
    if (this.part.enhance) {
      const hp = [Biquad.highpass(ENHANCE_HIGHPASS_HZ), Biquad.highpass(ENHANCE_HIGHPASS_HZ)];
      const rs = new Resampler(this.rate, RATE, CHANNELS);
      const loud = new Loudness();
      const floor = new Floor();
      for await (const s of new AudioSampleSink(this.track).samples(this.span.from, this.span.to)) {
        const p = rs.process(this.trim(s));
        p.forEach((x, c) => hp[c]!.process(x));
        loud.push(p);
        floor.push(p);
      }
      this.level = levelGain(loud.lufs());
      this.hp = [Biquad.highpass(ENHANCE_HIGHPASS_HZ), Biquad.highpass(ENHANCE_HIGHPASS_HZ)];
      this.gate = new Gate(floor.floor() * 2);
    }
    this.expect = this.span.from;
    this.it = new AudioSampleSink(this.track).samples(this.span.from, this.span.to);
  }
  /** The part of a decoded sample inside the clip, as stereo planes at the file's rate; the sample is closed. */
  private trim(s: AudioSample): Planes {
    const sr = s.sampleRate;
    const n = s.numberOfFrames;
    const a = Math.max(0, Math.round((this.span.from - s.timestamp) * sr));
    const b = Math.min(n, Math.round((this.span.to - s.timestamp) * sr));
    const planes: Planes = [];
    if (b > a)
      for (let c = 0; c < s.numberOfChannels && c < 2; c++) {
        const x = new Float32Array(n);
        s.copyTo(x, { planeIndex: c, format: "f32-planar" });
        planes.push(x.subarray(a, b));
      }
    s.close();
    return toStereo(planes.length ? planes : silence(0, 1));
  }
  private add(p: Planes) {
    if (!p[0]?.length) return;
    if (this.hp) p.forEach((x, c) => this.hp![c]!.process(x));
    this.gate?.process(p);
    if (this.level !== 1) for (const x of p) for (let i = 0; i < x.length; i++) x[i]! *= this.level;
    this.ready = this.ready.map((r, c) => {
      const o = new Float32Array(r.length + p[c]!.length);
      o.set(r);
      o.set(p[c]!, r.length);
      return o;
    });
  }
  async take(n: number): Promise<Planes> {
    while (this.ready[0]!.length < n && !this.done) {
      const r = this.it ? await this.it.next() : { done: true as const, value: undefined };
      if (r.done) {
        this.st.end();
        this.add(this.st.pull());
        this.done = true;
        break;
      }
      const s = r.value;
      const gap = s.timestamp - this.expect;
      if (gap > 0.01) {
        const z = Math.round(gap * this.rate);
        this.st.push(this.rs.process(silence(z)));
      }
      this.expect = s.timestamp + s.duration;
      this.st.push(this.rs.process(this.trim(s)));
      this.add(this.st.pull());
    }
    const have = this.ready[0]!.length;
    const out = this.ready.map((r) => {
      const o = new Float32Array(n);
      o.set(r.subarray(0, Math.min(n, have)));
      return o;
    });
    this.ready = this.ready.map((r) => r.slice(Math.min(n, have)));
    return out;
  }
  close() {
    void this.it?.return(undefined).catch(() => {});
    this.it = null;
  }
}

const BLOCK = RATE / 10;

/** The mix, a block at a time, held under the limit, into the output's sound track. */
class Mixer {
  private voices = new Map<string, Voice>();
  private mixed = 0;
  private lim = new Limiter();
  constructor(
    private parts: Part[],
    private tracks: Map<string, { track: InputAudioTrack; rate: number }>,
    private out: AudioSampleSource,
    private total: number,
  ) {}
  async to(end: number) {
    end = Math.min(end, this.total);
    while (this.mixed < end) {
      const n = Math.min(BLOCK, end - this.mixed);
      const block = silence(n);
      for (const p of this.parts) {
        const p0 = sampleAt(p.start);
        const p1 = sampleAt(p.start + p.dur);
        if (p1 <= this.mixed || p0 >= this.mixed + n) continue;
        let v = this.voices.get(p.clipId);
        if (!v) {
          const t = this.tracks.get(p.mediaId);
          if (!t) continue;
          v = new Voice(p, t.track, t.rate);
          await v.open();
          this.voices.set(p.clipId, v);
        }
        const from = Math.max(this.mixed, p0);
        const to = Math.min(this.mixed + n, p1);
        addPart(block, from - this.mixed, await v.take(to - from), p, ((from - p0) * US) / RATE);
        if (to >= p1) {
          v.close();
          this.voices.delete(p.clipId);
        }
      }
      this.lim.process(block);
      const data = new Float32Array(n * CHANNELS);
      block.forEach((x, c) => data.set(x, c * n));
      const s = new AudioSample({ data, format: "f32-planar", numberOfChannels: CHANNELS, sampleRate: RATE, timestamp: this.mixed / RATE });
      await this.out.add(s);
      s.close();
      this.mixed += n;
    }
  }
  close() {
    for (const v of this.voices.values()) v.close();
    this.voices.clear();
  }
}

/* ------------------------------------------------------------------ one render */

let canceled = false;
let busy = false;
/** R1584: how busy the page says it is; the render rests between frames by it and by its mode. */
let lag: Lag = 0;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** The render in progress: its output, and its file in private storage while it is open. */
let current: { output: Output; handle: SyncHandle | null } | null = null;

async function loadImage(url: string): Promise<ImageBitmap | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await createImageBitmap(await res.blob());
  } catch {
    return null;
  }
}

/** Lets go of a render that stopped: its output, its open file, and what it had written. */
async function letGo(name: string) {
  const c = current;
  current = null;
  await c?.output.cancel().catch(() => {});
  try {
    c?.handle?.close();
  } catch {}
  await drop(name);
}

/** One go at a render; the files it opened are let go however it ends. */
async function attempt(spec: RenderSpec, texts: TextPics, stills: TextPics, began: number, again: boolean) {
  const inputs: Input[] = [];
  try {
    await make(spec, texts, inputs, stills, began, again);
  } finally {
    for (const input of inputs)
      try {
        input.dispose();
      } catch {}
  }
}

/**
 * One render. When the browser's encoder gives up part-way (encoderTripped), it starts over once with the software
 * encoder: slower, and it doesn't depend on the graphics chip that just stopped. A second stop is the error.
 */
async function render(spec: RenderSpec, texts: TextPics, stills: TextPics) {
  // The time the person waited: a second go counts the first one too.
  const began = performance.now();
  try {
    try {
      await attempt(spec, texts, stills, began, false);
    } catch (err) {
      if (canceled || !encoderTripped((err as Error)?.name)) throw err;
      console.warn("device render: the encoder stopped, starting again with the software encoder", err);
      await letGo(spec.file);
      await attempt(spec, texts, stills, began, true);
    }
  } finally {
    for (const b of Object.values(texts)) b.close();
    for (const b of Object.values(stills)) b.close();
  }
}

type Accel = "prefer-hardware" | "prefer-software" | null;

async function make(spec: RenderSpec, texts: TextPics, inputs: Input[], stills: TextPics, began: number, again: boolean) {
  const t0 = performance.now();
  const { doc, width: W, height: H, fps, frames } = spec;
  const k = W / doc.canvas.width;
  post({ type: "progress", stage: "preparing", done: 0, frames, again });
  await sweep(spec.file);

  // The encoder is asked again for this exact size: what it said for the usual sizes is not a promise.
  const mb = MB_CODEC[spec.codec];
  let accel: Accel = again ? "prefer-software" : spec.hw ? "prefer-hardware" : null;
  const encOk = (a: Accel) => canEncodeVideo(mb, { width: W, height: H, bitrate: spec.videoBps, frameRate: fps, ...(a ? { hardwareAcceleration: a } : {}) }).catch(() => false);
  if (!(await encOk(accel))) {
    accel = null;
    if (!(await encOk(null))) throw new EncoderProblem("This device's video encoder doesn't take this size. Pick a smaller size, or make it on Outlly's servers.");
  }

  const pictures = new Map<string, InputVideoTrack>();
  const sounds = new Map<string, { track: InputAudioTrack; rate: number }>();
  const sizes = new Map<string, { width: number; height: number }>();
  const images = new Map<string, ImageBitmap>();
  // Files whose sound the mix uses: one this browser can't read stops the render, never a silent video.
  const heard = new Set(soundParts(doc, () => true).map((p) => p.mediaId));
  for (const m of Object.values(spec.media)) {
    links.set(m.id, m.url);
    if (canceled) throw new Canceled();
    if (m.kind === "image") {
      const b = stills[m.id] ?? (await loadImage(m.url));
      if (b) {
        images.set(m.id, b);
        sizes.set(m.id, { width: b.width, height: b.height });
      }
      continue;
    }
    const input = new Input({ source: new UrlSource(m.url, { fetchFn: fetchFor(m.id) }), formats: ALL_FORMATS });
    inputs.push(input);
    try {
      if (m.kind === "video") {
        const vt = await input.getPrimaryVideoTrack();
        if (vt) {
          if (!(await vt.canDecode())) throw new Problem(`This browser can't read the video in ${m.name}. Make the export on Outlly's servers instead.`);
          pictures.set(m.id, vt);
          sizes.set(m.id, { width: await vt.getDisplayWidth(), height: await vt.getDisplayHeight() });
        }
      }
      const at = await input.getPrimaryAudioTrack();
      if (at) {
        if (await at.canDecode()) sounds.set(m.id, { track: at, rate: at.sampleRate });
        else if (heard.has(m.id)) throw new Problem(`This browser can't read the sound in ${m.name}. Make the export on Outlly's servers instead.`);
      }
    } catch (e) {
      if (e instanceof Problem) throw e;
      throw new Problem(`${m.name} couldn't be opened on this device. Check your connection and try again.`);
    }
  }

  let handle: SyncHandle | null = null;
  const useOpfs = opfsOk();
  const counts = packetCounts(frames, fps);
  let target: StreamTarget | BufferTarget;
  if (useOpfs) {
    const dir = await folder();
    const fh = (await dir.getFileHandle(spec.file, { create: true })) as FileH;
    handle = await fh.createSyncAccessHandle!();
    handle.truncate(0);
    const h = handle;
    target = new StreamTarget(
      new WritableStream<StreamTargetChunk>({
        write(c) {
          h.write(c.data, { at: c.position });
        },
      }),
    );
  } else target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: useOpfs ? "reserve" : "in-memory" }), target });
  current = { output, handle };

  const cv = new OffscreenCanvas(W, H);
  const ctx = cv.getContext("2d", { alpha: false });
  if (!ctx) throw new Problem("This browser couldn't draw the video. Make it on Outlly's servers instead.");
  const filters = filterWorks();
  const mode = spec.mode ?? DEFAULT_MODE;
  // The pacer hears every frame the encoder finishes: that, not the frames going in, is the device's real speed.
  const pacer = new Pacer(mode);
  const video = new CanvasSource(cv, {
    codec: mb,
    bitrate: spec.videoBps,
    keyFrameInterval: 2,
    latencyMode: "quality",
    ...(accel ? { hardwareAcceleration: accel } : {}),
    onEncodedPacket: () => pacer.out(performance.now()),
  });
  output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: counts.video });
  if (!spec.audio && sounds.size && soundParts(doc, (id) => sounds.has(id)).length) throw new Problem("This browser can't make AAC sound, the kind every app plays. Make the export on Outlly's servers instead.");
  const sound = spec.audio ? new AudioSampleSource({ codec: "aac", bitrate: spec.audioBps }) : null;
  if (sound) output.addAudioTrack(sound, { maximumPacketCount: counts.audio });
  await output.start();

  const total = sampleAt(frameUs(frames, fps));
  const mixer = sound ? new Mixer(soundParts(doc, (id) => sounds.has(id)), sounds, sound, total) : null;
  const channels = new Map<string, Channel>();
  const lookup = (id: string) => sizes.get(id) ?? spec.media[id] ?? null;
  let scratch: OffscreenCanvas | null = null;
  const textPix = new Map<string, Pixels>();
  for (const [id, b] of Object.entries(texts)) textPix.set(id, imagePixels(b, b.width, b.height));
  const imagePix = new Map<string, Pixels>();
  for (const [id, b] of images) imagePix.set(id, imagePixels(b, b.width, b.height));

  let lastPost = 0;
  const rate = new Rate();
  /** The frames that took a rest: the rests, those frames' whole slots, and how many. */
  const rested = { ms: 0, slotMs: 0, frames: 0 };
  try {
    for (let i = 0; i < frames; i++) {
      if (canceled) throw new Canceled();
      const f0 = performance.now();
      const t = frameUs(i, fps);
      const layers = frameAt(doc, t, lookup);
      const frameOf = new Map<string, Pixels | null>();
      const used = new Set<string>();
      for (const l of layers) {
        if (l.kind !== "video" || !l.mediaId || l.srcUs === null) continue;
        const track = pictures.get(l.mediaId);
        if (!track) continue;
        used.add(l.clipId);
        let ch = channels.get(l.clipId);
        if (ch?.behind(l.srcUs / US)) {
          ch.close();
          ch = undefined;
        }
        if (!ch) {
          ch = new Channel(track, l.srcUs / US);
          channels.set(l.clipId, ch);
        }
        const s = await ch.at(l.srcUs / US);
        frameOf.set(l.clipId, s ? samplePixels(s) : null);
      }
      for (const [id, ch] of channels)
        if (!used.has(id)) {
          ch.close();
          channels.delete(id);
        }
      const source = (l: Layer): Pixels | null => {
        if (l.kind === "video") return frameOf.get(l.clipId) ?? null;
        if (l.kind === "image" && l.mediaId) return imagePix.get(l.mediaId) ?? null;
        if (l.kind === "text") return textPix.get(l.clipId) ?? null;
        return null;
      };
      paintFrame(ctx, W, H, doc.canvas.background, layers, k, source, filters, () => (scratch ??= new OffscreenCanvas(1, 1)));
      await video.add(i / fps, 1 / fps);
      if (mixer) await mixer.to(sampleAt(t + US / 2));
      const now = performance.now();
      if (now - lastPost > 250 || i === frames - 1) {
        lastPost = now;
        post({ type: "progress", stage: "rendering", done: i + 1, frames, rate: rate.push(now, i + 1), again });
      }
      // The rest this mode takes after the frame (none at full speed), cut short by nothing: it is at most 300 ms.
      const rest = i === frames - 1 ? 0 : pacer.after(now - f0, lag, now);
      if (rest > 0) {
        await sleep(rest);
        const end = performance.now();
        rested.ms += end - now;
        rested.slotMs += end - f0;
        rested.frames++;
      }
    }
    if (mixer) await mixer.to(total);
  } finally {
    mixer?.close();
    for (const ch of channels.values()) ch.close();
    channels.clear();
  }
  post({ type: "progress", stage: "finishing", done: frames, frames, again });
  video.close();
  sound?.close();
  await output.finalize();
  for (const b of images.values()) b.close();
  const ms = Math.round(performance.now() - t0);
  const workMs = fullSpeedMs(ms, rested, pacer.full);
  // `whole` is what "Made in" shows; `workMs` is this go alone, which is what the device's speed is learned from.
  const whole = Math.round(performance.now() - began);
  if (handle) {
    handle.flush();
    const bytes = handle.getSize();
    handle.close();
    current = null;
    post({ type: "done", file: spec.file, bytes, ms: whole, frames, workMs });
  } else {
    const buffer = (target as BufferTarget).buffer!;
    current = null;
    post({ type: "done", file: spec.file, bytes: buffer.byteLength, ms: whole, frames, buffer, workMs }, [buffer]);
  }
}

/* ------------------------------------------------------------------ R1590: the Clipper's split */

const sourceOf = (src: SplitSource) => {
  if (src.kind === "blob") return new BlobSource(src.blob);
  links.set(src.id, src.url);
  return new UrlSource(src.url, { fetchFn: fetchFor(src.id) });
};

const scanStop = new Set<string>();

/**
 * Key frames from the file's index alone (no picture is decoded), and the soundtrack's loudness a few times a second
 * from its decoded sound, a block at a time: a two-hour video never sits in memory.
 */
async function scan(id: string, src: SplitSource, hz: number, wantLevels: boolean): Promise<ScanResult> {
  const input = new Input({ source: sourceOf(src), formats: ALL_FORMATS });
  try {
    const vt = await input.getPrimaryVideoTrack();
    const at = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration();
    const mp4 = new Mp4OutputFormat().getSupportedCodecs() as string[];
    const video = vt?.codec ?? null;
    const audio = at?.codec ?? null;
    const copyable = !!video && mp4.includes(video) && (!at || (!!audio && mp4.includes(audio)));
    let keyframes: number[] | null = null;
    if (vt) {
      try {
        const sink = new EncodedPacketSink(vt);
        const out: number[] = [];
        let k = await sink.getFirstKeyPacket({ metadataOnly: true });
        while (k && out.length < 100_000) {
          if (scanStop.has(id)) throw new Canceled();
          out.push(Math.round(k.timestamp * 1000) / 1000);
          k = await sink.getNextKeyPacket(k, { metadataOnly: true });
        }
        keyframes = out;
      } catch (e) {
        if (e instanceof Canceled) throw e;
        keyframes = null;
      }
    }
    let levels: Float32Array | null = null;
    if (wantLevels && at && hz > 0 && duration > 0 && (await at.canDecode())) {
      const n = Math.max(1, Math.ceil(duration * hz));
      levels = new Float32Array(n);
      let buf = new Float32Array(0);
      let lastPost = 0;
      for await (const s of new AudioSampleSink(at).samples()) {
        try {
          if (scanStop.has(id)) throw new Canceled();
          const frames = s.numberOfFrames;
          if (buf.length < frames) buf = new Float32Array(frames);
          s.copyTo(buf, { planeIndex: 0, format: "f32-planar" });
          const rate = s.sampleRate;
          const t0 = s.timestamp;
          // Every fourth sample is plenty to find a peak, and a quarter of the work.
          for (let i = 0; i < frames; i += 4) {
            const b = Math.floor((t0 + i / rate) * hz);
            if (b < 0 || b >= n) continue;
            const v = buf[i]! < 0 ? -buf[i]! : buf[i]!;
            if (v > levels[b]!) levels[b] = v;
          }
          const now = performance.now();
          if (now - lastPost > 250) {
            lastPost = now;
            post({ type: "scan-progress", id, p: Math.min(0.99, Math.max(0, t0 / duration)) });
          }
        } finally {
          s.close();
        }
      }
    }
    return { duration, width: vt ? await vt.getDisplayWidth() : 0, height: vt ? await vt.getDisplayHeight() : 0, video, audio, copyable, keyframes, levels, hz };
  } finally {
    scanStop.delete(id);
    try {
      input.dispose();
    } catch {}
  }
}

/** The part in progress, so "cancel" can stop it. */
let conversion: Conversion | null = null;

/**
 * One part to its own MP4. With `copy`, the original's packets go across untouched (no quality lost, about as fast as
 * the file reads); otherwise the part is decoded and encoded again from exactly its first frame, at `video`'s size.
 */
async function split(spec: SplitSpec) {
  const t0 = performance.now();
  post({ type: "split-progress", file: spec.file, p: 0 });
  await sweep(spec.file);
  const input = new Input({ source: sourceOf(spec.src), formats: ALL_FORMATS });
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) throw new Problem("This file has no picture to split.");
    if (!spec.copy && !(await vt.canDecode())) throw new Problem("This browser can't read this video's picture. Try Chrome or Edge on a computer.");
    let handle: SyncHandle | null = null;
    const useOpfs = opfsOk();
    let target: StreamTarget | BufferTarget;
    if (useOpfs) {
      const fh = (await (await folder()).getFileHandle(spec.file, { create: true })) as FileH;
      handle = await fh.createSyncAccessHandle!();
      handle.truncate(0);
      const h = handle;
      target = new StreamTarget(
        new WritableStream<StreamTargetChunk>({
          write(c) {
            h.write(c.data, { at: c.position });
          },
        }),
      );
    } else target = new BufferTarget();
    // The index goes at the end when the file streams to storage: its size isn't known before the copy is done.
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: useOpfs ? false : "in-memory" }), target });
    current = { output, handle };
    const v = spec.video;
    const c = await Conversion.init({
      input,
      output,
      tracks: "primary",
      trim: { start: spec.start, end: spec.end },
      copy: spec.copy ? { mode: "preferred", boundaryPolicy: "expand", boundaryTolerance: 0.1 } : false,
      video: v ? { codec: "avc", width: v.width, height: v.height, fit: "contain", quality: QUALITY_HIGH, keyFrameInterval: 2, forceTranscode: true, ...(v.hw ? { hardwareAcceleration: "prefer-hardware" as const } : {}) } : undefined,
      audio: spec.copy ? undefined : { codec: "aac", bitrate: spec.audioBps, forceTranscode: true },
      showWarnings: false,
    });
    if (!c.isValid) throw new Problem("This part can't be made on this device. Try Chrome or Edge on a computer, or turn on 9:16 output.");
    if (canceled) throw new Canceled();
    conversion = c;
    let last = 0;
    c.onProgress = (p) => {
      const now = performance.now();
      if (now - last < 250) return;
      last = now;
      post({ type: "split-progress", file: spec.file, p: Math.min(0.99, Math.max(0, p)) });
    };
    await c.execute();
    conversion = null;
    const width = v?.width ?? (await vt.getDisplayWidth());
    const height = v?.height ?? (await vt.getDisplayHeight());
    const ms = Math.round(performance.now() - t0);
    if (handle) {
      handle.flush();
      const bytes = handle.getSize();
      handle.close();
      current = null;
      post({ type: "split-done", file: spec.file, bytes, ms, copied: spec.copy, width, height });
    } else {
      const buffer = (target as BufferTarget).buffer!;
      current = null;
      post({ type: "split-done", file: spec.file, bytes: buffer.byteLength, ms, copied: spec.copy, width, height, buffer }, [buffer]);
    }
  } finally {
    conversion = null;
    try {
      input.dispose();
    } catch {}
  }
}

async function drop(name: string) {
  if (!opfsOk()) return;
  try {
    await (await folder()).removeEntry(name);
  } catch {}
}

scope.addEventListener("message", (e) => {
  const m = e.data;
  if (m.type === "probe") void probe().then((p) => post({ type: "probe", probe: p }));
  else if (m.type === "bench") void bench().then((fps) => post({ type: "bench", fps }));
  else if (m.type === "sweep") void sweep(m.keep);
  else if (m.type === "remove") void drop(m.file);
  else if (m.type === "check") void check(m.items).then((answers) => post({ type: "check", id: m.id, answers }));
  else if (m.type === "lag") lag = m.level;
  else if (m.type === "cancel") {
    canceled = true;
    void conversion?.cancel().catch(() => {});
  } else if (m.type === "scan-cancel") scanStop.add(m.id);
  else if (m.type === "scan")
    void scan(m.id, m.src, m.hz, m.levels).then(
      (result) => post({ type: "scan", id: m.id, result }, result.levels ? [result.levels.buffer] : []),
      (err: unknown) => post({ type: "scan", id: m.id, result: null, message: err instanceof Canceled ? "Stopped." : err instanceof Problem ? err.message : "This video couldn't be read on this device." }),
    );
  else if (m.type === "split") {
    if (busy) return post({ type: "error", message: "A video is already being made here. Wait for it to finish." });
    busy = true;
    canceled = false;
    const name = m.spec.file;
    split(m.spec)
      .catch(async (err: unknown) => {
        await letGo(name);
        if (err instanceof Canceled || canceled || (err as Error)?.name === "ConversionCanceledError") post({ type: "canceled" });
        else if (err instanceof Problem) post({ type: "error", message: err.message });
        else {
          console.error("device split", err);
          const detail = `${(err as Error)?.name ?? "Error"}: ${(err as Error)?.message ?? String(err)}`.slice(0, 300);
          post({ type: "error", message: "This part couldn't be made on this device. Try again.", detail, code: "unexpected" });
        }
      })
      .finally(() => {
        busy = false;
      });
  }
  else if (m.type === "link") {
    links.set(m.id, m.url);
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    w?.(m.url);
  } else if (m.type === "render") {
    if (busy) return post({ type: "error", message: "A video is already being made here. Wait for it to finish." });
    busy = true;
    canceled = false;
    lag = 0;
    const name = m.spec.file;
    render(m.spec, m.texts, m.stills ?? {})
      .catch(async (err: unknown) => {
        await letGo(name);
        if (err instanceof Canceled || canceled) post({ type: "canceled" });
        else if (err instanceof Problem) post({ type: "error", message: err.message, ...(err instanceof EncoderProblem ? { code: "encoder" as const } : {}) });
        else {
          console.error("device render", err);
          const detail = `${(err as Error)?.name ?? "Error"}: ${(err as Error)?.message ?? String(err)}`.slice(0, 300);
          post({ type: "error", message: "The video couldn't be made on this device. Try again, or make it on Outlly's servers.", detail, code: "unexpected" });
        }
      })
      .finally(() => {
        busy = false;
      });
  }
});
