/**
 * R1584 (Phase 6 of the Editor brief): adaptive quality and checked 4K. How hard the device works while it makes a
 * video (modes-core), the battery it reads where a browser shows one, the sizes a device makes for a project's own
 * frame (caps-core), the preview's quality (preview-core), and the wiring of each.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import * as core from "../lib/editor/doc-core";
import * as caps from "../lib/render/caps-core";
import * as job from "../lib/render/job-core";
import * as modes from "../lib/render/modes-core";
import * as prev from "../lib/editor/preview-core";

const US = core.US;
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
const canvas = { width: 1080, height: 1920 };
const djob = (o: Partial<caps.DeviceJob> = {}): caps.DeviceJob => ({ p: 1080, codec: "h264", fps: 30, durationUs: 10 * US, sound: true, filters: false, bytes: 20 * 1024 ** 2, canvas, ...o });
const key4k = caps.jobKey({ p: 2160, codec: "h264", fps: 30, canvas });

describe("R1584 modes-core: how hard the device works", () => {
  test("three modes, Balanced first, each with a plain label and note", () => {
    expect([...modes.RENDER_MODES]).toEqual(["saver", "balanced", "max"]);
    expect(modes.DEFAULT_MODE).toBe("balanced");
    expect(modes.MODE_LABEL).toEqual({ saver: "Battery saver", balanced: "Balanced", max: "Maximum performance" });
    for (const m of modes.RENDER_MODES) {
      expect(modes.MODE_NOTE[m].length).toBeGreaterThan(20);
      expect(modes.MODE_NOTE[m]).not.toMatch(/\u2014/);
    }
    expect(modes.isRenderMode("saver")).toBe(true);
    expect(modes.isRenderMode("turbo")).toBe(false);
    expect(modes.isRenderMode(null)).toBe(false);
  });
  test("the page's lateness becomes a level from the newest checks only", () => {
    expect(modes.lagLevel([])).toBe(0);
    expect(modes.lagLevel([5, 10, 0, -3])).toBe(0);
    expect(modes.lagLevel(Array(10).fill(modes.LAG_SOME_MS))).toBe(1);
    expect(modes.lagLevel(Array(10).fill(modes.LAG_HEAVY_MS))).toBe(2);
    expect(modes.lagLevel([...Array(30).fill(900), ...Array(modes.LAG_WINDOW).fill(2)])).toBe(0);
    expect(modes.lagLevel([Number.NaN, Number.POSITIVE_INFINITY])).toBe(0);
  });
  test("Battery saver rests as long as it works, so about half the time is rest", () => {
    expect(modes.restMs("saver", 0, 40)).toBe(40);
    expect(modes.restMs("saver", 1, 40)).toBe(40);
    expect(modes.restMs("saver", 2, 40)).toBe(80);
    expect(modes.restMs("saver", 0, 1)).toBe(4);
    expect(modes.restMs("saver", 0, 5000)).toBe(modes.REST_MAX_MS);
    expect(modes.restMs("saver", 0, Number.NaN)).toBe(4);
  });
  test("Balanced runs flat out while the page keeps up and eases off when it stutters", () => {
    expect(modes.restMs("balanced", 0, 40)).toBe(0);
    expect(modes.restMs("balanced", 1, 40)).toBe(20);
    expect(modes.restMs("balanced", 2, 40)).toBe(60);
    expect(modes.restMs("balanced", 2, 9000)).toBe(modes.REST_MAX_MS);
    expect(modes.restMs("balanced", 1, 2)).toBe(4);
  });
  test("Maximum rests only when the page barely answers, and then briefly", () => {
    expect(modes.restMs("max", 0, 40)).toBe(0);
    expect(modes.restMs("max", 1, 40)).toBe(0);
    expect(modes.restMs("max", 2, 40)).toBe(10);
    expect(modes.restMs("max", 2, 4000)).toBe(60);
  });
  test("no rest is longer than the cap, in any mode at any level", () => {
    for (const m of modes.RENDER_MODES) for (const l of [0, 1, 2] as const) for (const w of [0, 1, 16, 200, 99999]) {
      const r = modes.restMs(m, l, w);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(modes.REST_MAX_MS);
    }
  });
  test("a frame's full-speed time, once known, sets the rest: the encoder works through a rest", () => {
    // The loop spent 5 ms on a frame that takes 9 ms at full speed: resting 13 ms makes the slot 18 ms, twice as long.
    expect(modes.restMs("saver", 0, 5, 9)).toBe(13);
    expect(modes.restMs("saver", 2, 5, 9)).toBe(26);
    // The loop itself is the slow part: rest as long as it worked.
    expect(modes.restMs("saver", 0, 40, 9)).toBe(40);
    expect(modes.restMs("balanced", 0, 5, 9)).toBe(0);
    expect(modes.restMs("balanced", 1, 5, 9)).toBe(5);
    expect(modes.restMs("balanced", 2, 5, 9)).toBe(14);
    expect(modes.restMs("max", 2, 5, 40)).toBe(10);
    expect(modes.restMs("saver", 0, 5, Number.NaN)).toBe(5);
    expect(modes.restMs("saver", 0, 5, -3)).toBe(5);
    expect(modes.restMs("saver", 0, 100, 4000)).toBe(modes.REST_MAX_MS);
  });
  /**
   * A render loop beside an encoder: frame i goes in `intake(i)` ms after the one before, the encoder makes one
   * frame at a time in `encMs` (a number, or a time for each frame), and the pacer hears each finished frame before
   * the next call. Returns the rests.
   */
  function drive(pacer: InstanceType<typeof modes.Pacer>, at: { now: number; free: number }, frames: number, workMs: number, encMs: number | ((i: number) => number), intake: (i: number) => number, hears = true) {
    const rests: number[] = [];
    const due: number[] = [];
    for (let i = 0; i < frames; i++) {
      at.now += intake(i);
      at.free = Math.max(at.now, at.free) + (typeof encMs === "number" ? encMs : encMs(i));
      due.push(at.free);
      while (hears && due.length && due[0]! <= at.now) pacer.out(due.shift()!);
      const r = pacer.after(workMs, 0, at.now);
      rests.push(r);
      at.now += r;
    }
    return rests;
  }
  test("Battery saver runs at full speed until the encoder has been timed, then makes every slot twice that", () => {
    const pacer = new modes.Pacer("saver");
    const at = { now: 1000, free: 0 };
    // The curve measured on a desktop: the first 30 frames go in at 8 ms each, then one every 13 ms, the encoder's time.
    const rests = drive(pacer, at, 200, 5, 13, (i) => (i < 30 ? 8 : 13));
    const free = rests.findIndex((r) => r > 0);
    expect(pacer.full).toBeCloseTo(13, 5);
    // Timed from the encoder's finished frames, not from the 8 ms the first frames went in at.
    expect(free).toBeGreaterThanOrEqual(modes.PACE_SKIP + modes.PACE_WINDOWS * modes.PACE_SAMPLE);
    expect(free).toBeLessThan(modes.PACE_LIMIT);
    // 5 ms of the loop's own work and a 21 ms rest: a 26 ms slot, twice the 13 ms.
    expect(rests.slice(free).every((r) => r === 21)).toBe(true);
    // After PACE_AGAIN_MS it runs at full speed again, and learns the new time (a slower stretch of the video).
    at.now += modes.PACE_AGAIN_MS;
    const later = drive(pacer, at, 60, 6, 20, () => 20);
    expect(later.findIndex((r) => r > 0)).toBe(modes.PACE_SKIP + modes.PACE_WINDOWS * modes.PACE_SAMPLE);
    expect(pacer.full).toBeCloseTo(20, 5);
    expect(later.at(-1)).toBe(34);
  });
  test("an encoder that takes many frames in fast is still timed by what it finishes", () => {
    const pacer = new modes.Pacer("saver");
    const rests = drive(pacer, { now: 0, free: 0 }, 300, 3, 12, (i) => (i < 60 ? 4 : 12));
    expect(pacer.full).toBeCloseTo(12, 5);
    expect(rests.at(-1)).toBe(21);
  });
  test("an encoder that hands its first frames back in a burst is timed after the burst", () => {
    // Measured on a desktop in R1584: one timed group read about 7 ms a frame, the steady time was about 10.
    const pacer = new modes.Pacer("saver");
    const rests = drive(pacer, { now: 0, free: 0 }, 200, 3, (i) => (i < 28 ? 7 : 10), (i) => (i < 30 ? 8 : 10));
    const free = rests.findIndex((r) => r > 0);
    expect(free).toBeGreaterThanOrEqual(modes.PACE_SKIP + modes.PACE_WINDOWS * modes.PACE_SAMPLE);
    expect(pacer.full).toBeCloseTo(10, 0);
    // A 20 ms slot: 3 ms of the loop's own work and a 17 ms rest. One group alone would have made it 14.
    expect(rests.slice(free).every((r) => r === 17)).toBe(true);
  });
  test("with no finished frames to count, the newest frames going in are timed instead", () => {
    const pacer = new modes.Pacer("saver");
    const rests = drive(pacer, { now: 0, free: 0 }, modes.PACE_LIMIT + 10, 3, 10, () => 10, false);
    expect(rests.findIndex((r) => r > 0)).toBe(modes.PACE_LIMIT);
    expect(pacer.full).toBeCloseTo(10, 5);
    expect(rests.at(-1)).toBe(17);
  });
  test("Battery saver doesn't run flat out to time itself while the page is struggling", () => {
    const pacer = new modes.Pacer("saver");
    expect(pacer.after(30, 2, 100)).toBe(60);
    expect(pacer.after(30, 1, 200)).toBe(30);
    expect(pacer.full).toBe(0);
  });
  test("Balanced and Maximum learn the full-speed time as they go and use it when the page lags", () => {
    for (const m of ["balanced", "max"] as const) {
      const pacer = new modes.Pacer(m);
      const at = { now: 0, free: 0 };
      expect(drive(pacer, at, 100, 3, 10, () => 10).every((r) => r === 0)).toBe(true);
      expect(pacer.full).toBeCloseTo(10, 5);
      // It keeps following the video: a slower stretch is learnt from the next finished frames.
      drive(pacer, at, 2 * modes.PACE_SAMPLE + 2, 3, 16, () => 16);
      expect(pacer.full).toBeCloseTo(16, 5);
      at.now += 3;
      expect(pacer.after(3, 2, at.now)).toBe(m === "balanced" ? 24 : 4);
    }
  });
  test("what the device learns from a render leaves the rests out", () => {
    // 300 frames: 16 at 9 ms, 284 rested ones in 18 ms slots, plus 400 ms around them.
    const ms = 16 * 9 + 284 * 18 + 400;
    expect(modes.fullSpeedMs(ms, { ms: 284 * 13, slotMs: 284 * 18, frames: 284 }, 9)).toBe(300 * 9 + 400);
    // Never timed: only the rests come off.
    expect(modes.fullSpeedMs(5000, { ms: 2000, slotMs: 3500, frames: 100 }, 0)).toBe(3000);
    // Nothing rested: the whole time.
    expect(modes.fullSpeedMs(2600, { ms: 0, slotMs: 0, frames: 0 }, 8.6)).toBe(2600);
    expect(modes.fullSpeedMs(100, { ms: 0, slotMs: 50, frames: 100 }, 9)).toBe(100);
    expect(modes.fullSpeedMs(10, { ms: 500, slotMs: 500, frames: 1 }, 0)).toBe(1);
  });
  test("the estimate doubles for Battery saver and is never invented", () => {
    expect(modes.modeSeconds(30, "saver")).toBe(60);
    expect(modes.modeSeconds(30, "balanced")).toBe(30);
    expect(modes.modeSeconds(30, "max")).toBe(30);
    expect(modes.modeSeconds(null, "saver")).toBeNull();
    expect(modes.modeSeconds(0.2, "max")).toBe(1);
  });
  test("the frames a second come from the last few seconds of the render", () => {
    const r = new modes.Rate(4000);
    expect(r.push(0, 0)).toBeNull();
    expect(r.push(500, 15)).toBeNull();
    expect(r.push(1000, 30)).toBe(30);
    expect(r.push(2000, 60)).toBe(30);
    // It slows to 10 a second: the old fast stretch falls out of the window.
    let last: number | null = null;
    for (let t = 3000, d = 70; t <= 12000; t += 1000, d += 10) last = r.push(t, d);
    expect(last).toBe(10);
    const flat = new modes.Rate();
    flat.push(0, 5);
    expect(flat.push(2000, 5)).toBeNull();
  });
  test("the time left waits until the render's own speed is worth trusting", () => {
    expect(modes.remainingSeconds({ done: 10, frames: 1000, rate: 30 }, 9000)).toBeNull();
    expect(modes.remainingSeconds({ done: 100, frames: 1000, rate: 30 }, 2000)).toBeNull();
    expect(modes.remainingSeconds({ done: 100, frames: 1000, rate: null }, 9000)).toBeNull();
    expect(modes.remainingSeconds({ done: 100, frames: 1000 }, 9000)).toBeNull();
    expect(modes.remainingSeconds({ done: 100, frames: 0, rate: 30 }, 9000)).toBeNull();
    expect(modes.remainingSeconds({ done: 100, frames: 1000, rate: 30 }, 9000)).toBe(30);
    expect(modes.remainingSeconds({ done: 999, frames: 1000, rate: 30 }, 60000)).toBe(1);
  });
});

