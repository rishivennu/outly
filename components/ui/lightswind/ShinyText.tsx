/**
 * R1450 (from the Lightswind catalogue: Shiny Text, https://lightswind.com). A band of light that crosses the words,
 * for a label that means "working on it". Theirs animates the background with framer-motion; this is the same
 * gradient as plain CSS. `active` off, or reduced motion, shows the words at rest in the highlight colour.
 */
import s from "./lightswind.module.css";
import { cn } from "@/lib/utils";

export function ShinyText({ children, active = true, base, highlight, speed = 2.4, className }: { children: React.ReactNode; active?: boolean; base?: string; highlight?: string; speed?: number; className?: string }) {
  if (!active) return <span className={className}>{children}</span>;
  return (
    <span className={cn(s.shine, className)} style={{ ["--shine-dur" as string]: `${speed}s`, ...(base ? { ["--shine-base" as string]: base } : {}), ...(highlight ? { ["--shine-hi" as string]: highlight } : {}) }}>
      {children}
    </span>
  );
}
