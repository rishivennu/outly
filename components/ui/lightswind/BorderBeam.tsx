/**
 * R1450 (from the Lightswind catalogue: Border Beam, https://lightswind.com). A streak of light travelling round the
 * edge of its parent, which must be `relative` and rounded. Theirs moves the streak with framer-motion; this one is
 * a CSS `offset-path` animation, so it costs no JavaScript and stops by itself under reduced motion. Render it only
 * while the card is the one at work: a beam that never stops is decoration, one that follows the work is a signal.
 */
import s from "./lightswind.module.css";
import { cn } from "@/lib/utils";

export function BorderBeam({ size = 90, duration = 7, from = "#b5ff00", to = "#173a24", className }: { size?: number; duration?: number; from?: string; to?: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(s.beam, className)}
      style={{ ["--beam-size" as string]: `${size}px`, ["--beam-dur" as string]: `${duration}s`, ["--beam-from" as string]: from, ["--beam-to" as string]: to }}
    >
      <span />
    </span>
  );
}