describe("R1584 modes-core: the battery is read, never guessed", () => {
  const p = (level: number | null, charging: boolean | null): modes.Power => ({ level, charging });
  test("a browser that says nothing gets no battery words and Balanced", () => {
    expect(modes.NO_POWER).toEqual({ level: null, charging: null });
    expect(modes.batteryLow(modes.NO_POWER)).toBe(false);
    expect(modes.suggestedMode(modes.NO_POWER)).toBe("balanced");
    expect(modes.powerNote(modes.NO_POWER, "balanced")).toBeNull();
    expect(modes.powerNote(modes.NO_POWER, "saver")).toBeNull();
    expect(modes.powerWarning(modes.NO_POWER)).toBeNull();
    expect(modes.powerNote(modes.NO_POWER, "max")).toBe("Maximum performance uses more battery and can warm the device.");
  });
  test("low only counts when it is not charging", () => {
    expect(modes.batteryLow(p(0.15, false))).toBe(true);
    expect(modes.batteryLow(p(0.15, true))).toBe(false);
    expect(modes.batteryLow(p(0.15, null))).toBe(false);
    expect(modes.batteryLow(p(modes.LOW_BATTERY, false))).toBe(true);
    expect(modes.batteryLow(p(0.21, false))).toBe(false);
    expect(modes.batteryVeryLow(p(modes.VERY_LOW_BATTERY, false))).toBe(true);
    expect(modes.batteryVeryLow(p(0.11, false))).toBe(false);
    expect(modes.batteryVeryLow(p(0.05, true))).toBe(false);
  });
  test("a low battery offers Battery saver first; Maximum is never offered by itself", () => {
    expect(modes.suggestedMode(p(0.15, false))).toBe("saver");
    expect(modes.suggestedMode(p(0.15, true))).toBe("balanced");
    expect(modes.suggestedMode(p(1, true))).toBe("balanced");
    for (const lv of [0, 0.1, 0.5, 1]) for (const ch of [true, false, null]) expect(modes.suggestedMode(p(lv, ch))).not.toBe("max");
  });
  test("the note says the real level and what helps", () => {
    expect(modes.powerNote(p(0.15, false), "balanced")).toBe("The battery is at 15% and not charging. Battery saver is easier on it.");
    expect(modes.powerNote(p(0.15, false), "saver")).toContain("15%");
    expect(modes.powerNote(p(0.08, false), "saver")).toBe("The battery is at 8% and not charging. Plug in first, or make it on Outlly's servers.");
    expect(modes.powerNote(p(0.6, false), "max")).toContain("It is not plugged in.");
    expect(modes.powerNote(p(0.6, true), "max")).not.toContain("not plugged in");
    expect(modes.powerNote(p(0.6, false), "balanced")).toBeNull();
    expect(modes.powerWarning(p(0.15, false))).toBeNull();
    expect(modes.powerWarning(p(0.09, false))).toBe("The battery is at 9% and not charging. Plug in, or stop and make it on Outlly's servers.");
    expect(modes.powerWarning(p(0.09, true))).toBeNull();
  });
});

