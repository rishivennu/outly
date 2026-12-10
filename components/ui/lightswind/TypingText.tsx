"use client";
/**
 * R1450 (from the Lightswind catalogue: Typing Text, https://lightswind.com). Words that arrive a character at a
 * time over `duration` seconds. Theirs gives every character its own motion element; here the whole text is in the
 * page from the first HTML (it holds the box open, so nothing below moves, and a screen reader reads it once) and
 * a second copy on top is cut to the characters typed so far. `play` starts it; changing `text` starts again.
 * Reduced motion shows everything at once.
 */
import { useEffect, useState } from "react";
import { reduced } from "@/lib/motion/prefs";
import s from "./lightswind.module.css";
import { cn } from "@/lib/utils";

export function TypingText({ text, play = true, duration = 1.6, onDone, className }: { text: string; play?: boolean; duration?: number; onDone?: () => void; className?: string }) {
  // -1: at rest, the whole text shows (first HTML, reduced motion, or before `play`).
  const [n, setN] = useState(-1);

  useEffect(() => {
    if (!play || reduced()) {
      setN(-1);
      return;
    }
    const total = text.length;
    const started = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(total, Math.floor(((now - started) / (duration * 1000)) * total));
      setN(k);
      if (k < total) raf = requestAnimationFrame(step);
      else {
        setN(-1);
        onDone?.();
      }
    };
    setN(0);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // onDone is read when the typing ends; a new function each render must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, play, duration]);

  if (n < 0) return <span className={cn("relative block", className)}>{text}</span>;
  return (
    <span className={cn("relative block", className)}>
      <span className="invisible">{text}</span>
      <span aria-hidden="true" className="absolute inset-0">
        {text.slice(0, n)}
        <span className={s.caret} />
      </span>
    </span>
  );
}
