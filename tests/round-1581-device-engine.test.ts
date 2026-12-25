/**
 * R1581 (Phase 3 of the Editor brief): the device export. What a device can make (caps-core), the sound mix the
 * worker runs (mix-core), the job it is handed (job-core), and the wiring: the render worker, the export window's
 * "Where" choice with Outlly's servers as the default, and nothing uploaded unless the person asks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import * as core from "../lib/editor/doc-core";
import * as caps from "../lib/render/caps-core";
import * as mix from "../lib/render/mix-core";
import * as job from "../lib/render/job-core";

const US = core.US;
type Doc = core.ProjectDoc;
type Caps = caps.Caps;
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const enc = (ps: number[], hw = false) => Object.fromEntries(ps.map((p) => [p, { ok: true, hw }]));
function device(o: Partial<Caps> = {}): Caps {
  return {
    v: caps.CAPS_VERSION,
    app: "build-1",
    ua: "UA",
    at: 1_000_000,
    os: "windows",
    browser: "edge",
    host: "browser",
    cores: 8,
    memoryGb: 8,
    webcodecs: true,
    worker: true,
    offscreen: true,
    canvasFilter: true,
    webgl: true,
    webgpu: false,
    opfs: true,
    storageFree: 50 * 1024 ** 3,
    encode: { h264: enc([720, 1080, 1440, 2160], true), h265: enc([720, 1080]) },
    decode: { h264: true, h265: false, vp9: true, av1: false },
    audio: { aac: true, opus: true },
    bench: { fps: 120, from: "bench" },
    ...o,
  };
}
const djob = (o: Partial<caps.DeviceJob> = {}): caps.DeviceJob => ({ p: 1080, codec: "h264", fps: 30, durationUs: 10 * US, sound: true, filters: false, bytes: 20 * 1024 ** 2, canvas: { width: 1080, height: 1920 }, ...o });

function doc(tracks: Doc["tracks"]): Doc {
  return { ...core.newDoc("9:16", 30), tracks };
}
const sine = (n: number, hz: number, amp: number, rate = mix.RATE) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
const crossings = (x: Float32Array) => {
  let c = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1]! < 0 !== x[i]! < 0) c++;
  return c;
};

describe("R1581 caps-core: the system and the browser", () => {
  test("phones, tablets and desktops are told apart from the user agent", () => {
    expect(caps.platformOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toEqual({ os: "ios", browser: "safari" });
    expect(caps.platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", 5)).toEqual({ os: "ios", browser: "safari" });
    expect(caps.platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", 0)).toEqual({ os: "mac", browser: "safari" });
    expect(caps.platformOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")).toEqual({ os: "android", browser: "chrome" });
    expect(caps.platformOf("Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36")).toEqual({ os: "android", browser: "samsung" });
    expect(caps.platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toEqual({ os: "windows", browser: "edge" });
    expect(caps.platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0")).toEqual({ os: "windows", browser: "firefox" });
    expect(caps.platformOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1")).toEqual({ os: "ios", browser: "chrome" });
  });
});

describe("R1581 caps-core: profiles come from what was measured", () => {
  test("a device that can't encode is Essential and can't render", () => {
    const c = device({ webcodecs: false });
    expect(caps.canRender(c)).toBe(false);
    expect(caps.profileOf(c)).toBe("essential");
    expect(caps.canRender(device({ encode: { h264: {}, h265: {} } }))).toBe(false);
  });
  test("speed, cores and memory pick the profile; an iPhone is kept to Balanced", () => {
    expect(caps.profileOf(device({ bench: { fps: 20, from: "bench" } }))).toBe("essential");
    expect(caps.profileOf(device({ bench: null }))).toBe("essential");
    expect(caps.profileOf(device({ bench: { fps: caps.BALANCED_FPS, from: "bench" } }))).toBe("balanced");
    expect(caps.profileOf(device({ bench: { fps: 60, from: "bench" }, memoryGb: 2 }))).toBe("essential");
    expect(caps.profileOf(device())).toBe("performance");
    expect(caps.profileOf(device({ cores: 4 }))).toBe("balanced");
    expect(caps.profileOf(device({ memoryGb: null }))).toBe("performance");
    expect(caps.profileOf(device({ os: "ios" }))).toBe("balanced");
  });
  test("the largest size is what the encoder takes, within the profile and the iPhone limit", () => {
    expect(caps.encodeMaxP(device(), "h264")).toBe(2160);
    expect(caps.deviceMaxP(device(), "h264")).toBe(2160);
    expect(caps.deviceMaxP(device(), "h265")).toBe(1080);
    expect(caps.deviceMaxP(device({ cores: 4 }), "h264")).toBe(1440);
    expect(caps.deviceMaxP(device({ bench: { fps: 10, from: "bench" } }), "h264")).toBe(1080);
    expect(caps.deviceMaxP(device({ os: "ios" }), "h264")).toBe(caps.IOS_MAX_P);
    expect(caps.deviceMaxP(device({ encode: { h264: {}, h265: {} } }), "h264")).toBeNull();
  });
});

describe("R1581 caps-core: can this device make this export", () => {
  test("a device that can makes it, with a time from its measured speed", () => {
    const r = caps.checkDevice(device(), djob());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.profile).toBe("performance");
      expect(r.hw).toBe(true);
      expect(r.seconds).toBeGreaterThan(0);
    }
  });
  test("each reason comes with what does work, and Outlly's servers are always offered", () => {
    const no = (c: Caps, j: caps.DeviceJob) => {
      const r = caps.checkDevice(c, j);
      if (r.ok) throw new Error("expected a reason");
      expect(r.alts.at(-1)).toEqual({ kind: "server" });
      expect(r.reason).not.toMatch(/\u2014/);
      return r;
    };
    expect(no(device({ webcodecs: false }), djob()).reason).toContain("can't make videos");
    const big = no(device({ cores: 4 }), djob({ p: 2160 }));
    expect(big.alts[0]).toEqual({ kind: "size", p: 1440 });
    expect(big.reason).toContain("1440p works here");
    const codec = no(device({ encode: { h264: enc([720, 1080]), h265: {} } }), djob({ codec: "h265" }));
    expect(codec.alts[0]).toEqual({ kind: "codec", codec: "h264" });
    expect(no(device({ audio: { aac: false, opus: true } }), djob()).reason).toContain("AAC");
    expect(caps.checkDevice(device({ audio: { aac: false, opus: true } }), djob({ sound: false })).ok).toBe(true);
    expect(no(device({ canvasFilter: false }), djob({ filters: true })).reason).toContain("colour changes");
    const room = no(device({ storageFree: 10 * 1024 ** 2 }), djob());
    expect(room.reason).toContain("free space");
    expect(room.alts[0]).toEqual({ kind: "size", p: 720 });
    expect(no(device({ bench: { fps: 10, from: "bench" } }), djob({ fps: 60 })).reason).toContain("60 frames a second");
  });
  test("the time grows with the picture size and length; nothing measured means no guess", () => {
    const c = device({ bench: { fps: 60, from: "bench" } });
    const a = caps.estimateSeconds(c, { p: 720, fps: 30, durationUs: 60 * US, canvas: { width: 1080, height: 1920 } })!;
    const b = caps.estimateSeconds(c, { p: 1080, fps: 30, durationUs: 60 * US, canvas: { width: 1080, height: 1920 } })!;
    const d = caps.estimateSeconds(c, { p: 720, fps: 30, durationUs: 120 * US, canvas: { width: 1080, height: 1920 } })!;
    expect(b).toBeGreaterThan(a);
    expect(d).toBeGreaterThan(a * 1.8);
    expect(caps.estimateSeconds(device({ bench: null }), { p: 720, fps: 30, durationUs: US, canvas: { width: 1080, height: 1920 } })).toBeNull();
  });
  test("a real render teaches the speed, scaled to 720p", () => {
    // R1584: kept beside the benchmark, which stays as measured (the profile is read from it).
    const c = caps.learn(device({ bench: { fps: 100, from: "bench" } }), { frames: 300, ms: 10_000, width: 1280, height: 720 });
    expect(c.bench).toEqual({ fps: 100, from: "bench" });
    expect(c.speed).toBe(30);
    expect(caps.learn(c, { frames: 300, ms: 5000, width: 1280, height: 720 }).speed).toBe(45);
    expect(caps.learn(device({ bench: null }), { frames: 60, ms: 1000, width: 1920, height: 1080 }).speed).toBe(135);
    expect(caps.learn(device(), { frames: 0, ms: 0, width: 1, height: 1 }).speed).toBeUndefined();
  });
  test("a kept answer holds for the same build and browser, for two weeks", () => {
    const c = device();
    expect(caps.capsFresh(c, "build-1", "UA", c.at + 1000)).toBe(true);
    expect(caps.capsFresh(c, "build-2", "UA", c.at + 1000)).toBe(false);
    expect(caps.capsFresh(c, "build-1", "UA2", c.at + 1000)).toBe(false);
    expect(caps.capsFresh(c, "build-1", "UA", c.at + caps.CAPS_TTL_MS + 1)).toBe(false);
    expect(caps.capsFresh({ ...c, v: 0 }, "build-1", "UA", c.at)).toBe(false);
    expect(caps.capsFresh(null, "build-1", "UA", 0)).toBe(false);
  });
  test("running slow is said only after a while and well past the estimate", () => {
    expect(caps.runningSlow(10, 10_000, 0.1)).toBe(false);
    expect(caps.runningSlow(10, 20_000, 0.2)).toBe(true);
    expect(caps.runningSlow(100, 20_000, 0.2)).toBe(false);
    expect(caps.runningSlow(null, 60_000, 0.1)).toBe(false);
  });
  test("colour changes on a showing clip count; a hidden track's do not", () => {
    const v = { id: "c1", kind: "video" as const, mediaId: "m1", start: 0, dur: US, adjust: { brightness: 0.2 } };
    expect(caps.usesFilters(doc([{ id: "v1", kind: "video", clips: [v] }]))).toBe(true);
    expect(caps.usesFilters(doc([{ id: "v1", kind: "video", hidden: true, clips: [v] }]))).toBe(false);
    expect(caps.usesFilters(doc([{ id: "v1", kind: "video", clips: [{ ...v, adjust: { brightness: 0 } }] }]))).toBe(false);
  });
});

describe("R1581 mix-core: the sound", () => {
  test("the clips heard, in the server's order, with volume times track level capped", () => {
    const d = doc([
      { id: "v1", kind: "video", volume: 2, clips: [{ id: "b", kind: "video", mediaId: "m2", start: 2 * US, dur: US, volume: 2.0 }, { id: "a", kind: "video", mediaId: "m1", start: 0, dur: US, in: US, speed: 2, fadeIn: 100_000 }] },
      { id: "a1", kind: "audio", muted: true, clips: [{ id: "c", kind: "audio", mediaId: "m3", start: 0, dur: US }] },
      { id: "a2", kind: "audio", clips: [{ id: "d", kind: "audio", mediaId: "m4", start: 0, dur: US, volume: 0 }, { id: "e", kind: "audio", mediaId: "m5", start: 0, dur: US, enhance: true }] },
    ]);
    const parts = mix.soundParts(d, (id) => id !== "m5");
    expect(parts.map((p) => p.clipId)).toEqual(["a", "b"]);
    expect(parts[0]).toMatchObject({ in: US, speed: 2, gain: 2, fadeIn: 100_000 });
    expect(parts[1]!.gain).toBe(mix.GAIN_MAX);
    expect(mix.soundParts(d, () => true).map((p) => p.clipId)).toEqual(["a", "b", "e"]);
    expect(mix.sourceSpan(parts[0]!)).toEqual({ from: 1, to: 3 });
  });
  test("fades are straight lines in and out", () => {
    const p = { dur: US, fadeIn: 200_000, fadeOut: 400_000 };
    expect(mix.fadeAt(p, 0)).toBe(0);
    expect(mix.fadeAt(p, 100_000)).toBeCloseTo(0.5);
    expect(mix.fadeAt(p, 500_000)).toBe(1);
    expect(mix.fadeAt(p, 800_000)).toBeCloseTo(0.5);
    const dst = mix.silence(4);
    mix.addPart(dst, 1, [new Float32Array([1, 1, 1]), new Float32Array([1, 1, 1])], { gain: 2, dur: US, fadeIn: 0, fadeOut: 0 }, 0);
    expect([...dst[0]!]).toEqual([0, 2, 2, 2]);
  });
  test("44.1 kHz becomes 48 kHz at the right length and pitch, in any block sizes", () => {
    const n = 44_100;
    const x = sine(n, 440, 0.5, 44_100);
    const rs = new mix.Resampler(44_100, mix.RATE, 2);
    const out: Float32Array[] = [];
    for (let i = 0; i < n; i += 1000) out.push(rs.process([x.subarray(i, i + 1000), x.subarray(i, i + 1000)])[0]!);
    const y = new Float32Array(out.reduce((a, b) => a + b.length, 0));
    let w = 0;
    for (const o of out) y.set(o, w), (w += o.length);
    expect(Math.abs(y.length - mix.RATE)).toBeLessThan(8);
    expect(Math.abs(crossings(y) - crossings(x))).toBeLessThanOrEqual(2);
    expect(new mix.Resampler(mix.RATE, mix.RATE).process([x])[0]).toBe(x);
  });
  test("speed changes the length and keeps the pitch", () => {
    for (const speed of [2, 0.5, 1.5]) {
      const st = new mix.Stretch(speed);
      const x = sine(mix.RATE * 2, 300, 0.5);
      const got: Float32Array[] = [];
      for (let i = 0; i < x.length; i += 4800) {
        st.push([x.subarray(i, i + 4800), x.subarray(i, i + 4800)]);
        got.push(st.pull()[0]!);
      }
      st.end();
      got.push(st.pull()[0]!);
      const len = got.reduce((a, b) => a + b.length, 0);
      expect(len).toBe(Math.round(x.length / speed));
      const y = new Float32Array(len);
      let w = 0;
      for (const g of got) y.set(g, w), (w += g.length);
      // 300 Hz stays 300 Hz: crossings per second hold, so the count follows the new length.
      const perSec = crossings(y.subarray(4800, len - 4800)) / ((len - 9600) / mix.RATE);
      expect(Math.abs(perSec - 600)).toBeLessThan(15);
    }
    const one = new mix.Stretch(1);
    const x = sine(1000, 300, 0.5);
    one.push([x, x]);
    expect(one.passThrough).toBe(true);
    expect(one.pull()[0]).toBe(x);
  });
  test("the limiter keeps every sample under 0.95", () => {
    const p = [sine(9600, 200, 3), sine(9600, 330, 2)];
    new mix.Limiter().process(p);
    const peak = Math.max(...p.map((x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
    expect(peak).toBeLessThanOrEqual(mix.LIMIT + 1e-6);
    const quiet = [sine(4800, 200, 0.3)];
    const copy = quiet[0]!.slice();
    new mix.Limiter().process(quiet);
    expect(quiet[0]).toEqual(copy);
  });
  test("loudness of a 1 kHz tone reads as BS.1770 says, and the level gain is capped", () => {
    const l = new mix.Loudness();
    const s = sine(mix.RATE * 3, 997, 0.1);
    l.push([s, s.slice()]);
    expect(l.lufs()).toBeGreaterThan(-20.7);
    expect(l.lufs()).toBeLessThan(-19.3);
    expect(new mix.Loudness().lufs()).toBe(-Infinity);
    expect(mix.levelGain(-26)).toBeCloseTo(Math.pow(10, 10 / 20), 5);
    expect(mix.levelGain(-80)).toBeCloseTo(10, 5);
    expect(mix.levelGain(-Infinity)).toBe(1);
  });
  test("the highpass takes out rumble and keeps speech", () => {
    const hp = mix.Biquad.highpass(mix.ENHANCE_HIGHPASS_HZ);
    const low = hp.process(sine(mix.RATE, 20, 0.5));
    const hp2 = mix.Biquad.highpass(mix.ENHANCE_HIGHPASS_HZ);
    const mid = hp2.process(sine(mix.RATE, 1000, 0.5));
    const rms = (x: Float32Array) => Math.sqrt(x.subarray(4800).reduce((a, v) => a + v * v, 0) / (x.length - 4800));
    expect(rms(low)).toBeLessThan(0.05);
    expect(rms(mid)).toBeGreaterThan(0.34);
  });
  test("the gate turns down the noise floor and leaves words alone", () => {
    const fl = new mix.Floor();
    const noise = Float32Array.from({ length: mix.RATE }, (_, i) => 0.01 * Math.sin(i * 12.9898) * Math.cos(i * 78.233));
    const voice = sine(mix.RATE, 220, 0.4);
    fl.push([noise]);
    fl.push([voice]);
    const g = new mix.Gate(fl.floor() * 2);
    const n2 = [noise.slice()];
    g.process(n2);
    const v2 = [voice.slice()];
    g.process(v2);
    const rms = (x: Float32Array, from: number) => Math.sqrt(x.subarray(from).reduce((a, v) => a + v * v, 0) / (x.length - from));
    expect(rms(n2[0]!, 9600) / rms(noise, 9600)).toBeLessThan(0.5);
    expect(rms(v2[0]!, 9600) / rms(voice, 9600)).toBeGreaterThan(0.95);
  });
  test("mono becomes stereo; more channels keep the first two", () => {
    const m = new Float32Array([1, 2]);
    const s = mix.toStereo([m]);
    expect(s.length).toBe(2);
    expect([...s[1]!]).toEqual([1, 2]);
    expect(mix.toStereo([m, m, m]).length).toBe(2);
  });
});

describe("R1581 job-core: the job the worker is handed", () => {
  test("frames match the server's count, each at n / fps", () => {
    expect(job.frameCount(US, 30)).toBe(30);
    expect(job.frameCount(US + 1, 30)).toBe(31);
    expect(job.frameCount(10 * US, 24)).toBe(240);
    expect(job.frameUs(30, 30)).toBe(US);
    expect(job.frameUs(1, 30)).toBe(33_333);
  });
  test("the bitrate follows the size guide the window shows, and High asks for more", () => {
    const std = job.videoBitrate({ p: 1080, codec: "h264", quality: "standard" }, 30);
    const high = job.videoBitrate({ p: 1080, codec: "h264", quality: "high" }, 30);
    const k4 = job.videoBitrate({ p: 2160, codec: "h264", quality: "standard" }, 30);
    expect(std).toBeGreaterThan(1_000_000);
    expect(high).toBeGreaterThan(std);
    expect(k4).toBeGreaterThan(std);
    expect(job.AUDIO_BPS).toBe(192_000);
    expect(job.MB_CODEC).toEqual({ h264: "avc", h265: "hevc" });
  });
  test("room for the index at the start covers every packet", () => {
    const c = job.packetCounts(300, 30);
    expect(c.video).toBe(302);
    expect(c.audio).toBeGreaterThanOrEqual(Math.ceil((10 * mix.RATE) / 1024));
  });
  test("a title is drawn as sharp as its largest size", () => {
    expect(job.textScale({ transform: undefined, keys: undefined }, 1)).toBe(1);
    expect(job.textScale({ transform: { x: 0.5, y: 0.5, scale: 2, rotation: 0 }, keys: undefined }, 1)).toBe(2);
    expect(job.textScale({ transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 }, keys: [{ t: 0, scale: 3.2 }] } as never, 0.5)).toBe(2);
    expect(job.textScale({ transform: { x: 0.5, y: 0.5, scale: 9, rotation: 0 }, keys: undefined }, 1)).toBe(4);
  });
  test("only the files the picture or the sound uses are opened", () => {
    const d = doc([
      { id: "v1", kind: "video", clips: [{ id: "a", kind: "video", mediaId: "m1", start: 0, dur: US }] },
      { id: "v2", kind: "video", hidden: true, muted: true, clips: [{ id: "b", kind: "video", mediaId: "m2", start: 0, dur: US }] },
      { id: "v3", kind: "video", hidden: true, clips: [{ id: "c", kind: "video", mediaId: "m3", start: 0, dur: US }] },
      { id: "a1", kind: "audio", muted: true, clips: [{ id: "d", kind: "audio", mediaId: "m4", start: 0, dur: US }] },
      { id: "a2", kind: "audio", clips: [{ id: "e", kind: "audio", mediaId: "m5", start: 0, dur: US }] },
    ]);
    expect(job.usedMedia(d).sort()).toEqual(["m1", "m3", "m5"]);
  });
  test("the private file's name is safe and never repeats", () => {
    const a = job.renderFileName("My trip / día 1", 1080, 1_700_000_000_000);
    expect(a).toMatch(/^[\w-]+-1080p-[a-z0-9]+\.mp4$/);
    expect(job.renderFileName("", 720, 1)).toBe("video-720p-1.mp4");
    expect(job.renderFileName("x", 720, 2)).not.toBe(job.renderFileName("x", 720, 3));
    expect(job.KEEP_MS).toBe(24 * 3600_000);
  });
});

describe("R1581 wiring", () => {
  const worker = read("lib/client/render/render.worker.ts");
  const bridge = read("lib/client/render/bridge.ts");
  const engine = read("lib/client/render/engine.ts");
  const capsJs = read("lib/client/render/caps.ts");
  const modal = read("components/editor/export/ExportModal.tsx");
  const player = read("components/editor/player.ts");
  test("one module worker, made only when asked", () => {
    expect(bridge).toContain('new Worker(new URL("./render.worker.ts", import.meta.url), { type: "module" })');
    expect(read("components/editor/ProjectScreen.tsx")).not.toContain("deviceCaps");
    expect(player).not.toContain("render/bridge");
    expect(modal).toContain("deviceCaps()");
  });
  test("the worker streams to private storage with the index at the start, and falls back to memory", () => {
    expect(worker).toContain('fastStart: useOpfs ? "reserve" : "in-memory"');
    expect(worker).toContain("createSyncAccessHandle");
    expect(worker).toContain("maximumPacketCount: counts.video");
    expect(worker).toContain('const DIR = "outlly-renders"');
    expect(engine).toContain('const DIR = "outlly-renders"');
    expect(worker).toContain("if (now - f.lastModified > KEEP_MS) await dir.removeEntry(name);");
  });
  test("a failed or stopped render closes its file and removes it", () => {
    expect(worker).toContain("c?.handle?.close();");
    expect(worker).toContain("await drop(name);");
    expect(worker).toContain("await c?.output.cancel()");
  });
  test("expired signed links are asked for again", () => {
    expect(worker).toContain("res.status !== 401 && res.status !== 403 && res.status !== 410");
    expect(worker).toContain('post({ type: "relink", id });');
    expect(engine).toContain('send({ type: "link", id: m.id, url })');
  });
  test("sound that can't be read stops the render instead of making a silent video", () => {
    expect(worker).toContain("else if (heard.has(m.id)) throw new Problem(");
  });
  test("the preview and the render share one painter", () => {
    expect(player).toContain('from "@/lib/client/render/compose"');
    expect(worker).toContain('from "./compose"');
    expect(player).toContain("const px = Math.max(1, cv.width / ");
  });
  test("the window defaults to Outlly's servers and uploads only when asked", () => {
    expect(modal).toContain('useState<Where>("server")');
    expect(modal.match(/uploadVideo</g)?.length).toBe(1);
    expect(modal).toContain("async function saveToLibrary()");
    expect(modal).toContain("Uses no export minutes.");
    expect(modal).not.toMatch(/hardware/i);
    expect(modal).not.toMatch(/\u2014/);
    expect(read("components/editor/ExportWindow.tsx")).toContain("files={p.files}");
  });
  test("the device measure is kept per build and browser", () => {
    expect(capsJs).toContain("process.env.NEXT_PUBLIC_BUILD");
    expect(capsJs).toContain("capsFresh(c, APP, navigator.userAgent, Date.now())");
  });
  test("mediabunny is pinned", () => {
    expect(JSON.parse(read("package.json")).dependencies.mediabunny).toBe("1.66.8");
  });
});