describe("R1584 caps-core: the size a device makes for this project", () => {
  test("an exact frame has its own key: codec, pixels as made, frames a second", () => {
    expect(caps.exactKey("h264", { width: 2160, height: 3840 }, 30)).toBe("h264:2160x3840@30");
    expect(key4k).toBe("h264:2160x3840@30");
    expect(caps.jobKey({ p: 2160, codec: "h264", fps: 60, canvas })).not.toBe(key4k);
    expect(caps.jobKey({ p: 2160, codec: "h264", fps: 30, canvas: { width: 1920, height: 1080 } })).toBe("h264:3840x2160@30");
  });
  test("why a size is off: the encoder, the measured profile, or a render that stopped there", () => {
    expect(caps.sizeProblem(device(), djob({ p: 2160 }))).toBeNull();
    expect(caps.sizeProblem(device({ encode: { h264: enc([720, 1080]), h265: {} } }), djob({ p: 2160 }))).toBe("encoder");
    expect(caps.sizeProblem(device({ exact: { [key4k]: { ok: false, hw: false } } }), djob({ p: 2160 }))).toBe("encoder");
    expect(caps.sizeProblem(device({ cores: 4 }), djob({ p: 2160 }))).toBe("profile");
    expect(caps.sizeProblem(device({ os: "ios" }), djob({ p: 1440 }))).toBe("profile");
    expect(caps.sizeProblem(device({ refused: { [key4k]: 5 } }), djob({ p: 2160 }))).toBe("refused");
    // The same size at other frames a second is its own question.
    expect(caps.sizeProblem(device({ refused: { [key4k]: 5 } }), djob({ p: 2160, fps: 24 }))).toBeNull();
    expect(caps.sizeProblem(device({ exact: { [key4k]: { ok: true, hw: true } } }), djob({ p: 2160 }))).toBeNull();
  });
  test("the best size is the largest with no problem, for this project", () => {
    expect(caps.bestP(device(), { codec: "h264", fps: 30, canvas })).toBe(2160);
    expect(caps.bestP(device({ exact: { [key4k]: { ok: false, hw: false } } }), { codec: "h264", fps: 30, canvas })).toBe(1440);
    expect(caps.bestP(device({ cores: 4 }), { codec: "h264", fps: 30, canvas })).toBe(1440);
    expect(caps.bestP(device({ os: "ios" }), { codec: "h264", fps: 30, canvas })).toBe(1080);
    expect(caps.bestP(device(), { codec: "h265", fps: 30, canvas })).toBe(1080);
    expect(caps.bestP(device({ encode: { h264: {}, h265: {} } }), { codec: "h264", fps: 30, canvas })).toBeNull();
  });
  test("the words say what isn't supported and what is, and never blame a maker", () => {
    expect(caps.sizeReason("encoder", 2160, 1080)).toBe("4K export is not supported by this device's current rendering engine. You can export at 1080p.");
    expect(caps.sizeReason("encoder", 2160, null)).toBe("4K export is not supported by this device's current rendering engine.");
    expect(caps.sizeReason("profile", 2160, 1440)).toBe("4K is more than this device makes safely. 1440p works here.");
    expect(caps.sizeReason("refused", 1440, 1080)).toBe("1440p didn't finish on this device before, so it isn't tried here again. You can export at 1080p.");
    for (const k of ["encoder", "profile", "refused"] as const) expect(caps.sizeReason(k, 2160, 1080)).not.toMatch(/\u2014|iphone|samsung|snapdragon/i);
  });
  test("the device check gives the reason and the size that works, never a silent smaller one", () => {
    const no = caps.checkDevice(device({ exact: { [key4k]: { ok: false, hw: false } } }), djob({ p: 2160 }));
    if (no.ok) throw new Error("expected a reason");
    expect(no.reason).toContain("not supported by this device's current rendering engine");
    expect(no.alts).toEqual([{ kind: "size", p: 1440 }, { kind: "server" }]);
    const refused = caps.checkDevice(device({ refused: { [key4k]: 9 } }), djob({ p: 2160 }));
    if (refused.ok) throw new Error("expected a reason");
    expect(refused.reason).toContain("didn't finish on this device before");
    expect(refused.alts.at(-1)).toEqual({ kind: "server" });
    const yes = caps.checkDevice(device(), djob({ p: 2160 }));
    expect(yes.ok).toBe(true);
  });
  test("an encoder that refuses a frame is remembered at once; an unexplained stop after two", () => {
    expect(caps.FAILS_TO_REFUSE).toBe(2);
    const c0 = device();
    const e = caps.noteFailure(c0, key4k, "encoder", 77);
    expect(e.refused).toEqual({ [key4k]: 77 });
    expect(c0.refused).toBeUndefined();
    const u1 = caps.noteFailure(c0, key4k, "unexpected", 80);
    expect(u1.fails).toEqual({ [key4k]: 1 });
    expect(u1.refused).toBeUndefined();
    expect(caps.sizeProblem(u1, djob({ p: 2160 }))).toBeNull();
    const u2 = caps.noteFailure(u1, key4k, "unexpected", 90);
    expect(u2.refused).toEqual({ [key4k]: 90 });
    expect(caps.sizeProblem(u2, djob({ p: 2160 }))).toBe("refused");
  });
  test("a render that finishes clears the count, and other frames are untouched", () => {
    const other = caps.jobKey({ p: 1440, codec: "h264", fps: 30, canvas });
    let c = caps.noteFailure(device(), key4k, "unexpected", 1);
    c = caps.noteFailure(c, other, "unexpected", 2);
    const ok = caps.noteSuccess(c, key4k);
    expect(ok.fails).toEqual({ [other]: 1 });
    expect(caps.noteSuccess(ok, key4k)).toBe(ok);
    const again = caps.noteFailure(ok, key4k, "unexpected", 3);
    expect(again.refused).toBeUndefined();
  });
  test("a real render never changes the profile or the sizes offered; it only sharpens the time estimate", () => {
    // Seen in QA: three 720p renders at about 77 frames a second after a benchmark of 128.9.
    let c = device({ bench: { fps: 128.9, from: "bench" } });
    const job = { p: 2160 as const, codec: "h264" as const, fps: 30, canvas: { width: 1080, height: 1920 } };
    expect(caps.profileOf(c)).toBe("performance");
    expect(caps.sizeProblem(c, job)).toBeNull();
    const before = caps.estimateSeconds(c, { p: 720, fps: 30, durationUs: 10 * US, canvas: job.canvas })!;
    for (const ms of [3956, 4059, 3893]) c = caps.learn(c, { frames: 300, ms, width: 720, height: 1280 });
    expect(c.bench).toEqual({ fps: 128.9, from: "bench" });
    expect(c.speed).toBeGreaterThan(70);
    expect(c.speed).toBeLessThan(80);
    expect(caps.profileOf(c)).toBe("performance");
    expect(caps.sizeProblem(c, job)).toBeNull();
    expect(caps.estimateSeconds(c, { p: 720, fps: 30, durationUs: 10 * US, canvas: job.canvas })!).toBeGreaterThan(before);
    // Answers kept by the build that mixed the two are measured again.
    expect(caps.CAPS_VERSION).toBe(2);
    expect(caps.capsFresh({ ...c, v: 1 }, "build-1", "UA", c.at + 1000)).toBe(false);
  });
  test("what was learnt about a device is still dropped with a new build, browser or after the keep time", () => {
    const c = device({ refused: { [key4k]: 1 }, exact: { [key4k]: { ok: false, hw: false } } });
    expect(caps.capsFresh(c, "build-1", "UA", c.at + 1000)).toBe(true);
    expect(caps.capsFresh(c, "build-2", "UA", c.at + 1000)).toBe(false);
    expect(caps.capsFresh(c, "build-1", "UA2", c.at + 1000)).toBe(false);
    expect(caps.capsFresh(c, "build-1", "UA", c.at + caps.CAPS_TTL_MS)).toBe(false);
  });
});

