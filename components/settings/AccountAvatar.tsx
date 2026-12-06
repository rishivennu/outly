"use client";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** R1401: the account's own picture, or its initial when there is none or the CDN link has expired. */
export function AccountAvatar({ src, name, className }: { src?: string | null; name: string; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  const box = cn("h-9 w-9 shrink-0 rounded-full", className);
  if (src && broken !== src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" width={36} height={36} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(src)} className={cn(box, "bg-secondary object-cover")} />;
  }
  return (
    <span className={cn(box, "lime-bg grid place-items-center text-sm font-bold")} aria-hidden="true">
      {name.replace(/^@/, "").slice(0, 1).toUpperCase()}
    </span>
  );
}
