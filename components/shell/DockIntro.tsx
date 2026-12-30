"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { tourKey } from "@/components/onboarding/Tour";
import { useUser } from "@/components/shell/UserContext";
import { useAppMode } from "@/lib/client/app-mode";
import { api } from "@/lib/client/api";
import { TAB_PAGES } from "@/lib/client/tab-bar";
import { DOCK_INTRO_VERSION, type DockIntroState } from "@/lib/client/dock-core";
import { useDockPrefs } from "@/lib/client/dock-prefs";
import { NOTIFY_INTRO_VERSION } from "@/lib/nav-config";
import { DockCustomizer, DockPreview } from "./DockPanel";

const SESSION_KEY = `outlly:dock-intro:v${DOCK_INTRO_VERSION}`;
// R1623: the notification card (NotifyIntro.tsx). Whichever came first has this visit to itself.
const NOTIFY_KEY = `outlly:notify-intro:v${NOTIFY_INTRO_VERSION}`;
const FIRST_WAIT = 8000;
const RETRY_EVERY = 3000;
const GIVE_UP_AFTER = 90_000;
// the page has been still this long: a calm moment, not mid-read
const CALM_MS = 2500;
// Real dialogs, the cookie choice and the other cards always come first.
export const OTHERS = '[role="dialog"],[role="alertdialog"],[aria-labelledby="cc-title"],[aria-label="Meet your new Outlly dock"],[aria-label="Meet Liquid Glass"],[aria-label="Install Outlly"],[aria-labelledby="fb-title"]';
const onTabPage = (path: string) => TAB_PAGES.some((p) => path === p || path.startsWith(p + "/"));
export const tabPage = (path: string) => onTabPage(path) && !/^\/(create|editor)(\/|$)/.test(path);
// Meters that simply sit on a page (storage and plan limits are aria-labelledby their row, the setup steps, founding
// seats, a deal's deliverables) are not work under way; Home always has two of them.
const METERS = '[aria-labelledby],[aria-label="Setup progress"],[aria-label="Founding seats taken"],[aria-label="Deliverables completed"]';
// A post sending (the status bar fills its slot), an upload or a render (their progress bars): focused work.
// A finished bar (Home keeps the last posts' "Published" steps) is not work any more.
const running = (b: Element) => {
  const now = b.getAttribute("aria-valuenow");
  return now === null || Number(now) < Number(b.getAttribute("aria-valuemax") ?? 100);
};
export const busy = () => !!document.querySelector("[data-status-slot] > *") || [...document.querySelectorAll(`[role="progressbar"]:not(${METERS})`)].some(running);

/**
 * R1620: "Your navigation. Your way.", once per DOCK_INTRO_VERSION per person (the answer is saved on the account, so
 * no other device or the Android app asks again). Phones only, on a tab page at a calm moment: never over a dialog,
 * the tour or another card, never while a post sends, a file uploads, the editor or a render is open, never on
 * Create or the Editor. Either answer marks it seen; "Customize my navigation" turns the sheet into the panel.
 */
export function DockIntro({ due }: { due: boolean }) {
  const path = usePathname() ?? "";
  const app = useAppMode();
  const owner = useUser().id;
  const prefs = useDockPrefs();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"intro" | "panel">("intro");
  const answered = useRef(false);

  useEffect(() => {
    if (!due || app) return;
    try {
      if (sessionStorage.getItem(SESSION_KEY) || !localStorage.getItem(tourKey(owner))) return;
    } catch {
      return;
    }
    const phone = matchMedia("(max-width: 1023.98px)");
    const start = Date.now();
    let movedAt = Date.now();
    let other = false;
    let timer: ReturnType<typeof setTimeout>;
    const onMove = () => void (movedAt = Date.now());
    const onTour = () => void (other = true);
    window.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("pointerdown", onMove, { passive: true });
    window.addEventListener("outly:tour", onTour);
    window.addEventListener("outly:guide", onTour);
    const attempt = () => {
      if (other) return;
      try {
        if (sessionStorage.getItem(NOTIFY_KEY) || sessionStorage.getItem(SESSION_KEY)) return;
      } catch {
        return;
      }
      const root = document.documentElement;
      const wait = !phone.matches || document.hidden || !!root.dataset.onboarding || root.dataset.kb === "open" || !!document.querySelector(OTHERS) || !tabPage(location.pathname) || busy() || Date.now() - movedAt < CALM_MS;
      if (wait) {
        if (Date.now() - start + RETRY_EVERY <= GIVE_UP_AFTER) timer = setTimeout(attempt, RETRY_EVERY);
        return;
      }
      try {
        sessionStorage.setItem(SESSION_KEY, "1");
      } catch {
        /* the account still remembers the answer */
      }
      setOpen(true);
    };
    timer = setTimeout(attempt, FIRST_WAIT);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("pointerdown", onMove);
      window.removeEventListener("outly:tour", onTour);
      window.removeEventListener("outly:guide", onTour);
    };
  }, [due, app, owner]);

  const answer = (state: DockIntroState) => {
    if (answered.current) return;
    answered.current = true;
    void api("/api/me/dock/intro", { method: "POST", json: { state } }).catch(() => {});
  };
  const close = (o: boolean) => {
    if (o) return;
    if (step === "intro") answer("dismissed");
    setOpen(false);
  };
  // a route that turns busy (Create, the Editor) while it is up: it steps aside, answered as later
  useEffect(() => {
    if (open && step === "intro" && !tabPage(path)) close(false);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!due) return null;
  return step === "intro" ? (
    <Sheet open={open} onOpenChange={close} title="Your navigation. Your way." description="Your navigation now adapts as you scroll, giving your content more space while keeping your favorite action within reach. Choose what stays visible and make Outlly work the way you do." side="center">
      <div className="space-y-5 pt-2" data-dock-intro="">
        <DockPreview prefs={prefs} loop />
        <div className="flex flex-col gap-2">
          <Button
            type="button"
            variant="lime"
            size="lg"
            onClick={() => {
              answer("customized");
              setStep("panel");
            }}
          >
            Customize my navigation
          </Button>
          <Button type="button" variant="ghost" size="lg" onClick={() => close(false)}>
            Maybe later
          </Button>
        </div>
      </div>
    </Sheet>
  ) : (
    <Sheet open={open} onOpenChange={close} title="Navigation" description="Choose what stays visible and how it moves." side="center">
      <DockCustomizer />
    </Sheet>
  );
}
