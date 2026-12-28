"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, ArrowDown, ArrowUp, CalendarClock, Check, GripVertical, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateTimePicker } from "@/components/shared/DateTimePicker";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { fmt } from "@/components/shell/UserContext";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { T } from "@/lib/motion/tokens";
import { moveToDay, type PlanViewJson } from "@/lib/schedule/preview-core";
import {
  boardOf,
  canUndo,
  dropIndex,
  edgeSpeed,
  historyOf,
  keyStep,
  moveIndex,
  moveSay,
  moveSlot,
  orderChanged,
  pressIntent,
  push,
  reorder,
  resetOrder,
  sameBoard,
  undo,
  type BoardState,
  type History,
} from "@/lib/schedule/board-core";
import { CalendarLegend, CalendarPreview } from "./CalendarPreview";
import { cn } from "@/lib/utils";

export type BoardCard = {
  id: string;
  title: string;
  thumb?: string | null;
  places: readonly Platform[];
  placesLabel: string;
  at: string | null;
  pinned: boolean;
  caption: "ready" | "writing" | "missing";
  /** With separate timing: each place's own time (a place not listed goes at `at`). */
  times?: Partial<Record<Platform, string>>;
};
export type BoardMode = "reorder" | "slot";
export type Timing = "same" | "separate";

type Props = {
  cards: readonly BoardCard[];
  tz: string;
  /** "video", "photo", "post". */
  noun: string;
  /** Items the current schedule flags (the calendar's conflicts). */
  conflicts: readonly string[];
  /** POST /api/schedule/preview with these times, for the live preview. */
  preview: (at: Record<string, string>) => Promise<PlanViewJson>;
  onApply: (next: BoardState) => void;
  timing?: Timing;
  /** Shown when the batch goes to more than one place. */
  onTiming?: (t: Timing) => void;
  onPlaceTime?: (id: string, platform: Platform, iso: string) => void;
  peakHours?: number[];
  disabled?: boolean;
};

const SEG = "relative h-9 touch:h-11 rounded-full px-3 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const MOUSE_SLOP_PX = 4;

type Drag = { id: string; from: number; to: number; x: number; y: number; day: string | null };
type Press = { id: string; index: number; x: number; y: number; t: number; touch: boolean; pointer: number; timer: number | null };

/**
 * R1601: the batch as cards to arrange before it is booked. Reorder deals the batch's times out again in the new
 * order; Move slot gives one card another day (drop it on the calendar, or tap the card and then a day) or another
 * time (its own picker). Every change is a draft with a live calendar preview until Apply; Undo and Reset order work
 * on the draft. Mouse drag, touch long press (a swipe still scrolls), Move up / Move down, and the keyboard
 * (Space to pick up, arrows, Enter to drop, Escape to put back).
 */
