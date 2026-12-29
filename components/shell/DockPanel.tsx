"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { MAIN } from "./nav-items";
import { DOCK_DEFAULT, DOCK_HREF, dockOrder, type DockLook, type DockMode, type DockMotion, type DockPatch, type DockPrefs, type DockQuick } from "@/lib/client/dock-core";
import { DOCK_PANEL_EVENT, saveDock, useDockPrefs } from "@/lib/client/dock-prefs";
import { dockVars, runSettle } from "@/lib/client/dock-motion";
import { cn } from "@/lib/utils";

const item = (q: DockQuick) => MAIN.find((m) => m.href === DOCK_HREF[q])!;
const MODES: { id: DockMode; label: string }[] = [
  { id: "dynamic", label: "Dynamic" },
  { id: "expanded", label: "Always expanded" },
];
const MOTIONS: { id: DockMotion; label: string }[] = [
  { id: "spring", label: "Spring" },
  { id: "smooth", label: "Smooth" },
  { id: "reduced", label: "Reduced motion" },
];
const LOOKS: { id: DockLook; label: string }[] = [
  { id: "glass", label: "Liquid Glass" },
  { id: "solid", label: "Solid" },
];
const QUICKS: DockQuick[] = ["home", "create", "calendar", "inbox", "analytics"];

