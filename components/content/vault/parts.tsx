"use client";
import { useState } from "react";
import { FileText, Film, ImageIcon, Images, Type } from "lucide-react";
import { cn } from "@/lib/utils";
import type { VaultItem } from "@/lib/vault/core";
import { placeholderWord } from "@/lib/vault/view";

/** The icon for each kind of item (the placeholder and the detail window's header). */
export const MEDIA_ICON = { video: Film, image: ImageIcon, carousel: Images, text: Type, document: FileText } as const;

/**
 * R1495: the item's real cover, or a plain placeholder that says why there is none. Never a skeleton (that reads as
 * "still loading") and never another post's picture.
 */
export function VaultThumb({ item, className, contain }: { item: Pick<VaultItem, "thumb" | "mediaType" | "source" | "caption">; className?: string; contain?: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  const Icon = MEDIA_ICON[item.mediaType];
  const src = item.thumb && broken !== item.thumb ? item.thumb : null;
  return (
    <div className={cn("relative overflow-hidden bg-secondary/60", className)}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(src)} className={cn("absolute inset-0 h-full w-full", contain ? "object-contain" : "object-cover")} />
      ) : item.mediaType === "text" && item.caption ? (
        <p className="absolute inset-x-0 bottom-0 top-10 overflow-hidden px-4 pb-4 text-[13px] leading-snug text-foreground/80 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:7]">{item.caption}</p>
      ) : (
        <div data-vault-placeholder className="absolute inset-0 grid place-items-center text-muted-foreground">
          <span className="grid justify-items-center gap-1.5 text-center">
            <Icon className="h-7 w-7" aria-hidden="true" />
            <span className="text-[12px] font-medium">{placeholderWord(item)}</span>
          </span>
        </div>
      )}
    </div>
  );
}

const TONE: Record<"good" | "warn" | "bad" | "info" | "muted", { dot: string; text: string }> = {
  good: { dot: "bg-success", text: "text-success-ink" },
  warn: { dot: "bg-warning", text: "text-warning-ink" },
  bad: { dot: "bg-destructive", text: "text-destructive" },
  info: { dot: "bg-accent", text: "text-foreground" },
  muted: { dot: "bg-muted-foreground", text: "text-muted-foreground" },
};

/** Status as a dot and a word (never colour alone), styled like the studio's StatusBadge. */
export function VaultBadge({ label, tone, className }: { label: string; tone: keyof typeof TONE; className?: string }) {
  const t = TONE[tone];
  return (
    <span className={cn("glass-strong inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", t.text, className)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", t.dot)} aria-hidden="true" />
      {label}
    </span>
  );
}
