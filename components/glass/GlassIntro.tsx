"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { Sparkles, X } from "lucide-react";
import { track } from "@/lib/analytics/track";
import { ApiError } from "@/lib/client/api";
import { GLASS_INTRO_VERSION } from "@/lib/ui-style";
import { PANEL } from "@/lib/motion/fluid";
import { usePanelPresence } from "@/lib/motion/useFluid";
import { cn } from "@/lib/utils";
import { useToast } from "@/components/shared/Toast";
import { useNavStyle } from "@/components/shell/NavStyleProvider";
import { preloadGlass } from "./lazy";
import { useUiStyle } from "./UiStyleProvider";

const SESSION_KEY = `outlly:glass-intro:v${GLASS_INTRO_VERSION}`;
// After the dock card's moment (2.5 s) and after the page has settled.
const FIRST_WAIT = 6000;
const RETRY_EVERY = 4000;
const GIVE_UP_AFTER = 60_000;
// Real dialogs, the cookie choice and the other corner cards always come first.
const OTHERS = '[role="dialog"],[role="alertdialog"],[aria-labelledby="cc-title"],[aria-label="Meet your new Outlly dock"],[aria-label="Install Outlly"],[aria-labelledby="fb-title"]';
// Writing a post, cutting clips or editing a video (R1562) is focused work: the card never shows there.
const BUSY_PATHS = /^\/(create|clipper|editor|agent)(\/|$)/;

const otherUp = () => !!document.documentElement.dataset.onboarding || !!document.querySelector(OTHERS);

function seen(): boolean {
  try {
    return !!sessionStorage.getItem(SESSION_KEY);
  } catch {
    return false;
  }
}
function markSeen() {
  try {
    sessionStorage.setItem(SESSION_KEY, "1");
  } catch {
    // Private mode: the account still remembers the answer, the card may only reappear on the next load.
  }
}

/**
 * R1501: one "Try Liquid Glass" card for people on the classic look, the way the dock was offered (NavIntro). The
 * server decides who may see it (uiFor); this only times it: once per visit, never on the same visit as the dock card,
 * never over a dialog, the tour or another corner card, and never while writing. A region, not a dialog, so it never
 * takes focus or blocks the page. Phones and computers alike: the glass is for both.
 */
export function GlassIntro() {
  const ui = useUiStyle();
  const nav = useNavStyle();
  const toast = useToast();
  const path = usePathname() ?? "";
  const eligible = !!ui && ui.offer && ui.intro && ui.style === "classic";
  // The dock card has this visit if it can show at all (desktop, on the sidebar, not answered yet).
  const dockFirst = useRef(nav.intro && nav.canSwitch && nav.style === "sidebar");
  const [open, setOpen] = useState(false);
  const [covered, setCovered] = useState(false);
  const decided = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const showing = open && !covered && eligible && !BUSY_PATHS.test(path);
  const shown = usePanelPresence(showing, card, PANEL.rise, "100% 100%");

  useEffect(() => {
    if (!eligible || decided.current || seen()) return;
    if (dockFirst.current && window.matchMedia("(min-width: 1024px)").matches) return void (decided.current = true);
    const start = Date.now();
    let live = true;
    let other = false;
    let timer: ReturnType<typeof setTimeout>;
    // The guided tour or a page's first-visit tips own this visit; ask on a later one.
    const onTour = () => (other = true);
    window.addEventListener("outly:tour", onTour);
    window.addEventListener("outly:guide", onTour);
    const attempt = () => {
      if (!live || decided.current) return;
      if (other || seen()) return void (decided.current = true);
      if (document.hidden || otherUp() || BUSY_PATHS.test(location.pathname)) {
        // No session key: the next visit asks again.
        if (Date.now() - start + RETRY_EVERY <= GIVE_UP_AFTER) timer = setTimeout(attempt, RETRY_EVERY);
        else decided.current = true;
        return;
      }
      decided.current = true;
      markSeen();
      setOpen(true);
      track("glass_intro_shown", {});
    };
    timer = setTimeout(attempt, FIRST_WAIT);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("outly:tour", onTour);
      window.removeEventListener("outly:guide", onTour);
    };
  }, [eligible]);

  // While open: a dialog, the tour or another corner card coming up hides it for a moment, and it comes back after.
  useEffect(() => {
    if (!open) return;
    const check = () => setCovered(otherUp());
    check();
    const t = setInterval(check, 1000);
    return () => clearInterval(t);
  }, [open]);

  if (!ui) return null;
  const { set, introDone, busy } = ui;

  const later = () => {
    track("glass_intro_later", {});
    setOpen(false);
    void introDone("dismissed");
  };

  const tryGlass = async () => {
    track("glass_intro_try", {});
    try {
      await set("glass", "intro");
      setOpen(false);
      void introDone("tried");
      toast("Liquid Glass is on. Turn it off any time in Settings > Personalization.", "ok");
    } catch (e) {
      // Turned off by the admin since this page loaded: the card has nothing left to offer.
      if (e instanceof ApiError && e.code === "locked") {
        setOpen(false);
        void introDone("dismissed");
      }
      toast(e instanceof Error ? e.message : "Could not turn on Liquid Glass.", "error");
    }
  };

  if (!shown) return null;
  return createPortal(
    <div
      ref={card}
      role="region"
      aria-label="Meet Liquid Glass"
      data-pip-avoid
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          later();
        }
      }}
      className={cn(
        "glass-strong fixed inset-x-3 bottom-[var(--sa-float)] z-[60] rounded-[24px] p-4 shadow-2xl sm:left-auto sm:right-6 sm:w-[340px] lg:bottom-[max(24px,var(--sa-b))] lg:p-5 lg:[body:has([data-nav=dock])_&]:bottom-[calc(max(16px,var(--sa-b))+76px)]",
      )}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="relative grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-[linear-gradient(135deg,hsl(var(--lime)/0.35),hsl(200_90%_60%/0.35))] text-foreground ring-1 ring-inset ring-white/30">
          <span className="absolute inset-x-1 top-0.5 h-3 rounded-full bg-white/35 blur-[2px]" />
          <Sparkles size={18} className="relative" />
        </span>
        <p className="min-w-0 flex-1 pt-1.5 text-[15px] font-semibold text-foreground">Meet Liquid Glass</p>
        <button
          type="button"
          aria-label="Close"
          onClick={later}
          disabled={busy}
          className="-mr-2 -mt-2 grid h-9 w-9 shrink-0 place-items-center touch:h-11 touch:w-11 rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <p className="mt-2 text-[13.5px] leading-relaxed text-muted-foreground">A new look for your studio: buttons, tabs and switches made of clear glass that bends the light under it.</p>
      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          onClick={tryGlass}
          onPointerEnter={preloadGlass}
          onFocus={preloadGlass}
          disabled={busy}
          className="h-11 rounded-full bg-lime px-5 text-[14px] font-semibold text-lime-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          Try Liquid Glass
        </button>
        <button
          type="button"
          onClick={later}
          disabled={busy}
          className="h-11 rounded-full px-4 text-[14px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          Maybe Later
        </button>
      </div>
    </div>,
    document.body,
  );
}