/** A radio group drawn as the studio's segmented control (arrows move along it, as the Calendar's ViewSwitch). */
function Choice<T extends string>({ label, value, options, onChange, icons }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; icons?: boolean }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent) => {
    const i = options.findIndex((o) => o.id === value);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : step ? (i + step + options.length) % options.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(options[to]!.id);
    refs.current[to]?.focus();
  };
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium" id={`dock-${label}`}>
        {label}
      </p>
      <div role="radiogroup" aria-labelledby={`dock-${label}`} onKeyDown={onKey} className="gseg flex w-full rounded-full bg-secondary/70 p-1 hairline">
        {options.map((o, i) => {
          const on = o.id === value;
          const Icon = icons ? item(o.id as DockQuick).icon : null;
          return (
            <button
              key={o.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={Icon ? o.label : undefined}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(o.id)}
              className={cn(
                "relative grid min-h-11 min-w-11 flex-1 place-items-center rounded-full px-1.5 text-[13px] font-medium transition-[color,background-color,box-shadow] duration-200 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:text-sm",
                on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
              )}
            >
              {Icon ? <Icon className="h-5 w-5" strokeWidth={2} aria-hidden="true" /> : o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const PREVIEW_W = 264;

/**
 * R1620: a small dock that folds and opens like the real one: the same CSS (.mtab[data-dock]), the same geometry and the
 * same settle, 264px wide, or what a narrow phone leaves. Controls: a slider that scrubs it and Play, which folds it and opens it again; `loop`
 * plays it on its own (the announcement). It follows the choices: order, quick action, motion and look.
 */
export function DockPreview({ prefs, loop = false }: { prefs: DockPrefs; loop?: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const stop = useRef<(() => void) | null>(null);
  const p = useRef(0);
  const [playing, setPlaying] = useState(false);
  const order = dockOrder(prefs.quick);
  const still = () => prefs.motion === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const draw = (x: number) => {
    p.current = x;
    if (bar.current) dockVars(bar.current, x);
    if (range.current) range.current.value = String(Math.round(x * 100));
  };
  const go = (to: 0 | 1, then?: () => void) => {
    stop.current?.();
    stop.current = runSettle({ el: bar.current, from: p.current, to, motion: still() ? "reduced" : prefs.motion, frame: draw, done: () => then?.() });
  };
  const halt = () => {
    stop.current?.();
    stop.current = null;
    clearTimeout(wait.current);
    setPlaying(false);
  };
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  const play = () => {
    setPlaying(true);
    const fold = () =>
      go(1, () => {
        wait.current = setTimeout(
          () =>
            go(0, () => {
              if (loop) wait.current = setTimeout(fold, 1400);
              else setPlaying(false);
            }),
          900,
        );
      });
    fold();
  };
  useEffect(() => {
    draw(0);
    if (loop) {
      wait.current = setTimeout(play, 700);
    }
    return () => {
      stop.current?.();
      clearTimeout(wait.current);
    };
  }, [loop, prefs.motion]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-3">
      <div className="relative grid h-[104px] [container-type:inline-size] place-items-end overflow-hidden rounded-[24px] bg-[linear-gradient(180deg,hsl(var(--foreground)/0.04),hsl(var(--foreground)/0.1))] pb-4" aria-hidden="true">
        <div className="absolute inset-x-6 top-4 space-y-2">
          <span className="block h-2 w-3/4 rounded-full bg-foreground/10" />
          <span className="block h-2 w-1/2 rounded-full bg-foreground/10" />
        </div>
        <div ref={bar} data-dock="" data-look={prefs.look} className="mtab dock-prev relative flex items-stretch" style={{ ["--dock-full" as string]: `min(${PREVIEW_W}px, 100cqw - 16px)`, ["--i" as string]: 2, ["--n" as string]: 5 }}>
          <div className="mtab-track">
            <span className="mtab-ind" />
            {order.map((q, i) => {
              const Icon = item(q).icon;
              return (
                <div key={q} data-quick={i === 2 ? "" : undefined} aria-current={i === 2 ? "true" : undefined} style={{ ["--k" as string]: 2 - i }} className="mtab-item flex min-w-0 flex-1 items-center justify-center">
                  <span className="mtab-pill relative grid h-[32px] w-[56px] place-items-center">
                    <Icon className="mtab-ico relative h-[22px] w-[22px]" strokeWidth={2} />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {!loop && (
        <div className="flex items-center gap-3">
          <Button type="button" variant="outline" size="icon" aria-label={playing ? "Stop the preview" : "Play the preview"} onClick={() => (playing ? halt() : play())}>
            {playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          </Button>
          <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-sm text-muted-foreground">
            <span className="shrink-0 max-[359px]:hidden">Expanded</span>
            <input
              ref={range}
              type="range"
              min={0}
              max={100}
              defaultValue={0}
              aria-label="Preview how far the navigation folds"
              className="h-11 min-w-0 flex-1 accent-[hsl(var(--lime))]"
              onInput={(e) => {
                halt();
                draw(Number(e.currentTarget.value) / 100);
              }}
            />
            <span className="shrink-0 max-[359px]:hidden">Collapsed</span>
          </label>
        </div>
      )}
    </div>
  );
}

/**
 * R1620: the navigation settings, one component for Settings > Appearance > Navigation, the long-press panel and the
 * announcement. Every pick saves at once (this device first, then the account).
 */
export function DockCustomizer() {
  const prefs = useDockPrefs();
  const toast = useToast();
  const set = (change: DockPatch | "reset") =>
    void saveDock(change).catch(() => toast("Saved on this device. It will sync to your account when you are back online.", "error"));
  const isDefault = prefs.mode === DOCK_DEFAULT.mode && prefs.quick === DOCK_DEFAULT.quick && prefs.motion === DOCK_DEFAULT.motion && prefs.look === DOCK_DEFAULT.look;
  return (
    <div className="space-y-5" data-dock-customizer="">
      <DockPreview prefs={prefs} />
      <Choice label="Navigation mode" value={prefs.mode} options={MODES} onChange={(mode) => set({ mode })} />
      <div className="space-y-1">
        <Choice label="Quick action" value={prefs.quick} options={QUICKS.map((q) => ({ id: q, label: item(q).label }))} onChange={(quick) => set({ quick })} icons />
        <p className="text-[13px] text-muted-foreground">{item(prefs.quick).label} stays in the centre when the navigation folds.</p>
      </div>
      <Choice label="Animation" value={prefs.motion} options={MOTIONS} onChange={(motion) => set({ motion })} />
      <Choice label="Appearance" value={prefs.look} options={LOOKS} onChange={(look) => set({ look })} />
      <Button type="button" variant="ghost" disabled={isDefault} onClick={() => set("reset")}>
        <RotateCcw className="h-4 w-4" aria-hidden="true" /> Reset to default
      </Button>
    </div>
  );
}

/** Settings > Appearance: the Navigation card. */
export function DockPref() {
  return (
    <section id="phone-navigation" className="glass scroll-mt-24 rounded-[32px] p-6 sm:p-8" aria-labelledby="dock-pref-h">
      <h2 id="dock-pref-h" className="text-2xl font-semibold tracking-tight">
        Navigation
      </h2>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">The tab bar on your phone. It folds into your quick action as you scroll, on this device and every other.</p>
      <div className="mt-5 max-w-md">
        <DockCustomizer />
      </div>
    </section>
  );
}

/** The panel as a bottom sheet, opened by a long-press on the dock (openDockPanel). */
export function DockPanelSheet() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(DOCK_PANEL_EVENT, show);
    return () => window.removeEventListener(DOCK_PANEL_EVENT, show);
  }, []);
  return (
    <Sheet open={open} onOpenChange={setOpen} title="Navigation" description="Choose what stays visible and how it moves." side="center">
      <DockCustomizer />
    </Sheet>
  );
}
