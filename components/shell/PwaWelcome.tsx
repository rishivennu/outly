"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Link2, PlayCircle, Rocket, X } from "lucide-react";
import { OutllyBrand } from "@/components/brand/OutllyBrand";
import { startTour } from "@/components/onboarding/Tour";
import { cn } from "@/lib/utils";
import { useUser } from "./UserContext";
import { WelcomeArt } from "./WelcomeArt";
import { welcomeFont } from "./welcome-font";
import { HEADLINE_NOWRAP, WELCOMED_EVENT, WELCOME_DEFAULT, WELCOME_KEY, WELCOME_SESSION_KEY, fillGreeting, fillName, headlineParts, shouldWelcome, welcomeLandsHome, type WelcomeConfig } from "@/lib/pwa-welcome";

/** What the person picked on the way out (1101). Every one of them counts as seen. */
type Exit = "start" | "connect" | "tour" | "skip";
/** The exit plays for this long (globals.css .pwa-welcome[data-phase="leaving"]); reduced motion gets a short fade. */
export const WELCOME_EXIT_MS = 300;
/**
 * R1385: the welcome steps aside on its own this long after it appears, the same way Get started would. Reaching
 * for it first (a tap or click, a key, or the pointer or focus on one of its buttons) keeps it open until they pick.
 */
export const WELCOME_AUTO_MS = 1_500;

type Phase = "ssr" | "show" | "leaving" | "gone";
/** R1385: what counts as reaching for the welcome before it hides on its own. */
const HOLD = ["pointerdown", "keydown", "focusin", "pointerover"] as const;
const useIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const stagger = (i: number) => ({ ["--i" as string]: i }) as React.CSSProperties;

/** The hour (0-23) in a time zone; an unknown zone falls back to this machine's clock. */
function hourIn(tz: string | undefined) {
  try {
    if (tz) return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(new Date())) % 24;
  } catch {
    /* bad zone name */
  }
  return new Date().getHours();
}

/**
 * The welcome on every entry into the studio (1100, per entry since 1142; rules in lib/pwa-welcome.ts).
 * Server-rendered on every studio load and hidden by CSS unless <head> set html[data-welcome], so an entry paints
 * the welcome at once. The greeting follows the time of day: the server sets it on the account's time zone and the
 * browser corrects it to the device clock before the first hydrated paint. It is a dialog only while it shows
 * (other popups look for [role="dialog"] and must not see a hidden one). Any exit (Escape too) remembers it for
 * this entry (sessionStorage), plays a short exit and hands over to the page.
 * The entrance is a time-based stagger (.pwa-welcome in globals.css); reduced motion gets a plain fade.
 *
 * Review fixes (1100): it decides in a layout effect, which runs before every popup's passive effect whatever the
 * tree order; hydrating cancels the head script's watchdog (if this script never runs, the head script lifts the
 * screen after 10 s so nobody is stuck on it); the page behind is inert while it shows; on the way out focus lands
 * on #main, never on <body>. Rendered only when Admin has it on (app/(studio)/layout.tsx).
 */