describe("R1584 preview-core: the preview's quality", () => {
  test("Auto, 360p, 480p, 720p and 1080p; 1080p only on a device in the full tier", () => {
    expect([...prev.PREVIEW_CHOICES]).toEqual(["auto", 360, 480, 720, 1080]);
    expect(prev.PREVIEW_CHOICES.map(prev.previewLabel)).toEqual(["Auto", "360p", "480p", "720p", "1080p"]);
    expect(prev.previewChoices("full")).toEqual(["auto", 360, 480, 720, 1080]);
    expect(prev.previewChoices("balanced")).toEqual(["auto", 360, 480, 720]);
    expect(prev.previewChoices("light")).toEqual(["auto", 360, 480, 720]);
    expect(prev.isPreviewChoice("auto")).toBe(true);
    expect(prev.isPreviewChoice(480)).toBe(true);
    expect(prev.isPreviewChoice(540)).toBe(false);
    expect(prev.isPreviewChoice("720")).toBe(false);
  });
  test("Auto starts at the tier's size and steps down, never under 360p", () => {
    expect(prev.previewShort("auto", "full")).toBe(core.PREVIEW_P.full);
    expect(prev.previewShort("auto", "balanced")).toBe(core.PREVIEW_P.balanced);
    expect(prev.previewShort("auto", "light")).toBe(core.PREVIEW_P.light);
    expect([0, 1, 2, 3, 4, 9].map((n) => prev.previewShort("auto", "full", n))).toEqual([720, 540, 480, 360, 360, 360]);
    expect([0, 1, 2, 3].map((n) => prev.previewShort("auto", "balanced", n))).toEqual([540, 480, 360, 360]);
    expect(prev.previewShort("auto", "light", 5)).toBe(360);
    expect(prev.previewShort("auto", "full", -2)).toBe(720);
    expect(prev.PREVIEW_MIN).toBe(360);
  });
  test("a picked size stays as picked; 1080p falls to 720p off the full tier", () => {
    expect(prev.previewShort(480, "full", 3)).toBe(480);
    expect(prev.previewShort(1080, "full", 2)).toBe(1080);
    expect(prev.previewShort(1080, "balanced")).toBe(720);
    expect(prev.previewShort(720, "light")).toBe(720);
    expect(prev.canLower(480, "full", 0)).toBe(false);
    expect(prev.canLower("auto", "full", 0)).toBe(true);
    expect(prev.canLower("auto", "full", 3)).toBe(false);
    expect(prev.canLower("auto", "light", 0)).toBe(false);
  });
  test("Auto steps to the first size under what is drawn, and not at all when no step would draw less", () => {
    // Drawn at 720: the next step is 540.
    expect(prev.nextLower("auto", "full", 0, 720)).toBe(1);
    // The preview is 492 pixels on screen: 540 would change nothing, 480 does.
    expect(prev.nextLower("auto", "full", 0, 492)).toBe(2);
    expect(prev.previewShort("auto", "full", 2)).toBe(480);
    expect(prev.nextLower("auto", "full", 2, 480)).toBe(3);
    expect(prev.nextLower("auto", "full", 3, 360)).toBe(null);
    // A preview 246 pixels across is already under every step.
    expect(prev.nextLower("auto", "full", 0, 246)).toBe(null);
    expect(prev.nextLower("auto", "light", 0, 480)).toBe(null);
    expect(prev.nextLower(720, "full", 0, 720)).toBe(null);
  });
  const frame = 1000 / 30;
  test("smooth playback never lowers the preview", () => {
    const m = new prev.DropMeter();
    let now = 0;
    for (let i = 0; i < 600; i++) expect(m.push(4, frame, 30, (now += frame))).toBe(false);
  });
  test("a run of late frames lowers it once, then waits before judging again", () => {
    const m = new prev.DropMeter();
    let now = 0;
    let fired = 0;
    let at = -1;
    for (let i = 0; i < 80; i++) {
      now += frame * 3;
      if (m.push(frame, frame * 3, 30, now)) {
        fired++;
        if (at < 0) at = i;
      }
    }
    expect(at).toBe(prev.DROP_MIN - 1);
    expect(fired).toBe(1);
    // After the hold it can step again, when the first step brought the frames closer and they are still late.
    now += prev.DROP_HOLD_MS;
    let again = false;
    for (let i = 0; i < prev.DROP_MIN + 1; i++) again = m.push(frame, frame * 2.5, 30, (now += frame * 2.5)) || again;
    expect(again).toBe(true);
  });
  test("a step down that didn't bring the frames closer is the last: the size isn't what is slow", () => {
    const m = new prev.DropMeter();
    let now = 0;
    let fired = 0;
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < prev.DROP_MIN + 5; i++) if (m.push(2, frame * 3, 30, (now += frame * 3))) fired++;
      now += prev.DROP_HOLD_MS;
    }
    expect(fired).toBe(1);
    // A new start (another project, a picked size and back) judges afresh.
    m.reset();
    for (let i = 0; i < prev.DROP_MIN + 5; i++) if (m.push(2, frame * 3, 30, (now += frame * 3))) fired++;
    expect(fired).toBe(2);
    expect(prev.DROP_HELPED).toBeLessThan(1);
  });
  test("a 30 fps project shown at 20 frames a second is late; at 30 or 60 it is not", () => {
    for (const [gap, lowers] of [[50, true], [1000 / 30, false], [1000 / 60, false]] as const) {
      const m = new prev.DropMeter();
      let now = 0;
      let fired = false;
      for (let i = 0; i < prev.DROP_WINDOW; i++) fired = m.push(2, gap, 30, (now += gap)) || fired;
      expect(fired).toBe(lowers);
    }
    // A 60 fps project that only gets every other refresh is late too.
    const m = new prev.DropMeter();
    let now = 0;
    let fired = false;
    for (let i = 0; i < prev.DROP_WINDOW; i++) fired = m.push(2, 1000 / 30, 60, (now += 1000 / 30)) || fired;
    expect(fired).toBe(true);
  });
  test("a few late frames among good ones are not enough", () => {
    const m = new prev.DropMeter();
    let now = 0;
    for (let i = 0; i < 300; i++) {
      const late = i % 5 === 0;
      expect(m.push(late ? frame : 3, late ? frame * 3 : frame, 30, (now += frame))).toBe(false);
    }
  });
  test("a pause (a hidden tab, a seek) is not a missed frame and starts the count again", () => {
    const m = new prev.DropMeter();
    let now = 0;
    for (let i = 0; i < prev.DROP_MIN - 2; i++) m.push(frame, frame * 3, 30, (now += 100));
    expect(m.push(2, prev.DROP_PAUSE_MS, 30, (now += 1000))).toBe(false);
    expect(m.push(frame, frame * 3, 30, (now += 100))).toBe(false);
    m.reset();
    expect(m.push(frame, frame * 3, 30, (now += 100))).toBe(false);
  });
});

