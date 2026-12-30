"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { MessageCircle, TrendingUp, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { tourKey } from "@/components/onboarding/Tour";
import { useUser } from "@/components/shell/UserContext";
import { useAppMode } from "@/lib/client/app-mode";
import { api } from "@/lib/client/api";
import { deniedHelp, enablePush, memberSub, permission, pushSupport } from "@/lib/client/push";
import { DOCK_INTRO_VERSION } from "@/lib/client/dock-core";
import { NOTIFY_INTRO_VERSION, type NotifyIntroState } from "@/lib/nav-config";
import { OTHERS, busy, tabPage } from "./DockIntro";

const SESSION_KEY = `outlly:notify-intro:v${NOTIFY_INTRO_VERSION}`;
const DOCK_KEY = `outlly:dock-intro:v${DOCK_INTRO_VERSION}`;
// After the dock's card (8 s): two introductions never meet on one visit.
const FIRST_WAIT = 14_000;
const RETRY_EVERY = 3000;
const GIVE_UP_AFTER = 90_000;
const CALM_MS = 2500;
const PREFS = "/settings/notifications";

const session = (k: string) => {
  try {
    return sessionStorage.getItem(k);
  } catch {
    return "1";
  }
};

const EXAMPLES = [
  { icon: TrendingUp, title: "Your Reel passed 1K views", body: "In its first 42 minutes." },
  { icon: Trophy, title: "New personal record", body: "Your most viewed in 30 days." },
  { icon: MessageCircle, title: "3 new comments", body: "On your latest Reel." },
];

/** It opens by itself, so the sheet takes the focus, not its close button. */
const focusSheet = (e: Event) => {
  e.preventDefault();
  (e.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
};

/**
 * R1623: "Never miss a milestone.", once per NOTIFY_INTRO_VERSION per person (the answer is saved on the account, so no
 * other device asks again). A calm moment on a tab page only, like the dock's card. The browser's own permission
 * question comes only from a tap on the button, and never again if it was refused.
 */
export function NotifyIntro({ due, publicKey }: { due: boolean; publicKey: string | null }) {
  const path = usePathname() ?? "";
  const router = useRouter();
  const toast = useToast();
  const app = useAppMode();
  const owner = useUser().id;
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const answered = useRef(false);

  useEffect(() => {
    if (!due || app || session(SESSION_KEY)) return;
    try {
      if (!localStorage.getItem(tourKey(owner))) return;
    } catch {
      return;
    }
    const start = Date.now();
    let movedAt = start;
    let other = false;
    let timer: ReturnType<typeof setTimeout>;
    const onMove = () => void (movedAt = Date.now());
    const onTour = () => void (other = true);
    window.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("pointerdown", onMove, { passive: true });
    window.addEventListener("keydown", onMove);
    window.addEventListener("outly:tour", onTour);
    window.addEventListener("outly:guide", onTour);
    const attempt = async () => {
      if (other || session(DOCK_KEY)) return;
      const root = document.documentElement;
      const wait = document.hidden || !!root.dataset.onboarding || root.dataset.kb === "open" || !!document.querySelector(OTHERS) || !tabPage(location.pathname) || busy() || Date.now() - movedAt < CALM_MS;
      if (wait) {
        if (Date.now() - start + RETRY_EVERY <= GIVE_UP_AFTER) timer = setTimeout(attempt, RETRY_EVERY);
        return;
      }
      const sub = permission() === "granted" ? await memberSub().catch(() => null) : null;
      if (other || session(DOCK_KEY) || session(SESSION_KEY) || document.querySelector(OTHERS)) return;
      try {
        sessionStorage.setItem(SESSION_KEY, "1");
      } catch {
        /* the account still remembers the answer */
      }
      setOn(!!sub);
      setOpen(true);
    };
    timer = setTimeout(attempt, FIRST_WAIT);
    return () => {
      other = true;
      clearTimeout(timer);
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("pointerdown", onMove);
      window.removeEventListener("keydown", onMove);
      window.removeEventListener("outly:tour", onTour);
      window.removeEventListener("outly:guide", onTour);
    };
  }, [due, app, owner]);

  const answer = (state: NotifyIntroState) => {
    if (answered.current) return;
    answered.current = true;
    void api("/api/me/notify-intro", { method: "POST", json: { state } }).catch(() => {});
  };
  const close = (o: boolean) => {
    if (o) return;
    answer("dismissed");
    setOpen(false);
  };
  const go = (to: string) => {
    answer("customized");
    setOpen(false);
    router.push(to);
  };
  const enable = async () => {
    // A phone that needs Outlly on its Home Screen first, or a browser that said no before: the page explains what to do.
    if (!publicKey || pushSupport() !== "supported" || permission() === "denied") return go(`${PREFS}#nf-device`);
    setWaiting(true);
    try {
      await enablePush(publicKey);
      // Push may have been switched off for the whole account before: this button means "on".
      await api("/api/settings/notifications", { method: "PATCH", json: { ch: { push: true } } });
      answer("enabled");
      setOpen(false);
      toast("Smart notifications are on for this device.", "ok");
    } catch (e) {
      const code = (e as { code?: string }).code;
      // Closed without an answer: the card stays, nothing is lost.
      if (code === "denied") {
        answer("dismissed");
        setOpen(false);
        toast(deniedHelp(), "error");
      } else if (code !== "default") toast(e instanceof Error ? e.message : "Couldn't turn notifications on.", "error");
    } finally {
      setWaiting(false);
    }
  };
  // Create or the Editor opened behind it: it steps aside, answered as later.
  useEffect(() => {
    if (open && !tabPage(path)) close(false);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!due) return null;
  return (
    <Sheet open={open} onOpenChange={close} title="Never miss a milestone." description="Get notified when your content takes off, reaches new milestones or needs your attention, even when you're away from Outlly." side="center" className="outline-none focus-visible:outline-none" onOpenAutoFocus={focusSheet}>
      <div className="space-y-5 pt-2" data-notify-intro="">
        <div className="ni-stack" aria-hidden="true">
          <p className="text-[12.5px] text-muted-foreground">Examples</p>
          {EXAMPLES.map((x, i) => (
            <div key={x.title} className="ni-card" style={{ "--i": i } as React.CSSProperties}>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[11px] bg-lime text-lime-foreground"><x.icon className="h-[18px] w-[18px]" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold leading-snug">{x.title}</span>
                <span className="block truncate text-[13px] text-muted-foreground">{x.body}</span>
              </span>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          {on ? (
            <>
              <Button type="button" variant="lime" size="lg" onClick={() => go(PREFS)}>Customize preferences</Button>
              <Button type="button" variant="ghost" size="lg" onClick={() => close(false)}>Got it</Button>
            </>
          ) : (
            <>
              <Button type="button" variant="lime" size="lg" disabled={waiting} onClick={enable}>{waiting ? "Waiting for your answer" : "Enable smart notifications"}</Button>
              <Button type="button" variant="ghost" size="lg" onClick={() => go(PREFS)}>Customize preferences</Button>
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}
