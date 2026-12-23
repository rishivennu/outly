"use client";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * R1401: the account's own picture, or its initial when there is none or the CDN link has expired.
 * R1573: the picture is in the server's HTML, so a dead link can fail before React is listening and onError never
 * runs. The mount check catches that case. The picture loads eagerly, so "complete with no width" can only mean it
 * failed (a lazy one not fetched yet could read the same).
 */
export function AccountAvatar({ src, name, className }: { src?: string | null; name: string; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const el = img.current;
    if (src && el?.complete && el.naturalWidth === 0) setBroken(src);
  }, [src]);
  const box = cn("h-9 w-9 shrink-0 rounded-full", className);
  if (src && broken !== src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img ref={img} src={src} alt="" width={36} height={36} decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(src)} className={cn(box, "bg-secondary object-cover")} />;
  }
  return (
    <span className={cn(box, "lime-bg grid place-items-center text-sm font-bold")} aria-hidden="true">
      {name.replace(/^@/, "").slice(0, 1).toUpperCase()}
    </span>
  );
}
