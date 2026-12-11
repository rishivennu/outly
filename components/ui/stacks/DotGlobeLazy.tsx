"use client";
import { createContext, useContext } from "react";
import dynamic from "next/dynamic";
import { cn } from "@/lib/utils";
import type { DotGlobeProps } from "./DotGlobe";

export type { DotGlobeProps, GlobeArc, GlobeMarker } from "./DotGlobe";

// The placeholder takes the globe's own size and margins, so nothing below it moves when the canvas arrives.
const Shape = createContext<{ size: number; className?: string; header: boolean }>({ size: 400, header: false });

function Placeholder() {
  const s = useContext(Shape);
  return (
    <div className={cn("w-full", s.className)} aria-hidden="true">
      {s.header && <div className="mb-3 h-7" />}
      <div className="mx-auto aspect-square w-full rounded-full bg-[#04120a]" style={{ maxWidth: s.size }} />
    </div>
  );
}

const Globe = dynamic<DotGlobeProps>(() => import("./DotGlobe").then((m) => m.DotGlobe), { ssr: false, loading: () => <Placeholder /> });

/** R1456: the dotted globe, loaded on the client only (canvas plus the land map), with a quiet round placeholder. */
export function DotGlobeLazy(props: DotGlobeProps) {
  return (
    <Shape.Provider value={{ size: props.size ?? 400, className: props.className, header: !!props.title || props.value !== undefined }}>
      <Globe {...props} />
    </Shape.Provider>
  );
}
