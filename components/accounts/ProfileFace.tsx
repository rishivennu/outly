"use client";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import type { Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";

/**
 * R1624: a profile's face, the same everywhere: its own picture (its initial when there is none or the link died) with
 * the platform's small logo on the bottom right corner. Decoration only: the button or row around it names it.
 */
export function ProfileFace({ avatar, name, platform, size = 36, className }: { avatar?: string | null; name: string; platform: Platform; size?: 20 | 24 | 28 | 32 | 36 | 40; className?: string }) {
  const box = { 20: "h-5 w-5 text-[10px]", 24: "h-6 w-6 text-[11px]", 28: "h-7 w-7 text-xs", 32: "h-8 w-8 text-[13px]", 36: "h-9 w-9 text-sm", 40: "h-10 w-10 text-sm" }[size];
  return (
    <span className={cn("relative inline-block shrink-0", className)} aria-hidden="true">
      <AccountAvatar src={avatar} name={name} quiet className={box} />
      <PlatformOrb platform={platform} size={size >= 36 ? 16 : size >= 28 ? 14 : 11} ring className="absolute -bottom-0.5 -right-1" />
    </span>
  );
}
