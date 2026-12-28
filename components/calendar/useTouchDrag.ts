"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { LONG_PRESS_MS, edgeSpeed, pressIntent } from "@/lib/schedule/board-core";
import type { TouchBind } from "./CardBits";

/** Where a card was let go: a day, an hour of it (Day view), or before a card of that day (`null` = after the last). */
export type DropAt = { day: string; hour: number | null; before: string | null | undefined };

export const dropKeyOf = (t: DropAt) => (t.hour !== null ? `${t.day}@${t.hour}` : t.before !== undefined ? `${t.day}<${t.before ?? "end"}` : t.day);

/** The drop target under a point, from the data-drop-* attributes every drop zone carries. */
export function dropAtPoint(x: number, y: number): DropAt | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-day]");
  if (!el || el.dataset.dropPast === "1") return null;
  const d = el.dataset;
  return { day: d.dropDay!, hour: d.dropHour ? Number(d.dropHour) : null, before: d.dropBefore === undefined ? undefined : d.dropBefore || null };
}

type Press = { id: string; x: number; y: number; t: number; pointer: number; timer: number | null };

/**
 * R1603: drag on a touch screen. A long press (350 ms, lib/schedule/board-core) picks the card up; moving first is a
 * swipe and scrolls as always. While a card is held the page doesn't scroll under the finger, it scrolls by itself
 * near the top or bottom edge, and letting go drops it on what is under the finger. The mouse keeps the HTML drag.
 */
export function useTouchDrag({ onStart, onOver, onDrop, onEnd }: { onStart: (id: string) => void; onOver: (key: string | null) => void; onDrop: (id: string, at: DropAt) => void; onEnd: () => void }) {
  const press = useRef<Press | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const heldRef = useRef<string | null>(null);
  const scroll = useRef<number | null>(null);
  const dropped = useRef(0);
  const cbs = useRef({ onStart, onOver, onDrop, onEnd });
  cbs.current = { onStart, onOver, onDrop, onEnd };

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
  // iOS only lets a touchmove listener cancel scrolling when it was there before the touch began, so each card gets
  // one from the start (cardRef). It does nothing until the hold: before that a swipe always scrolls.
  const blockers = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const cardRef = useCallback((id: string) => {
    let f = blockers.current.get(id);
    if (f) return f;
    let cur: HTMLElement | null = null;
    const block = (e: TouchEvent) => {
      if (heldRef.current && e.cancelable) e.preventDefault();
    };
    f = (el) => {
      cur?.removeEventListener("touchmove", block);
      cur = el;
      if (el) el.addEventListener("touchmove", block, { passive: false });
      else blockers.current.delete(id);
    };
    blockers.current.set(id, f);
    return f;
  }, []);
  // Fallback for browsers that honour a listener added mid-gesture.
  useEffect(() => {
    if (!held) return;
    const block = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    document.addEventListener("touchmove", block, { passive: false });
    return () => document.removeEventListener("touchmove", block);
  }, [held]);
  useEffect(() => stopScroll, []);

  const finish = useCallback((drop: { x: number; y: number } | null) => {
    const p = press.current;
    if (p?.timer) clearTimeout(p.timer);
    press.current = null;
    stopScroll();
    const id = heldRef.current;
    if (!id) return;
    heldRef.current = null;
    setHeld(null);
    dropped.current = Date.now();
    cbs.current.onOver(null);
    const at = drop ? dropAtPoint(drop.x, drop.y) : null;
    cbs.current.onEnd();
    if (at) cbs.current.onDrop(id, at);
  }, []);

  const bind = useCallback(
    (id: string): TouchBind => ({
      ref: cardRef(id),
      onPointerDown: (e) => {
        if (e.pointerType === "mouse" || e.button !== 0) return;
        const p: Press = { id, x: e.clientX, y: e.clientY, t: Date.now(), pointer: e.pointerId, timer: null };
        const el = e.currentTarget;
        p.timer = window.setTimeout(() => {
          if (press.current !== p) return;
          heldRef.current = id;
          setHeld(id);
          try {
            el.setPointerCapture(p.pointer);
          } catch {
            /* the pointer is already gone */
          }
          navigator.vibrate?.(10);
          cbs.current.onStart(id);
        }, LONG_PRESS_MS);
        press.current = p;
      },
      onPointerMove: (e) => {
        const p = press.current;
        if (!p || e.pointerId !== p.pointer) return;
        if (!heldRef.current) {
          if (pressIntent(Date.now() - p.t, e.clientX - p.x, e.clientY - p.y) === "scroll") {
            if (p.timer) clearTimeout(p.timer);
            press.current = null;
          }
          return;
        }
        const at = dropAtPoint(e.clientX, e.clientY);
        cbs.current.onOver(at ? dropKeyOf(at) : null);
        autoScroll(e.clientY);
      },
      onPointerUp: (e) => finish(heldRef.current ? { x: e.clientX, y: e.clientY } : null),
      onPointerCancel: () => finish(null),
      // The tap that ends a long press is not a click on the card.
      onClickCapture: (e) => {
        if (Date.now() - dropped.current < 500) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      onContextMenu: (e) => {
        if (press.current || heldRef.current) e.preventDefault();
      },
    }),
    [finish, cardRef],
  );
  return { bind, held };
}
