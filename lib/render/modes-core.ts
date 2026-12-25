/**
 * R1584: how hard the device works while it makes a video, and what it knows about its battery. Plain data and
 * arithmetic: the render worker rests between frames by `Pacer`, the page tells it how busy the screen is
 * (`lagLevel`) and reads the battery where the browser shows one. Nothing here guesses a temperature or a battery
 * level a browser doesn't report, and no mode goes past the limits the device check set.
 */

export const RENDER_MODES = ["saver", "balanced", "max"] as const;
export type RenderMode = (typeof RENDER_MODES)[number];
export const isRenderMode = (v: unknown): v is RenderMode => typeof v === "string" && (RENDER_MODES as readonly string[]).includes(v);
export const DEFAULT_MODE: RenderMode = "balanced";

export const MODE_LABEL: Record<RenderMode, string> = { saver: "Battery saver", balanced: "Balanced", max: "Maximum performance" };
export const MODE_NOTE: Record<RenderMode, string> = {
  saver: "Works about half the time, so the device stays cooler and easy to use. Takes about twice as long.",
  balanced: "Full speed while the device keeps up, slower when the screen starts to stutter.",
  max: "Rests only when the screen stops answering. Fastest, but it uses more battery and can warm the device.",
};

/** How busy the page is: 0 keeping up, 1 stuttering, 2 barely answering. */
export type Lag = 0 | 1 | 2;
/** The page checks its own clock this often; a late check is the measure. */
export const LAG_TICK_MS = 100;
export const LAG_WINDOW = 10;
export const LAG_SOME_MS = 80;
export const LAG_HEAVY_MS = 250;

