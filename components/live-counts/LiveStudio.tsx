"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { Minimize2, Smartphone, Volume2, VolumeX } from "lucide-react";
import type { LiveNum, PostKey } from "@/lib/live-counts/core";
import { linkWords, type Link, type Progress } from "@/lib/live-counts/view-core";
import { cn } from "@/lib/utils";
import { Figure, MilestoneBar, Pulse } from "./parts";

export type StudioStat = { label: string; num: LiveNum; metric: PostKey | "followers" };

type WakeLock = { release: () => Promise<void> };
type WakeNav = Navigator & { wakeLock?: { request: (kind: "screen") => Promise<WakeLock> } };

/** Two soft notes for a milestone. Made in the browser, so there is no sound file to load. */
export function chime() {
  try {
    const A = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!A) return;
    const ctx = new A();
    const t = ctx.currentTime;
    for (const [hz, at] of [[880, 0], [1318.5, 0.14]] as const) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t + at);
      g.gain.exponentialRampToValueAtTime(0.1, t + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.55);
      o.connect(g).connect(ctx.destination);
      o.start(t + at);
      o.stop(t + at + 0.6);
    }
    setTimeout(() => void ctx.close().catch(() => {}), 1200);
  } catch {
    /* no sound on this device */
  }
}
export const buzz = () => {
  try {
    navigator.vibrate?.([30, 50, 30]);
  } catch {
    /* no vibration on this device */
  }
};
export const canBuzz = () => typeof navigator !== "undefined" && typeof navigator.vibrate === "function";

/**
 * Live Studio: the counters alone, edge to edge, always dark. It asks the browser for full screen and to keep the
 * screen awake where those exist (an iPhone has no full screen for a page: the layer still covers it). Portrait or
 * landscape: the number takes the room there is. Exit is a button, Escape, or leaving full screen.
 * It shows exactly the numbers the page under it shows; nothing here counts on its own.
 */
