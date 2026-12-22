"use client";
import { useEffect, useState } from "react";

/**
 * R1563: the Editor's playhead. One clock that the preview, the timeline and the inspector all read. While it plays
 * it moves with the screen's own frames (requestAnimationFrame); listeners are called on every move, so the canvas
 * and the playhead line follow without React drawing the whole screen 60 times a second.
 *
 * `rate` is how fast and which way it runs: 1 forwards, 2 and 4 faster (L), negative backwards (J). Times are
 * microseconds. It stops at the end of the timeline and at 0.
 */
export class Clock {
  t = 0;
  playing = false;
  rate = 1;
  /** Where the timeline ends. */
  dur = 0;
  private subs = new Set<() => void>();
  private raf = 0;
  private last = 0;

  on(fn: () => void): () => void {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  }

  private emit() {
    for (const fn of [...this.subs]) fn();
  }

  seek(t: number) {
    const next = Math.max(0, Math.min(Math.round(t), Math.max(this.dur, 0)));
    if (next === this.t) return;
    this.t = next;
    this.emit();
  }

  setDur(dur: number) {
    this.dur = dur;
    if (this.t > dur) {
      this.t = dur;
      this.emit();
    }
  }

  play(rate = 1) {
    if (this.dur <= 0) return;
    if (rate > 0 && this.t >= this.dur) this.t = 0;
    if (rate < 0 && this.t <= 0) return;
    this.rate = rate;
    if (!this.playing) {
      this.playing = true;
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
    this.emit();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.rate = 1;
    cancelAnimationFrame(this.raf);
    this.emit();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play(1);
  }

  private tick = (now: number) => {
    if (!this.playing) return;
    // A tab that slept comes back with one long frame: never jump more than a quarter of a second.
    const dt = Math.min(250, now - this.last);
    this.last = now;
    const next = this.t + dt * 1000 * this.rate;
    if (next >= this.dur || next <= 0) {
      this.t = next <= 0 ? 0 : this.dur;
      this.playing = false;
      this.rate = 1;
      this.emit();
      return;
    }
    this.t = Math.round(next);
    this.emit();
    this.raf = requestAnimationFrame(this.tick);
  };

  dispose() {
    // The listeners stay: in development React unmounts and mounts again, and they are the same ones.
    cancelAnimationFrame(this.raf);
    this.playing = false;
  }
}

/** Whether it plays and how fast: changes rarely, so React can follow it. */
export function useClockState(clock: Clock): { playing: boolean; rate: number } {
  const [s, setS] = useState({ playing: clock.playing, rate: clock.rate });
  useEffect(
    () =>
      clock.on(() => {
        setS((old) => (old.playing === clock.playing && old.rate === clock.rate ? old : { playing: clock.playing, rate: clock.rate }));
      }),
    [clock],
  );
  return s;
}

/**
 * The playhead as React state. Paused it is exact; while playing it is refreshed `hz` times a second, which is enough
 * for a time read-out and the inspector, and cheap.
 */
export function usePlayhead(clock: Clock, hz = 8): number {
  const [t, setT] = useState(clock.t);
  useEffect(() => {
    let last = 0;
    return clock.on(() => {
      const now = performance.now();
      if (clock.playing && now - last < 1000 / hz) return;
      last = now;
      setT(clock.t);
    });
  }, [clock, hz]);
  return t;
}
