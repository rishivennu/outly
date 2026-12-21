"use client";
import { Thumb } from "@/components/shared/Thumb";
import { useThumbRecovery, type RecoverableMedia } from "@/components/shared/useThumbRecovery";
import { cn } from "@/lib/utils";

/**
 * R1558: a Content or Media Library picture that recovers a missing thumbnail (one frame read in the browser) and says
 * why there is none instead of a grey box. One component per card, so the hook never sits in a map callback.
 */
export function RecoveringThumb({ media, src, video, contain, className }: { media: RecoverableMedia | null; src?: string | null; video?: string | null; contain?: boolean; className?: string }) {
  const t = useThumbRecovery<HTMLDivElement>(media);
  return (
    <div ref={t.ref} className={cn("absolute inset-0", className)}>
      <Thumb src={src ?? t.url} reason={src ? undefined : t.reason} video={video} alt="" className={cn("absolute inset-0", contain && "[&_img]:object-contain [&_video]:object-contain")} />
    </div>
  );
}
