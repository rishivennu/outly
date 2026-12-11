import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type TitleLevel = "h2" | "h3" | "h4";

/** R1456: a chart's title at the level its page needs (h2 when the chart is a page section, h3 inside a card). */
export function Title({ as = "h3", id, className, children }: { as?: TitleLevel; id?: string; className?: string; children: ReactNode }) {
  const H = as;
  return <H id={id} className={cn(as === "h2" ? "text-lg font-semibold leading-6" : "text-[15px] font-semibold leading-5 tracking-[-0.01em]", className)}>{children}</H>;
}
