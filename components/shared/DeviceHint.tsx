"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Laptop, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { readConsent } from "@/components/shared/CookieConsent";
import { raise, useClearSpot } from "@/lib/client/clear-spot";
import { cn } from "@/lib/utils";

/** Once per device. Bump the value to show it again to everyone. */
export const DEVICE_HINT_KEY = "outlly:device-hint";
const PHONE = "(max-width: 767px)";
// R1429: when something to press is where the tip would land, it tries again a little later and on the next page.
const TRIES = 4;
const RETRY_EVERY = 4000;

/**
 * Small "best on a laptop" note for phones (10-17). Non-blocking: it never takes focus, waits until the
 * cookie bar has been answered so the two never stack, and lifts above the studio's floating mobile nav.
 * R1429: it never sits over a button, field or bottom bar (see lib/client/clear-spot.ts).
 */
export function DeviceHint() {
  const path = usePathname();
  const [armed, setArmed] = useState(false);
  const [show, setShow] = useState(false);
  const [lift, setLift] = useState(false);
  const card = useRef<HTMLElement>(null);
  const tries = useRef(0);
  // Closed, or stepped aside for something under it: no more tries this visit. Only closing stores the key, so a
  // tip that stepped aside comes back on a later visit.
  const done = useRef(false);
  const spot = useClearSpot(card, show, () => {
    done.current = true;
    setShow(false);
  });
  const { probe } = spot;
  useEffect(() => setLift(!!document.querySelector('nav[aria-label="Primary"].fixed')), [path, show]);

  useEffect(() => {
    let seen = true;
    try { seen = !!localStorage.getItem(DEVICE_HINT_KEY); } catch {}
    if (seen || !window.matchMedia(PHONE).matches) return;
    const arm = () => setArmed(true);
    if (readConsent()) arm();
    else window.addEventListener("outly:consent", arm, { once: true });
    return () => window.removeEventListener("outly:consent", arm);
  }, []);

  useEffect(() => {
    if (!armed || show || done.current || tries.current >= TRIES || path.startsWith("/admin")) return;
    let live = true;
    let t: number | undefined;
    const attempt = () => {
      if (!window.matchMedia(PHONE).matches) return;
      tries.current += 1;
      probe((rise) => {
        if (!live) return;
        if (rise !== null) setShow(true);
        else if (tries.current < TRIES) t = window.setTimeout(attempt, RETRY_EVERY);
      });
    };
    t = window.setTimeout(attempt, 900);
    return () => { live = false; window.clearTimeout(t); };
  }, [armed, show, path, probe]);

  useEffect(() => {
    if (!show) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function close() {
    try { localStorage.setItem(DEVICE_HINT_KEY, new Date().toISOString()); } catch {}
    done.current = true;
    setShow(false);
  }

  if ((!show && !spot.probing) || path.startsWith("/admin")) return null;
  return (
    <section
      ref={card}
      role="dialog"
      aria-modal="false"
      aria-labelledby="dh-title"
      aria-describedby="dh-body"
      className={cn("consent-in glass-strong fixed inset-x-3 bottom-[max(12px,var(--sa-b))] z-[60] rounded-[22px] p-3.5 pr-2 shadow-2xl motion-safe:transition-[bottom] motion-safe:duration-300 md:hidden", lift && "bottom-[var(--sa-float)]", !show && "invisible animate-none")}
      style={{ animationDelay: "0s", ...raise(lift ? "var(--sa-float)" : "max(12px, var(--sa-b))", spot.rise) }}
    >
      <div className="flex items-start gap-3">
        <span className="lime-bg grid h-10 w-10 shrink-0 place-items-center rounded-2xl" aria-hidden="true"><Laptop className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 id="dh-title" className="text-[15px] font-semibold leading-tight tracking-tight">Best on a laptop</h2>
          <p id="dh-body" className="mt-1 text-[13px] leading-snug text-muted-foreground">
            Outlly works on your phone, but editing, previews and scheduling are easier on a bigger screen.
          </p>
          <Button size="sm" variant="primary" className="mt-3 h-11 px-5" onClick={close}>Got it</Button>
        </div>
        <button type="button" onClick={close} aria-label="Close" className="-mt-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
