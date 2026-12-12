"use client";
import { useEffect, useRef, useState } from "react";
import { Eye } from "lucide-react";
import { minutesLeft } from "@/lib/view-as-words";

/**
 * R1459: across the top of the studio while an admin views it as the creator. Always visible, says whose account
 * and that it is read only, and ends it. Stop viewing is a plain form post to the admin console, so it works even
 * where the studio's own scripts would refuse a write. It marks the page (html[data-view-as]): lib/client/api.ts then
 * refuses changes before sending them, and the phone top bar sticks under it (--va-h). One line on a phone.
 */
export function ViewAsBanner({ name, email, admin, exp }: { name: string; email: string; admin: string; exp: number }) {
  const [left, setLeft] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const html = document.documentElement;
    html.setAttribute("data-view-as", "");
    const el = bar.current;
    const size = () => el && html.style.setProperty("--va-h", `${Math.round(el.getBoundingClientRect().height)}px`);
    size();
    const ro = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(size) : null;
    if (el) ro?.observe(el);
    return () => {
      ro?.disconnect();
      html.removeAttribute("data-view-as");
      html.style.removeProperty("--va-h");
    };
  }, []);
  useEffect(() => {
    let sent = false;
    const tick = () => {
      const m = minutesLeft(exp);
      setLeft(m);
      if (m <= 0 && !sent) {
        sent = true;
        form.current?.requestSubmit();
      }
    };
    tick();
    const t = window.setInterval(tick, 15_000);
    return () => window.clearInterval(t);
  }, [exp]);
  return (
    <div
      ref={bar}
      role="region"
      aria-label="Viewing as a creator"
      data-view-as=""
      className="sticky top-0 z-[60] flex items-center gap-3 bg-[hsl(38_92%_50%)] py-1.5 pt-[max(0.375rem,var(--sa-t))] pl-[max(1rem,var(--sa-l))] pr-[max(0.5rem,var(--sa-r))] text-[13px] text-[hsl(30_40%_10%)] sm:py-2"
    >
      <Eye className="h-4 w-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 truncate">
        <span className="font-semibold">Viewing as {name}</span>
        <span className="hidden opacity-80 sm:inline"> ({email})</span>
        <span>. Read only</span>
        <span className="hidden sm:inline">; nothing can be changed</span>
        <span className="opacity-80">
          <span className="hidden sm:inline">. Started by {admin}</span>
          {left !== null ? `, ${left} min left` : ""}.
        </span>
      </p>
      <form ref={form} method="post" action="/api/admin/view-as/end" className="shrink-0">
        <button type="submit" className="inline-flex min-h-9 touch:min-h-11 items-center rounded-full bg-[hsl(30_40%_10%)] px-4 text-[13px] font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(30_40%_10%)]">
          Stop viewing
        </button>
      </form>
    </div>
  );
}
