"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Smile } from "lucide-react";
import { cn } from "@/lib/utils";

/** R1505: the ones creators answer with most. A short set, not a full picker: the phone keyboard has the rest. */
export const REPLY_EMOJI = ["🙌", "❤️", "🔥", "😂", "🙏", "👏", "😊", "😍", "🤝", "💯", "✨", "👀", "😅", "🤔", "👍", "🎉", "💪", "🥹"] as const;

/**
 * A small emoji panel next to the reply box. It never steals the draft: the pick goes in at the caret and focus goes
 * back to the box. Escape or a click outside closes it.
 */
export function EmojiButton({ onPick, disabled, className }: { onPick: (emoji: string) => void; disabled?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    window.addEventListener("keydown", key, true);
    requestAnimationFrame(() => wrap.current?.querySelector<HTMLButtonElement>("[data-emoji]")?.focus());
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div ref={wrap} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label="Add an emoji"
        title="Add an emoji"
        className={cn("grid h-11 w-11 place-items-center rounded-[13px] text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50", className)}
      >
        <Smile className="h-[18px] w-[18px]" aria-hidden="true" />
      </button>
      {open && (
        <div id={id} role="group" aria-label="Emoji" className="absolute bottom-[calc(100%+8px)] right-0 z-20 grid w-[292px] max-w-[calc(100vw-24px)] grid-cols-6 gap-0.5 rounded-2xl bg-card p-2 shadow-xl hairline">
          {REPLY_EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              data-emoji=""
              onClick={() => {
                onPick(e);
                setOpen(false);
              }}
              aria-label={`Add ${e}`}
              className="grid h-11 w-11 place-items-center rounded-xl text-[20px] leading-none [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