/** From how late the page's last checks ran (ms each): the mean of the newest LAG_WINDOW. */
export function lagLevel(lateMs: readonly number[]): Lag {
  const xs = lateMs.slice(-LAG_WINDOW).filter((x) => Number.isFinite(x));
  if (!xs.length) return 0;
  const mean = xs.reduce((a, b) => a + Math.max(0, b), 0) / xs.length;
  return mean >= LAG_HEAVY_MS ? 2 : mean >= LAG_SOME_MS ? 1 : 0;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The longest one rest lasts, so a stop or a new mode is never far away. */
export const REST_MAX_MS = 300;

/**
 * The rest after a frame. `workMs` is what the render loop spent on it; `fullMs` is what a frame takes from start
 * to start at full speed (0 while that isn't known). The two differ because the encoder runs beside the loop: it
 * keeps working through a rest, so a rest as long as the loop's own work barely slows the render (measured in
 * R1584: 3.0 s against 2.6 s for 300 frames).
 *  - saver: the frame's slot becomes twice the full-speed time, so the device is busy about half the time.
 *  - balanced: none while the page keeps up, half a frame's time when it stutters, one and a half when it barely answers.
 *  - max: none, except a short one when the page barely answers (a frozen screen helps nobody).
 */
export function restMs(mode: RenderMode, lag: Lag, workMs: number, fullMs = 0): number {
  const w = Number.isFinite(workMs) && workMs > 0 ? workMs : 0;
  const f = Number.isFinite(fullMs) && fullMs > 0 ? fullMs : 0;
  if (mode === "saver") return clamp(Math.round(Math.max(w, 2 * f - w) * (lag === 2 ? 2 : 1)), 4, REST_MAX_MS);
  const c = Math.max(w, f);
  if (mode === "balanced") return lag === 0 ? 0 : clamp(Math.round(c * (lag === 1 ? 0.5 : 1.5)), lag === 1 ? 4 : 8, REST_MAX_MS);
  return lag === 2 ? clamp(Math.round(c * 0.25), 4, 60) : 0;
}

/**
 * Timing a frame at full speed. The encoder's finished frames are counted: the first PACE_SKIP of a run are left
 * out, then PACE_SAMPLE are timed together, again and again. The frames going in can't say this: a hardware encoder
 * takes its first frames in faster than it makes them (measured in R1584 on a desktop: the first 30 went in at 8 ms
 * each, the rest at 13 ms). It also hands its first frames back in a burst, so the first timed group reads fast too
 * (about 7 ms a frame against 10 on the same desktop): Battery saver waits for PACE_WINDOWS groups and keeps the
 * newest. Only when no finished frame is seen by PACE_LIMIT frames are the newest frames going in used instead.
 */
export const PACE_SKIP = 4;
export const PACE_SAMPLE = 24;
export const PACE_WINDOWS = 2;
export const PACE_LIMIT = 120;
/** Battery saver times itself at full speed again this often, so a change in the video is noticed. */
export const PACE_AGAIN_MS = 60000;

/**
 * Decides each rest of one render. It learns the full-speed time of a frame from frames that ran without a rest:
 * Balanced and Maximum do that all the time; Battery saver runs without rests until it has been timed (about
 * PACE_SKIP + PACE_WINDOWS * PACE_SAMPLE frames, more with an encoder that holds frames back) and again every
 * PACE_AGAIN_MS, while the page keeps up.
 */
export class Pacer {
  /** What a frame takes at full speed (ms, start to start); 0 until it has been timed. */
  full = 0;
  /** Frames are running without rests. */
  private flowing = false;
  private outs = 0;
  private outMark = 0;
  private ins = 0;
  private inMark = 0;
  private learnt = false;
  private windows = 0;
  private timing = true;
  private again = 0;
  constructor(readonly mode: RenderMode) {}

  /** The encoder finished a frame at `now`. */
  out(now: number): void {
    if (!this.flowing) return;
    this.outs++;
    if (this.outs === PACE_SKIP) this.outMark = now;
    else if (this.outs === PACE_SKIP + PACE_SAMPLE) {
      this.learn((now - this.outMark) / PACE_SAMPLE, now, false);
      this.outs = PACE_SKIP;
      this.outMark = now;
    }
  }

  /** The rest (ms) after a frame the loop spent `workMs` on and finished at `now`, with the page at `lag`. */
  after(workMs: number, lag: Lag, now: number): number {
    if (!this.timing && now >= this.again) this.timing = true;
    const free = this.mode === "saver" && lag === 0 && this.timing;
    const rest = free ? 0 : restMs(this.mode, lag, workMs, this.full);
    if (rest > 0) {
      this.flowing = false;
      return rest;
    }
    if (!this.flowing) {
      this.flowing = true;
      this.outs = 0;
      this.ins = 0;
      this.learnt = false;
      this.windows = 0;
    }
    this.ins++;
    if (this.ins === PACE_LIMIT - PACE_SAMPLE) this.inMark = now;
    else if (this.ins === PACE_LIMIT && !this.learnt) this.learn((now - this.inMark) / PACE_SAMPLE, now, true);
    return 0;
  }

  /** `settled`: these frames are past the encoder's first burst, so one group is enough. */
  private learn(per: number, now: number, settled: boolean) {
    if (!(per > 0)) return;
    this.full = per;
    this.learnt = true;
    this.windows++;
    if (!settled && this.windows < PACE_WINDOWS) return;
    this.timing = false;
    this.again = now + PACE_AGAIN_MS;
  }
}

/**
 * The time a render would have taken at full speed, for what the device learns about itself: the whole time, with
 * each rested frame counted at the full-speed time (or, while that was never timed, just without the rests).
 */
export function fullSpeedMs(ms: number, rested: { ms: number; slotMs: number; frames: number }, fullMs: number): number {
  const v = fullMs > 0 ? ms - rested.slotMs + rested.frames * fullMs : ms - rested.ms;
  return Math.max(1, Math.round(Math.min(ms, v)));
}

/** How much longer than the measured time a mode takes (the estimate shown before starting). */
export const MODE_SLOWDOWN: Record<RenderMode, number> = { saver: 2, balanced: 1, max: 1 };
export const modeSeconds = (seconds: number | null, mode: RenderMode) => (seconds === null ? null : Math.max(1, Math.ceil(seconds * MODE_SLOWDOWN[mode])));

/** Frames a second over the last few seconds of a render, for the time left. */
export class Rate {
  private marks: { at: number; done: number }[] = [];
  constructor(private spanMs = 4000) {}
  push(at: number, done: number): number | null {
    this.marks.push({ at, done });
    while (this.marks.length > 2 && at - this.marks[1]!.at >= this.spanMs) this.marks.shift();
    const first = this.marks[0]!;
    const ms = at - first.at;
    if (ms < 1000 || done <= first.done) return null;
    return Math.round(((done - first.done) / (ms / 1000)) * 10) / 10;
  }
}

/** Enough of the render has run for its own speed to say when it ends. */
export const REMAINING_MIN_DONE = 0.05;
export const REMAINING_MIN_MS = 5000;

/** Seconds left, from the render's own recent speed; null until that is worth trusting. */
export function remainingSeconds(p: { done: number; frames: number; rate?: number | null }, elapsedMs: number): number | null {
  if (!(p.frames > 0) || !p.rate || p.rate <= 0) return null;
  if (p.done / p.frames < REMAINING_MIN_DONE || elapsedMs < REMAINING_MIN_MS) return null;
  return Math.max(1, Math.ceil((p.frames - p.done) / p.rate));
}

/* ------------------------------------------------------------------ the battery */

/** What the browser says about the battery: a share from 0 to 1 and whether it is charging. null where it doesn't say (Safari, Firefox). */
export type Power = { level: number | null; charging: boolean | null };
export const NO_POWER: Power = { level: null, charging: null };
export const LOW_BATTERY = 0.2;
export const VERY_LOW_BATTERY = 0.1;

const onBattery = (p: Power) => p.charging === false && p.level !== null;
export const batteryLow = (p: Power) => onBattery(p) && p.level! <= LOW_BATTERY;
export const batteryVeryLow = (p: Power) => onBattery(p) && p.level! <= VERY_LOW_BATTERY;
const pct = (p: Power) => `${Math.round((p.level ?? 0) * 100)}%`;

/** The mode offered first: Battery saver on a low battery that isn't charging, else Balanced. Never Maximum by itself. */
export const suggestedMode = (p: Power): RenderMode => (batteryLow(p) ? "saver" : DEFAULT_MODE);

/** A line about the battery for this choice, or null when there is nothing true to say. */
export function powerNote(p: Power, mode: RenderMode): string | null {
  if (batteryVeryLow(p)) return `The battery is at ${pct(p)} and not charging. Plug in first, or make it on Outlly's servers.`;
  if (batteryLow(p)) return mode === "saver" ? `The battery is at ${pct(p)} and not charging. Battery saver is the gentlest way to make it here.` : `The battery is at ${pct(p)} and not charging. Battery saver is easier on it.`;
  if (mode === "max" && p.charging === false) return "Maximum performance uses more battery and can warm the device. It is not plugged in.";
  if (mode === "max") return "Maximum performance uses more battery and can warm the device.";
  return null;
}

/** While a render runs: the battery fell low and nothing is charging it. */
export function powerWarning(p: Power): string | null {
  if (batteryVeryLow(p)) return `The battery is at ${pct(p)} and not charging. Plug in, or stop and make it on Outlly's servers.`;
  return null;
}