describe("R1584 wiring", () => {
  const worker = read("lib/client/render/render.worker.ts");
  const engine = read("lib/client/render/engine.ts");
  const capsJs = read("lib/client/render/caps.ts");
  const modal = read("components/editor/export/ExportModal.tsx");
  const preview = read("components/editor/Preview.tsx");
  const panels = read("components/editor/panels.tsx");
  const dev = read("components/editor/device.ts");
  const player = read("components/editor/player.ts");
  const lag = read("lib/client/render/lag.ts");
  const power = read("lib/client/render/power.ts");

  test("the worker rests between frames by the mode, and reports its speed without the rests", () => {
    expect(worker).toContain('import { DEFAULT_MODE, Pacer, Rate, fullSpeedMs, type Lag } from "@/lib/render/modes-core";');
    expect(worker).toContain("const pacer = new Pacer(mode);");
    expect(worker).toContain("onEncodedPacket: () => pacer.out(performance.now()),");
    expect(worker).toContain("pacer.after(now - f0, lag, now)");
    expect(worker).toContain("const rate = new Rate();");
    expect(worker).toContain("const workMs = fullSpeedMs(ms, rested, pacer.full);");
    expect(worker).toContain('else if (m.type === "lag") lag = m.level;');
  });
  test("a stop says whether the encoder refused or nobody knows why", () => {
    expect(worker).toContain("class EncoderProblem extends Problem {}");
    expect(worker).toContain('{ code: "encoder" as const }');
    expect(worker).toContain('code: "unexpected" });');
    expect(engine).toContain("if (m.code) problem.caps = failedAt(caps, settingsKey(doc, settings), m.code);");
    expect(capsJs).toContain("const next = noteFailure(c, key, kind, Date.now());");
    expect(capsJs).toContain("const next = learn(key ? noteSuccess(c, key) : c, run);");
  });
  test("the page tells the worker how busy it is, and a hidden tab is not read as busy", () => {
    expect(engine).toContain('const calm = watchLag((level) => send({ type: "lag", level }));');
    expect(lag).toContain('if (document.visibilityState === "hidden") {');
    expect(lag).toContain("return () => clearInterval(t);");
  });
  test("the battery is read only where the browser has one", () => {
    expect(power).toContain('if (typeof get !== "function") on(NO_POWER);');
    expect(power).toContain('b.addEventListener("levelchange", read);');
    expect(power).toContain('battery?.removeEventListener("chargingchange", read);');
    expect(modal).toContain("return watchPower(setPower);");
  });
  test("the export window: sizes this device can't make are off with why, and the mode is the person's", () => {
    expect(modal).toContain('export const SIZE_OFF: Record<SizeProblem, string> = { encoder: "Not supported on this device", profile: "More than this device makes safely", refused: "Didn\'t finish on this device before" };');
    expect(modal).toContain("disabled={locked || busy || (!!cant && p !== x)}");
    expect(modal).toContain('data-device={cant ?? "ok"}');
    expect(modal).toContain("const mode = picked ?? suggestedMode(power);");
    expect(modal).toContain("data-testid={`export-mode-${m}`}");
    expect(modal).toContain("mode: m }");
    expect(modal).toContain("ms: r.workMs");
    expect(modal).toContain("if (e instanceof DeviceProblem && e.caps) setCaps(e.caps);");
    expect(modal).toContain("return exactCaps(c, { width: canvasW, height: canvasH }, canvasFps);");
  });
  test("the export window says where it is made, in what format, and that the device does the work", () => {
    expect(modal).toContain('{device ? "On this device" : "On Outlly\'s servers"}');
    expect(modal).toContain("MP4, {CODEC_LABEL[codec]}, {QUALITY_LABEL[quality]}");
    expect(modal).toContain('data-testid="export-device-profile"');
    expect(modal).toContain("Powered by your device.");
    expect(modal).toContain("No graphics card is needed.");
    expect(modal).toContain('data-testid="device-export-left"');
    expect(modal).toContain('data-testid="device-export-low"');
    expect(modal).not.toMatch(/hardware/i);
    expect(modal).not.toMatch(/\u2014/);
  });
  test("the preview follows the picked quality and Auto steps down from the player's own frames", () => {
    expect(player).toContain("onFrame: ((costMs: number, gapMs: number) => void) | null = null;");
    expect(preview).toContain("previewShort(quality.choice, tier ?? \"balanced\", quality.lowered)");
    expect(preview).toContain("const meter = new DropMeter();");
    expect(preview).toContain("&& lowerPreview(t, drawn.current)) setLoweredTo(Date.now());");
    expect(preview).toContain("drawn.current = short;");
    expect(preview).toContain('data-testid="editor-preview-lowered"');
    expect(panels).toContain('testid="editor-preview-quality"');
    expect(panels).toContain("previewChoices(tier)");
    expect(dev).toContain('const PREVIEW_KEY = "outlly:preview-quality";');
    expect(dev).toContain("export function lowerPreview(tier: DeviceTier, drawnShort: number): boolean {");
    expect(dev).toContain("nextLower(now.choice, tier, now.lowered, drawnShort)");
    expect(panels).toContain("Auto draws the preview at up to");
  });

  test("an encoder that gives up part-way gets one fresh start with the software encoder, and the window says so", () => {
    // The browser's names for it; a refused size, a missing file or a stop are not retried.
    expect(job.encoderTripped("OperationError")).toBe(true);
    expect(job.encoderTripped("EncodingError")).toBe(true);
    for (const n of ["AbortError", "Error", "TypeError", "NotSupportedError", "", undefined, null]) expect(job.encoderTripped(n)).toBe(false);
    expect(worker).toContain("if (canceled || !encoderTripped((err as Error)?.name)) throw err;");
    // Once: the second go is not inside a try of its own.
    expect(worker.split("await attempt(spec, texts, stills, began, ").length - 1).toBe(2);
    expect(worker).toContain("await letGo(spec.file);\n      await attempt(spec, texts, stills, began, true);");
    // "Made in" is the whole wait, both goes; the speed kept is the finished go alone.
    expect(worker).toContain("const whole = Math.round(performance.now() - began);");
    expect(worker).toContain('post({ type: "done", file: spec.file, bytes, ms: whole, frames, workMs });');
    expect(worker).toContain('let accel: Accel = again ? "prefer-software" : spec.hw ? "prefer-hardware" : null;');
    expect(worker).toContain("...(accel ? { hardwareAcceleration: accel } : {}),");
    // The pictures handed over are kept for the second go and closed once, at the very end.
    expect(worker.split("for (const b of Object.values(texts)) b.close();").length - 1).toBe(1);
    expect(worker).toContain('post({ type: "progress", stage: "preparing", done: 0, frames, again });');
    expect(modal).toContain("{run.p.again && (");
    expect(modal).toContain('data-testid="device-export-again"');
    // The first estimate no longer holds once it has started over.
    expect(modal).toContain("run.expected && !run.p.again ?");
  });

  test("a Clipper clip made on the device follows the battery, and the dashboard names the preview size", () => {
    const clip = read("lib/client/clipper-device.ts");
    const power = read("lib/client/render/power.ts");
    const dash = read("components/editor/EditorDashboard.tsx");
    expect(clip).toContain("const mode = suggestedMode(await readPower());");
    expect(clip).toContain("files: new Map(), caps, mode, refs, stills, relink:");
    expect(power).toContain("export function readPower(waitMs = 400): Promise<Power> {");
    // No answer in time is "nothing to read", never a made-up level.
    expect(power).toContain("done(NO_POWER);");
    expect(dash).toContain("previewShort(quality.choice, tier, quality.lowered)");
  });
});
