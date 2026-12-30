"use client";
import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

const HOLD_MS = 450;

/**
 * R1624, shared since R1625: how a profile is picked. A tap or click means "only this one"; Ctrl, Cmd or Shift with a
 * click, or a long press on a touch screen, means "this one too". Spread the result on the button.
 */
export function usePickPress(onOnly: () => void, onAdd: () => void) {
  const hold = useRef<{ t: number; x: number; y: number } | null>(null);
  const held = useRef(false);
  const drop = () => {
    if (hold.current) window.clearTimeout(hold.current.t);
    hold.current = null;
  };
  useEffect(() => drop, []);
  return {
    onPointerDown: (e: PointerEvent) => {
      held.current = false;
      if (e.pointerType === "mouse") return;
      drop();
      hold.current = {
        x: e.clientX,
        y: e.clientY,
        t: window.setTimeout(() => {
          hold.current = null;
          held.current = true;
          navigator.vibrate?.(8);
          onAdd();
        }, HOLD_MS),
      };
    },
    onPointerMove: (e: PointerEvent) => {
      if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 8) drop();
    },
    onPointerUp: drop,
    onPointerCancel: drop,
    onContextMenu: (e: MouseEvent) => {
      if (held.current || hold.current) e.preventDefault();
    },
    onClick: (e: MouseEvent) => {
      // The tap that ends a long press already did its work.
      if (held.current) {
        held.current = false;
        return;
      }
      if (e.metaKey || e.ctrlKey || e.shiftKey) onAdd();
      else onOnly();
    },
  };
}