export function LiveStudio({ title, sub, views, platform, stats, progress, cheer, link, readAt, now, sound, onSound, vibrate, onVibrate, onExit }: { title: string; sub: ReactNode; views: LiveNum; platform: string | null; stats: StudioStat[]; progress: Progress | null; cheer: string | null; link: Link; readAt: number | null; now: number; sound: boolean; onSound: (v: boolean) => void; vibrate: boolean; onVibrate: (v: boolean) => void; onExit: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const leave = useRef(onExit);
  leave.current = onExit;

  useEffect(() => {
    const el = box.current;
    const before = document.activeElement as HTMLElement | null;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    exit.current?.focus({ preventScroll: true });
    let full = false;
    el?.requestFullscreen?.({ navigationUI: "hide" })
      .then(() => {
        full = true;
      })
      .catch(() => {});
    const onFull = () => {
      if (full && !document.fullscreenElement) leave.current();
    };
    let lock: WakeLock | null = null;
    let gone = false;
    const awake = () => {
      if (gone || document.visibilityState !== "visible") return;
      (navigator as WakeNav).wakeLock
        ?.request("screen")
        .then((l) => {
          if (gone) void l.release().catch(() => {});
          else lock = l;
        })
        .catch(() => {});
    };
    awake();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return leave.current();
      if (e.key !== "Tab" || !el) return;
      // The page under the layer is out of reach while it is open.
      const all = [...el.querySelectorAll<HTMLElement>("button")];
      if (!all.length) return;
      const i = all.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
    };
    document.addEventListener("fullscreenchange", onFull);
    document.addEventListener("visibilitychange", awake);
    document.addEventListener("keydown", key);
    return () => {
      gone = true;
      document.removeEventListener("fullscreenchange", onFull);
      document.removeEventListener("visibilitychange", awake);
      document.removeEventListener("keydown", key);
      void lock?.release().catch(() => {});
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      root.style.overflow = overflow;
      before?.focus?.({ preventScroll: true });
    };
  }, []);

  const tool = "inline-grid h-11 w-11 place-items-center rounded-full text-white/80 transition-colors [@media(hover:hover)]:hover:bg-white/10 [@media(hover:hover)]:hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    <div ref={box} role="dialog" aria-modal="true" aria-label="Live Studio" data-lenis-prevent="" data-live-studio="" className="dark fixed inset-0 z-[300] flex flex-col overflow-hidden bg-black text-foreground" style={{ padding: "max(12px, var(--sa-t)) max(16px, var(--sa-r)) max(12px, var(--sa-b)) max(16px, var(--sa-l))" }}>
      <div className="flex shrink-0 items-center gap-2">
        <Pulse on={link === "live"} />
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">
          Outlly Live <span className="font-normal text-muted-foreground max-sm:hidden">· {linkWords(link, readAt, now)}</span>
        </p>
        <button type="button" aria-pressed={sound} onClick={() => onSound(!sound)} aria-label="Milestone sound" title={sound ? "Milestone sound is on" : "Milestone sound is off"} className={tool}>
          {sound ? <Volume2 className="h-5 w-5 text-lime" aria-hidden="true" /> : <VolumeX className="h-5 w-5" aria-hidden="true" />}
        </button>
        {canBuzz() && (
          <button type="button" aria-pressed={vibrate} onClick={() => onVibrate(!vibrate)} aria-label="Milestone vibration" title={vibrate ? "Milestone vibration is on" : "Milestone vibration is off"} className={cn(tool, "relative")}>
            <Smartphone className={cn("h-5 w-5", vibrate && "text-lime")} aria-hidden="true" />
            {/* the icon's colour is not the only sign: a small bar under it when on */}
            {vibrate && <span className="absolute mt-8 h-0.5 w-4 rounded-full bg-lime" aria-hidden="true" />}
          </button>
        )}
        <button ref={exit} type="button" onClick={onExit} className="inline-flex h-11 items-center gap-2 rounded-full bg-white/10 px-4 text-sm font-semibold text-white [@media(hover:hover)]:hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <Minimize2 className="h-4 w-4" aria-hidden="true" />
          Exit
        </button>
      </div>

      <div className="mx-auto flex min-h-0 w-full max-w-[110rem] flex-1 flex-col items-center justify-center gap-[clamp(0.5rem,2.5vh,2rem)] text-center">
        <div className="min-w-0 max-w-full">
          <p className="truncate text-[clamp(1rem,2.4vh,1.5rem)] font-semibold">{title}</p>
          <div className="truncate text-[clamp(0.8125rem,1.8vh,1.0625rem)] text-muted-foreground">{sub}</div>
        </div>
        <div className="w-full [container-type:inline-size]">
          <div className={cn("flex justify-center", cheer && "energy-text")}>
            <Figure num={views} metric="views" platform={platform} className="display" fit={{ max: "min(40vh, 22rem)", min: "2.5rem" }} wordClass="display text-[clamp(2rem,8vh,5rem)]" />
          </div>
          <p className="mt-[0.4vh] text-[clamp(0.8125rem,2vh,1.25rem)] font-medium uppercase tracking-[0.2em] text-muted-foreground">Views</p>
        </div>
        {views.v !== null && (progress || cheer) && <MilestoneBar p={progress} cheer={cheer} big className="w-full max-w-3xl text-left [@media(max-height:420px)]:hidden" />}
        {/* A short landscape phone keeps the celebration even where the bar has no room. */}
        {cheer && <p role="status" className="hidden rounded-full bg-lime px-4 py-1.5 text-base font-semibold text-lime-foreground [@media(max-height:420px)]:block">{cheer}</p>}
        <dl className="grid w-full max-w-5xl grid-cols-2 gap-x-4 gap-y-[1.5vh] sm:grid-cols-4 [@media(max-height:560px)]:grid-cols-4 [@media(max-height:330px)]:hidden">
          {stats.map((s) => (
            <div key={s.label} className="flex min-w-0 flex-col-reverse">
              <dt className="mt-0.5 text-balance text-[clamp(0.6875rem,1.6vh,0.9375rem)] font-medium uppercase leading-tight tracking-[0.14em] text-muted-foreground">{s.label}</dt>
              <dd className="flex justify-center [container-type:inline-size]">
                <Figure num={s.num} metric={s.metric} platform={platform} className="display" fit={{ max: "clamp(1.5rem, 6vh, 3.5rem)", min: "1rem" }} wordClass="text-sm" why={false} />
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="shrink-0 truncate text-center text-xs text-muted-foreground sm:hidden">{linkWords(link, readAt, now)}</p>
    </div>
  );
}
