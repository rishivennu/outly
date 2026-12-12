"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, PanelBottom, PanelLeft, SlidersHorizontal } from "lucide-react";
import { DockItem } from "@/components/ui/motion/Dock";
import { NAV_TILES, NavPreview } from "@/components/settings/NavStylePref";
import { useToast } from "@/components/shared/Toast";
import { ApiError } from "@/lib/client/api";
import { track } from "@/lib/analytics/track";
import type { NavStyle } from "@/lib/nav-config";
import { PANEL } from "@/lib/motion/fluid";
import { usePanelPresence } from "@/lib/motion/useFluid";
import { cn } from "@/lib/utils";
import { useNavStyle } from "./NavStyleProvider";

/** How long the popover stays after a pick, so the solid highlight is seen moving before it closes. */
const SETTLE_MS = 220;
/** Picking the other style swaps the rail for the dock (or back) and unmounts this trigger; the new one takes focus. */
let refocus = false;

/**
 * R1291: the one-tap sidebar/dock picker, in the rail's footer and in the dock. Reads and writes the shared
 * NavStyleProvider, so the frame switches at once; Settings > Personalization stays the long form.
 */
export function NavStyleSwitch({ variant, wrap }: { variant: "rail" | "dock"; wrap?: (trigger: React.ReactElement) => React.ReactNode }) {
  const { style, canSwitch, busy, set } = useNavStyle();
  const toast = useToast();
  const path = usePathname();
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const slot = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const shown = usePanelPresence(open, panel, PANEL.rise, variant === "rail" ? "0% 100%" : "50% 100%");

  const trigger = useCallback((): HTMLElement | null => btn.current ?? slot.current?.querySelector("button") ?? null, []);

  useEffect(() => {
    if (!refocus) return;
    refocus = false;
    trigger()?.focus();
  }, [trigger]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const close = useCallback((back: boolean) => {
    window.clearTimeout(timer.current);
    setOpen(false);
    if (back) trigger()?.focus();
  }, [trigger]);

  const place = useCallback(() => {
    const r = trigger()?.getBoundingClientRect();
    if (!r) return;
    const w = Math.min(300, window.innerWidth - 24);
    if (variant === "rail") {
      // R1464: beside the rail (the button now sits mid-row in the open rail's footer).
      const edge = trigger()?.closest(".rail")?.getBoundingClientRect().right ?? r.right;
      setPos({ left: Math.min(edge + 12, window.innerWidth - w - 12), bottom: Math.max(12, window.innerHeight - r.bottom), width: w });
    } else {
      // Over the dock, centred on the trigger and kept on screen; never covering the dock itself.
      const left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 12));
      const dock = trigger()?.closest(".dock")?.getBoundingClientRect();
      const top = dock && dock.height > 0 ? dock.top : r.top;
      setPos({ left, bottom: window.innerHeight - top + 12, width: w });
    }
  }, [trigger, variant]);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    panel.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(true);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !trigger()?.contains(t)) close(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, close, trigger]);

  useEffect(() => setOpen(false), [path]);

  if (!canSwitch) return null;

  const toggle = () => {
    if (!open) track("nav_switcher_opened", { style });
    setOpen((v) => !v);
  };

  async function pick(next: NavStyle) {
    if (busy) return;
    if (next === style) return close(true);
    refocus = true;
    try {
      await set(next, "switcher");
      timer.current = window.setTimeout(() => close(true), SETTLE_MS);
    } catch (e) {
      refocus = false;
      toast(e instanceof ApiError ? e.message : "Couldn't change it. Check your connection and try again.", "error");
    }
  }

  const onRadioKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const radios = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const at = radios.indexOf(document.activeElement as HTMLButtonElement);
    const to = radios[(at + step + radios.length) % radios.length];
    radios.forEach((r) => (r.tabIndex = r === to ? 0 : -1));
    to?.focus();
  };

  const aria = { "aria-haspopup": "dialog" as const, "aria-expanded": open, "aria-controls": open ? `${id}-panel` : undefined };
  const railBtn = (
    <button ref={btn} type="button" onClick={toggle} aria-label="Change dock style" {...aria} className="rail-row">
      <span className="rail-ic">
        <SlidersHorizontal size={20} strokeWidth={1.8} aria-hidden="true" />
      </span>
      <span className="rail-label">Dock style</span>
    </button>
  );

  return (
    <>
      {variant === "rail" ? (
        wrap ? wrap(railBtn) : railBtn
      ) : (
        <span ref={slot} className="contents">
          <DockItem label="Change dock style" onClick={toggle} attrs={aria}>
            <SlidersHorizontal strokeWidth={1.8} />
          </DockItem>
        </span>
      )}
      {shown &&
        createPortal(
          <div ref={panel} id={`${id}-panel`} role="dialog" aria-label="Dock style" style={pos} data-nav-switch="" className="glass-strong fixed z-[70] w-[300px] rounded-[20px] p-2 shadow-2xl outline-none">
            <p className="px-2 pt-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Dock style</p>
            <div role="radiogroup" aria-label="Dock style" onKeyDown={onRadioKey} className="mt-1.5 flex flex-col gap-1">
              {NAV_TILES.map((t) => {
                const on = style === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    tabIndex={on ? 0 : -1}
                    onClick={() => void pick(t.id)}
                    className={cn(
                      "flex h-[72px] w-full items-center gap-3 rounded-2xl px-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "bg-secondary ring-1 ring-lime/60" : "hover:bg-foreground/[0.06]",
                    )}
                  >
                    <NavPreview id={t.id} compact />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="text-[14px] font-semibold text-foreground">{t.name}</span>
                        <span className={cn("rounded-full px-1.5 py-px text-[10.5px] font-medium", t.id === "dock" ? "bg-lime text-lime-foreground" : "bg-foreground/[0.08] text-muted-foreground")}>{t.tag}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-[12.5px] text-muted-foreground">{t.body}</span>
                    </span>
                    {on && <Check className="h-4 w-4 shrink-0 text-foreground" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <div className="mt-1 flex justify-end px-1">
              <Link href="/settings?tab=personalization#navigation" className="inline-flex h-11 items-center rounded-xl px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                More in Settings
              </Link>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

const STYLE_ICON: Record<NavStyle, typeof PanelLeft> = { sidebar: PanelLeft, dock: PanelBottom };

/**
 * R1464: the same choice as a small two-way switch, for the account menu (the rail shows its icon only while open, so
 * the menu is where it is while the rail is icons only). Arrow keys move between the two, as in the theme switch.
 * Renders nothing when the admin set the style for everyone.
 */
export function DockStyleToggle() {
  const { style, canSwitch, busy, set } = useNavStyle();
  const toast = useToast();
  const group = useRef<HTMLDivElement>(null);
  if (!canSwitch) return null;
  const pick = async (next: NavStyle) => {
    if (busy || next === style) return;
    // The frame swaps (and this menu with it); the new frame's dock style button takes the focus.
    refocus = true;
    try {
      await set(next, "switcher");
    } catch (e) {
      refocus = false;
      toast(e instanceof ApiError ? e.message : "Couldn't change it. Check your connection and try again.", "error");
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = NAV_TILES.findIndex((t) => t.id === style);
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: NAV_TILES.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const n = NAV_TILES[(to + NAV_TILES.length) % NAV_TILES.length]!;
    group.current?.querySelector<HTMLElement>(`[data-v="${n.id}"]`)?.focus();
    void pick(n.id);
  };
  return (
    <div ref={group} role="radiogroup" aria-label="Dock style" onKeyDown={onKeyDown} className="inline-flex items-center gap-0.5 rounded-full bg-secondary/60 p-1">
      {NAV_TILES.map((t) => {
        const on = style === t.id;
        const Icon = STYLE_ICON[t.id];
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            data-v={t.id}
            tabIndex={on ? 0 : -1}
            aria-checked={on}
            aria-label={t.name}
            title={t.name}
            disabled={busy}
            onClick={() => void pick(t.id)}
            className={cn(
              "relative inline-flex h-9 min-w-11 items-center justify-center rounded-full text-sm transition-colors duration-200 before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
              on ? "bg-foreground font-medium text-background" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4" aria-hidden />
          </button>
        );
      })}
    </div>
  );
}

/** R1464: the account menu's "Dock style" row, under Theme. Nothing when the admin set the style for everyone. */
export function DockStyleRow() {
  const { canSwitch } = useNavStyle();
  if (!canSwitch) return null;
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1">
      <span className="text-[13px] text-muted-foreground">Dock style</span>
      <DockStyleToggle />
    </div>
  );
}