export function BatchBoard({ cards, tz, noun, conflicts, preview, onApply, timing = "same", onTiming, onPlaceTime, peakHours, disabled }: Props) {
  const reduce = useReducedMotion();
  const base = useMemo(() => boardOf(cards), [cards]);
  const [hist, setHist] = useState<History>(() => historyOf(base));
  const [mode, setMode] = useState<BoardMode>("reorder");
  const [picked, setPicked] = useState<string | null>(null);
  const [kbd, setKbd] = useState<{ picked: number | null; origin: number | null }>({ picked: null, origin: null });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [say, setSay] = useState("");
  const [view, setView] = useState<PlanViewJson | null>(null);
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const press = useRef<Press | null>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const scroll = useRef<number | null>(null);
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  // The screen's own changes (new files, a new rhythm, Apply) come in as cards, and the board starts over from them
  // (unless they are what it already shows).
  // The parents build `cards` inline, so `base` is a new object on every render: start over only when its content
  // changed, never because the parent re-rendered (that would wipe an unapplied draft and its Undo).
  const lastBase = useRef(base);
  useEffect(() => {
    if (sameBoard(lastBase.current, base)) return;
    lastBase.current = base;
    setHist((h) => (sameBoard(h.present, base) ? h : historyOf(base)));
  }, [base]);

  const present = hist.present;
  const dirty = !sameBoard(present, base);
  const when = useCallback((iso: string | null | undefined) => (iso ? fmt(iso, tz, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : null), [tz]);
  const titleOf = useCallback((id: string) => byId.get(id)?.title ?? id, [byId]);

  // The live preview of the draft: the calendar with these times, checked by the current rules.
  const timesKey = present.order.map((id) => `${id}@${present.at[id] ?? ""}`).join("|");
  useEffect(() => {
    if (!dirty) return setView(null);
    let alive = true;
    setChecking(true);
    const t = setTimeout(() => {
      const at = Object.fromEntries(present.order.flatMap((id) => (present.at[id] ? [[id, present.at[id]!]] : [])));
      preview(at)
        .then((v) => alive && setView(v))
        .catch(() => alive && setView(null))
        .finally(() => alive && setChecking(false));
    }, 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, timesKey]);

  const flagged = new Set(dirty ? (view?.conflicts.items ?? []) : conflicts);
  const commit = (next: BoardState, id: string) => {
    setHist((h) => push(h, next));
    const i = next.order.indexOf(id);
    setSay(moveSay(titleOf(id), i, next.order.length, when(next.at[id])));
  };
  const moveBy = (id: string, step: number) => {
    const from = present.order.indexOf(id);
    commit(reorder(present, moveIndex(present.order, from, from + step)), id);
  };
  const toDay = (id: string, day: string) => {
    const at = present.at[id];
    if (at) commit(moveSlot(present, id, moveToDay(at, day, tz)), id);
  };

  /* ---------- pointer drag ---------- */

  const middles = () =>
    present.order.map((id) => {
      const r = cardEls.current.get(id)?.getBoundingClientRect();
      return r ? r.top + r.height / 2 : 0;
    });
  const stopScroll = () => {
    if (scroll.current !== null) cancelAnimationFrame(scroll.current);
    scroll.current = null;
  };
  const autoScroll = (y: number) => {
    stopScroll();
    const step = () => {
      const v = edgeSpeed(y, 0, window.innerHeight);
      if (!v) return stopScroll();
      window.scrollBy(0, v);
      scroll.current = requestAnimationFrame(step);
    };
    scroll.current = requestAnimationFrame(step);
  };
  const dayAt = (x: number, y: number) => (document.elementFromPoint(x, y)?.closest("[data-day]") as HTMLElement | null)?.dataset.day ?? null;

  const startDrag = (p: Press) => {
    setDrag({ id: p.id, from: p.index, to: p.index, x: p.x, y: p.y, day: null });
    setSay(`${titleOf(p.id)} picked up.`);
  };
  // While a touch drag is on, the page must not scroll under the finger (the listener has to be non-passive).
  useEffect(() => {
    if (!drag) return;
    const block = (e: TouchEvent) => e.preventDefault();
    document.addEventListener("touchmove", block, { passive: false });
    return () => document.removeEventListener("touchmove", block);
  }, [drag]);
  useEffect(() => stopScroll, []);

  const onPointerDown = (e: ReactPointerEvent, id: string, index: number) => {
    if (disabled || e.button !== 0) return;
    const touch = e.pointerType !== "mouse";
    const p: Press = { id, index, x: e.clientX, y: e.clientY, t: Date.now(), touch, pointer: e.pointerId, timer: null };
    if (touch) p.timer = window.setTimeout(() => press.current === p && (startDrag(p), navigator.vibrate?.(10)), 350);
    press.current = p;
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointer) return;
    if (!drag) {
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (p.touch) {
        if (pressIntent(Date.now() - p.t, dx, dy) === "scroll") {
          if (p.timer) clearTimeout(p.timer);
          press.current = null;
        }
        return;
      }
      if (Math.hypot(dx, dy) < MOUSE_SLOP_PX) return;
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      startDrag(p);
      return;
    }
    const to = Math.min(present.order.length - 1, Math.max(0, dropIndex(e.clientY, middles().filter((_, i) => i !== drag.from))));
    setDrag({ ...drag, to, x: e.clientX, y: e.clientY, day: mode === "slot" ? dayAt(e.clientX, e.clientY) : null });
    autoScroll(e.clientY);
  };
  const endPress = (drop: boolean) => {
    const p = press.current;
    if (p?.timer) clearTimeout(p.timer);
    press.current = null;
    stopScroll();
    if (!drag) return;
    setDrag(null);
    if (!drop) return setSay(`${titleOf(drag.id)} put back.`);
    if (mode === "slot") {
      if (drag.day) toDay(drag.id, drag.day);
      else setSay(`Drop ${titleOf(drag.id)} on a day of the calendar to move it there.`);
      return;
    }
    if (drag.to !== drag.from) commit(reorder(present, moveIndex(present.order, drag.from, drag.to)), drag.id);
    else setSay(`${titleOf(drag.id)} dropped where it was.`);
  };

  /* ---------- keyboard ---------- */

  const onKey = (e: ReactKeyboardEvent, index: number) => {
    if (disabled || mode !== "reorder") return;
    const handled = [" ", "Spacebar", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", "Escape"];
    if (kbd.picked === null && e.key !== " " && e.key !== "Spacebar") return;
    if (!handled.includes(e.key)) return;
    e.preventDefault();
    const st = keyStep(e.key, { picked: kbd.picked, index: kbd.picked ?? index, origin: kbd.origin, count: present.order.length });
    const id = present.order[kbd.picked ?? index]!;
    if (kbd.picked === null && st.picked !== null) {
      setKbd({ picked: st.picked, origin: st.picked });
      setSay(`${titleOf(id)} picked up, position ${st.picked + 1} of ${present.order.length}. Arrows move it, Enter drops it, Escape puts it back.`);
      return;
    }
    if (st.done === "cancel") {
      if (kbd.picked !== null && kbd.origin !== null && kbd.picked !== kbd.origin) setHist((h) => push(h, reorder(h.present, moveIndex(h.present.order, kbd.picked!, kbd.origin!))));
      setKbd({ picked: null, origin: null });
      setSay(`${titleOf(id)} put back.`);
      return;
    }
    if (st.done === "drop") {
      setKbd({ picked: null, origin: null });
      return setSay(`${titleOf(id)} dropped at position ${st.index + 1}.`);
    }
    if (st.picked !== null && st.picked !== kbd.picked) {
      commit(reorder(present, moveIndex(present.order, kbd.picked!, st.picked)), id);
      setKbd({ picked: st.picked, origin: kbd.origin });
      requestAnimationFrame(() => cardEls.current.get(id)?.querySelector<HTMLElement>("[data-handle]")?.focus());
    }
  };

  /* ---------- render ---------- */

  const shown = drag && mode === "reorder" ? moveIndex(present.order, drag.from, drag.to) : present.order;
  const apply = () => {
    onApply(present);
    setSay("Schedule applied.");
  };

  return (
    <section aria-labelledby="board-h" className="mt-6 rounded-[24px] p-3 hairline sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="board-h" className="text-sm font-semibold">
          Schedule
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {onTiming && (
            <div role="radiogroup" aria-label="Times for each place" className="gseg flex gap-1 rounded-full bg-secondary/60 p-1">
              {(["same", "separate"] as const).map((t) => (
                <button key={t} type="button" role="radio" aria-checked={timing === t} disabled={disabled} onClick={() => onTiming(t)} className={cn(SEG, timing === t ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {timing === t && <motion.span layoutId="board-timing" className="gseg-pane absolute inset-0 rounded-full bg-background shadow-sm" transition={T.glide} />}
                  <span className="relative">{t === "same" ? "Same time" : "Own time per place"}</span>
                </button>
              ))}
            </div>
          )}
          <div role="radiogroup" aria-label="What dragging does" className="gseg flex gap-1 rounded-full bg-secondary/60 p-1">
            {(["reorder", "slot"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} disabled={disabled} onClick={() => (setMode(m), setPicked(null), setKbd({ picked: null, origin: null }))} className={cn(SEG, mode === m ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                {mode === m && <motion.span layoutId="board-mode" className="gseg-pane absolute inset-0 rounded-full bg-background shadow-sm" transition={T.glide} />}
                <span className="relative">{m === "reorder" ? "Reorder" : "Move slot"}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <ol className="mt-3 space-y-2" aria-label={`${noun[0]!.toUpperCase()}${noun.slice(1)}s in publishing order`} aria-describedby="board-say">
        {shown.map((id, index) => {
          const c = byId.get(id);
          if (!c) return null;
          const at = present.at[id] ?? null;
          const lifted = drag?.id === id;
          const on = picked === id || kbd.picked === index;
          const clash = flagged.has(id);
          return (
            <motion.li
              key={id}
              layout={!reduce}
              transition={T.glide}
              ref={(el: HTMLLIElement | null) => {
                if (el) cardEls.current.set(id, el);
                else cardEls.current.delete(id);
              }}
              className={cn("rounded-2xl bg-card/60 p-2 hairline", lifted && "relative z-10 shadow-lg ring-2 ring-foreground/30", on && "ring-2 ring-inset ring-[hsl(var(--lime)/0.7)]")}
            >
              <div className="flex items-center gap-2">
                <div
                  data-handle
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  aria-roledescription="sortable card"
                  aria-pressed={on}
                  aria-label={`${c.title}, position ${index + 1} of ${shown.length}${at ? `, ${when(at)}` : ""}${clash ? ", conflict" : ""}. ${mode === "reorder" ? "Space to pick up and move with arrows." : "Press to pick, then choose a day on the calendar."}`}
                  onPointerDown={(e) => onPointerDown(e, id, index)}
                  onPointerMove={onPointerMove}
                  onPointerUp={() => endPress(true)}
                  onPointerCancel={() => endPress(false)}
                  onClick={() => mode === "slot" && !drag && setPicked((p) => (p === id ? null : id))}
                  onKeyDown={(e) => (mode === "slot" && (e.key === "Enter" || e.key === " ") ? (e.preventDefault(), setPicked((p) => (p === id ? null : id))) : onKey(e, index))}
                  className="flex min-h-11 min-w-0 flex-1 cursor-grab touch-pan-y select-none items-center gap-2 rounded-xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:cursor-grabbing"
                >
                  <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="relative h-14 w-10 shrink-0 overflow-hidden rounded-lg bg-secondary hairline">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {c.thumb && <img src={c.thumb} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />}
                    <span className="tabular absolute left-0.5 top-0.5 rounded-full bg-black/60 px-1 text-[10px] font-semibold text-white">{index + 1}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      {clash && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[hsl(0_72%_38%)] dark:text-destructive" aria-hidden />}
                      <span className="block truncate text-sm font-medium">{c.title}</span>
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="flex shrink-0 -space-x-1" aria-hidden>
                        {c.places.map((p) => (
                          <PlatformOrb key={p} platform={p} size={14} ring />
                        ))}
                      </span>
                      <span className="truncate">{c.placesLabel}</span>
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
                      <span className="tabular-nums font-semibold">{when(at) ?? "No time yet"}</span>
                      <span className={cn("text-muted-foreground", c.caption === "missing" && "text-warning-ink")}>{c.caption === "ready" ? "Caption ready" : c.caption === "writing" ? "Writing caption" : "No caption"}</span>
                    </span>
                  </span>
                </div>
                {mode === "reorder" ? (
                  <span className="flex shrink-0 flex-col sm:flex-row">
                    <Button variant="ghost" size="icon" aria-label={`Move ${c.title} up`} disabled={disabled || index === 0} onClick={() => moveBy(id, -1)}>
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label={`Move ${c.title} down`} disabled={disabled || index === shown.length - 1} onClick={() => moveBy(id, 1)}>
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                  </span>
                ) : (
                  <Button variant="ghost" size="icon" aria-label={`Pick a date and time for ${c.title}`} aria-expanded={editing === id} disabled={disabled || !at} onClick={() => setEditing((x) => (x === id ? null : id))}>
                    <CalendarClock className="h-4 w-4" />
                  </Button>
                )}
              </div>
              {timing === "separate" && c.places.length > 1 && at && (
                <ul className="mt-2 space-y-1 border-t border-border pt-2" aria-label={`Times for ${c.title} on each place`}>
                  {c.places.map((p) => {
                    const own = c.times?.[p] ?? at;
                    return (
                      <li key={p} className="flex min-w-0 items-center gap-2 text-xs">
                        <PlatformOrb platform={p} size={16} />
                        <span className="min-w-0 flex-1 truncate">{PLATFORM_META[p].name}</span>
                        <PlaceTime iso={own} tz={tz} label={`Time for ${c.title} on ${PLATFORM_META[p].name}`} when={when(own)} peakHours={peakHours} disabled={disabled} onChange={(iso) => onPlaceTime?.(id, p, iso)} />
                      </li>
                    );
                  })}
                </ul>
              )}
              {editing === id && at && mode === "slot" && (
                <div className="mt-3 border-t border-border pt-3">
                  <DateTimePicker value={new Date(at)} tz={tz} peakHours={peakHours} onChange={(d) => commit(moveSlot(present, id, d.toISOString()), id)} />
                </div>
              )}
            </motion.li>
          );
        })}
      </ol>

      <p id="board-say" className="sr-only" aria-live="assertive">
        {say}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="min-h-11" disabled={disabled || !canUndo(hist)} onClick={() => (setHist(undo), setSay("Undone."))}>
          <Undo2 className="h-4 w-4" aria-hidden /> Undo
        </Button>
        <Button variant="ghost" size="sm" className="min-h-11" disabled={disabled || !orderChanged(hist)} onClick={() => (setHist(resetOrder), setSay("Order reset."))}>
          <RotateCcw className="h-4 w-4" aria-hidden /> Reset order
        </Button>
        {dirty && (
          <span className="ml-auto flex gap-2">
            <Button variant="ghost" size="sm" className="min-h-11" disabled={disabled} onClick={() => (setHist(historyOf(base)), setSay("Changes discarded."))}>
              Discard
            </Button>
            <Button variant="lime" size="sm" className="min-h-11" disabled={disabled || checking} onClick={apply}>
              {checking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />} Apply
            </Button>
          </span>
        )}
      </div>

      {(dirty || mode === "slot") && (
        <div className="mt-4 space-y-3" aria-live="polite">
          {view ? (
            <>
              <p className="flex items-center gap-2 text-sm">
                {checking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : view.conflicts.days.length ? <AlertTriangle className="h-4 w-4 text-[hsl(0_72%_38%)] dark:text-destructive" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                {checking ? "Checking..." : view.line}
              </p>
              <CalendarPreview
                grid={view.grid}
                entries={view.entries}
                tz={tz}
                titleOf={titleOf}
                atOf={(id) => present.at[id] ?? null}
                onPickDay={mode === "slot" && picked ? (day) => (toDay(picked, day), setPicked(null)) : undefined}
                focusDay={drag?.day ?? null}
                label={mode === "slot" ? "Calendar: drop a card or tap a day to move the picked one" : "Calendar with this order"}
              />
              <CalendarLegend />
            </>
          ) : mode === "slot" && !dirty ? (
            <p className="text-sm text-muted-foreground">{picked ? `Now pick a day for ${titleOf(picked)}.` : "Pick a card, then a day, or drag a card onto a day."}</p>
          ) : checking ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking...
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

function PlaceTime({ iso, tz, label, when, peakHours, disabled, onChange }: { iso: string; tz: string; label: string; when: string | null; peakHours?: number[]; disabled?: boolean; onChange: (iso: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="shrink-0">
      <Button variant="subtle" size="sm" className="min-h-11" aria-label={`${label}: ${when ?? "none"}`} aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        <span className="tabular-nums">{when}</span>
      </Button>
      {open && (
        <span className="fixed inset-x-3 bottom-[calc(var(--sa-b)+88px)] z-30 block max-h-[70vh] overflow-y-auto rounded-[24px] bg-background p-3 shadow-xl hairline sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-4 sm:w-[22rem]">
          <DateTimePicker value={new Date(iso)} tz={tz} peakHours={peakHours} onChange={(d) => onChange(d.toISOString())} />
          <Button variant="ghost" size="sm" className="mt-2 min-h-11 w-full" onClick={() => setOpen(false)}>
            Done
          </Button>
        </span>
      )}
    </span>
  );
}