export function PwaWelcome({ config }: { config: WelcomeConfig }) {
  const user = useUser();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("ssr");
  const [hour, setHour] = useState(() => hourIn(user.timezone));
  const box = useRef<HTMLDivElement>(null);
  const exit = useRef<number | undefined>(undefined);
  // R1385: the auto exit calls the latest leave (it is defined further down, after the early return).
  const leaveRef = useRef<(how: Exit) => void>(() => {});

  // Unmounted mid-exit: the timer that lifts the screen won't run, so lift it here.
  useEffect(
    () => () => {
      if (exit.current === undefined) return;
      window.clearTimeout(exit.current);
      document.documentElement.removeAttribute("data-welcome");
    },
    [],
  );

  useIso(() => {
    const d = document.documentElement;
    const w = window as Window & { __owT?: number };
    window.clearTimeout(w.__owT); // hydrated: the head script's no-JS way out is no longer needed
    const done = () => {
      d.removeAttribute("data-welcome");
      window.dispatchEvent(new Event(WELCOMED_EVENT));
      setPhase("gone");
    };
    if (!config.enabled) return done();
    let seen = false;
    try {
      seen = !!sessionStorage.getItem(WELCOME_SESSION_KEY);
    } catch {
      seen = true; // storage blocked: we could never remember it, so it would greet on every page
    }
    setHour(new Date().getHours()); // the device clock is where they are right now
    // Head script missed it (signed in, then a soft navigation into the studio): same test, here.
    if (!d.hasAttribute("data-welcome")) {
      const ok = shouldWelcome({ path: location.pathname, seen, referrer: document.referrer, origin: location.origin });
      if (!ok) return setPhase("gone");
      d.setAttribute("data-welcome", "");
    } else if (seen) return done();
    setPhase("show");
  }, [config.enabled]);

  useEffect(() => {
    // The dialog itself takes focus, so screen readers read the welcome and no ring flashes on a tap launch;
    // Tab goes to Get started.
    if (phase === "show") box.current?.focus({ preventScroll: true });
  }, [phase]);

  // R1385: hide on its own after WELCOME_AUTO_MS, unless they reach for it first.
  useEffect(() => {
    const me = box.current;
    if (phase !== "show" || !me) return;
    const t = window.setTimeout(() => leaveRef.current("start"), WELCOME_AUTO_MS);
    const hold = (e: Event) => {
      // The dialog takes focus itself when it shows: that focus is not the person reaching for it.
      if ((e.type === "focusin" || e.type === "pointerover") && !(e.target instanceof Element && e.target !== me && e.target.closest("button, a"))) return;
      window.clearTimeout(t);
      for (const k of HOLD) me.removeEventListener(k, hold);
    };
    for (const k of HOLD) me.addEventListener(k, hold);
    return () => {
      window.clearTimeout(t);
      for (const k of HOLD) me.removeEventListener(k, hold);
    };
  }, [phase]);

  const live = phase === "show" || phase === "leaving";
  useEffect(() => {
    // aria-modal alone leaks (iOS VoiceOver swipes into the dashboard): everything else on the page is inert.
    const me = box.current;
    if (!live || !me) return;
    const others = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !el.contains(me) && !el.hasAttribute("inert"));
    for (const el of others) el.setAttribute("inert", "");
    // The welcome is inside the studio's root wrapper, so mark that wrapper's other children too.
    const sibs = me.parentElement && me.parentElement !== document.body ? [...me.parentElement.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== me && !el.hasAttribute("inert")) : [];
    for (const el of sibs) el.setAttribute("inert", "");
    return () => {
      for (const el of [...others, ...sibs]) el.removeAttribute("inert");
    };
  }, [live]);

  if (phase === "gone") return null;

  const leave = (how: Exit) => {
    if (phase !== "show") return;
    try {
      sessionStorage.setItem(WELCOME_SESSION_KEY, "1");
      localStorage.setItem(WELCOME_KEY, new Date().toISOString());
    } catch {
      /* storage blocked */
    }
    setPhase("leaving");
    // Navigate under the exit, so the new page is already there when the screen has faded.
    if (how === "connect") router.push("/accounts");
    if (how === "skip" && location.pathname !== "/home") router.push("/home");
    // R1311: after the greeting the app lands on Home. A bare /create entry (no post, idea or format asked for) is
    // not a deep link, so Let's go takes it to the dashboard; /create?post=… and other pages stay where they opened.
    if (how === "start" && welcomeLandsHome(location.pathname, location.search)) router.push("/home");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    exit.current = window.setTimeout(() => {
      document.documentElement.removeAttribute("data-welcome");
      window.dispatchEvent(new Event(WELCOMED_EVENT));
      setPhase("gone");
      requestAnimationFrame(() => {
        // The tour takes focus itself; otherwise hand focus to the page, not <body> (inert is lifted first).
        if (how === "tour") startTour();
        else document.getElementById("main")?.focus({ preventScroll: true });
      });
    }, reduce ? 160 : WELCOME_EXIT_MS);
  };

  leaveRef.current = leave;

  const name = user.workspace?.me.name ?? user.name;
  // A title that was only "{name}" would leave the dialog's label blank for someone without a name.
  const head = headlineParts(fillName(fillGreeting(config.title, hour), name).trim() || fillGreeting(WELCOME_DEFAULT.title, hour).replace(/,?\s*\{name\}/g, ""));
  const line = (t: string) => cn("pw-line", t.length <= HEADLINE_NOWRAP && "pw-nowrap");
  // R1180: the headline is set in two halves around the art, "[Good morning, Maya." left and "Let's get to it.]"
  // right. A one-sentence title splits before its last word instead. The brackets are decoration (aria-hidden).
  const split = head.lines.length > 0;
  const one = split ? head.lines : head.tail ? [head.tail] : [];
  const two = split ? head.tail : "";
  const last = two ? `${two} ${head.hl}` : head.hl;
  const open = <span aria-hidden="true" className="pw-br">[</span>;
  return (
    <div
      ref={box}
      tabIndex={-1}
      data-pwa-welcome=""
      data-phase={phase}
      role={live ? "dialog" : undefined}
      aria-modal={live ? true : undefined}
      aria-labelledby="pw-title"
      aria-describedby="pw-body"
      onKeyDown={(e) => {
        if (e.key === "Escape") leave("start");
        if (e.key === "Enter" && e.target === box.current) leave("start");
        if (e.key === "Tab") {
          // Focus cycles through the screen's own controls, never onto the page behind or the browser chrome.
          const items = [...(box.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
          if (!items.length) return;
          const at = items.indexOf(document.activeElement as HTMLElement);
          const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : at < 0 || at === items.length - 1 ? 0 : at + 1;
          e.preventDefault();
          items[next].focus();
        }
      }}
      className={cn("pwa-welcome", welcomeFont.variable)}
    >
      <div className="pw-wrap">
        <header className="pw-top pw-a">
          <OutllyBrand variant="full" className="pw-brand" />
          <button type="button" onClick={() => leave("start")} className="pw-x" aria-label="Close welcome">
            <X aria-hidden="true" />
          </button>
        </header>
        {/* Not a heading: the dialog is already labelled by it, and studio pages own their only h1. */}
        <p id="pw-title" className="pw-title pw-b">
          {one.length > 0 && (
            <span className="pw-say pw-say-1">
              {one.map((t, i) => (
                <span key={i} className={line(t)} suppressHydrationWarning>
                  {i === 0 && open}
                  {t}{" "}
                </span>
              ))}
            </span>
          )}
          <span className="pw-say pw-say-2">
            <span className={line(last)} suppressHydrationWarning>
              {!one.length && open}
              {two && `${two} `}
              <span className="pw-hl" suppressHydrationWarning>
                {head.hl}
              </span>
              <span aria-hidden="true" className="pw-br">]</span>
            </span>
          </span>
        </p>
        <p id="pw-body" className="sr-only">
          {config.body}
        </p>
        <div className="pw-art pw-c">
          <WelcomeArt />
        </div>
        <div className="pw-actions">
          <button type="button" onClick={() => leave("start")} className="pw-cta pw-primary pw-d" style={stagger(0)}>
            <Rocket aria-hidden="true" />
            {config.button}
          </button>
          <button type="button" onClick={() => leave("connect")} className="pw-cta pw-ghost pw-d" style={stagger(1)}>
            <Link2 aria-hidden="true" />
            {config.connect}
          </button>
          <button type="button" onClick={() => leave("tour")} className="pw-cta pw-ghost pw-d" style={stagger(2)}>
            <PlayCircle aria-hidden="true" />
            {config.tour}
          </button>
          <button type="button" onClick={() => leave("skip")} className="pw-link pw-d" style={stagger(3)}>
            {config.skip}
          </button>
        </div>
      </div>
    </div>
  );
}
