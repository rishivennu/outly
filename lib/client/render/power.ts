import { NO_POWER, type Power } from "@/lib/render/modes-core";

/**
 * R1584: the battery, where the browser shows one (Chrome, Edge and the Android app's page do; Safari and Firefox
 * don't). `on` is told now and on every change; where there is nothing to read it is told NO_POWER once, and
 * nothing is guessed.
 */
type Battery = EventTarget & { level: number; charging: boolean };

export function watchPower(on: (p: Power) => void): () => void {
  let live = true;
  let battery: Battery | null = null;
  const read = () => {
    if (!live || !battery) return;
    const level = Number.isFinite(battery.level) ? Math.min(1, Math.max(0, battery.level)) : null;
    on({ level, charging: typeof battery.charging === "boolean" ? battery.charging : null });
  };
  const get = (navigator as Navigator & { getBattery?: () => Promise<Battery> }).getBattery;
  if (typeof get !== "function") on(NO_POWER);
  else
    get.call(navigator).then(
      (b) => {
        if (!live) return;
        battery = b;
        b.addEventListener("levelchange", read);
        b.addEventListener("chargingchange", read);
        read();
      },
      () => live && on(NO_POWER),
    );
  return () => {
    live = false;
    battery?.removeEventListener("levelchange", read);
    battery?.removeEventListener("chargingchange", read);
  };
}

/** One reading, for a render that has no mode picker (Clipper). No answer within `waitMs` is NO_POWER: nothing is guessed. */
export function readPower(waitMs = 400): Promise<Power> {
  return new Promise((done) => {
    let off = () => {};
    const timer = setTimeout(() => {
      off();
      done(NO_POWER);
    }, waitMs);
    off = watchPower((p) => {
      clearTimeout(timer);
      // watchPower may answer before it returns its stop function.
      queueMicrotask(() => off());
      done(p);
    });
  });
}
