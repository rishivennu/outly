import { LAG_TICK_MS, LAG_WINDOW, lagLevel, type Lag } from "@/lib/render/modes-core";

/**
 * R1584: how busy this page is while a video is made on the device, from its own clock: a check every LAG_TICK_MS,
 * and how late each one ran. `onLevel` is told when the level changes. A hidden tab's clock is slowed by the browser
 * on purpose, so it is not read as a busy page.
 */
export function watchLag(onLevel: (level: Lag) => void): () => void {
  let last = performance.now();
  let level: Lag = 0;
  let skip = false;
  const late: number[] = [];
  const t = setInterval(() => {
    const now = performance.now();
    const d = now - last - LAG_TICK_MS;
    last = now;
    if (document.visibilityState === "hidden") {
      late.length = 0;
      skip = true;
      if (level !== 0) onLevel((level = 0));
      return;
    }
    if (skip) {
      skip = false;
      return;
    }
    late.push(d);
    if (late.length > LAG_WINDOW) late.shift();
    const l = lagLevel(late);
    if (l !== level) onLevel((level = l));
  }, LAG_TICK_MS);
  return () => clearInterval(t);
}
