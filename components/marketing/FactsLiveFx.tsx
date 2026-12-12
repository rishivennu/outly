"use client";
import { useEffect, useRef, useState } from "react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { mapPoint } from "@/lib/marketing/facts-map";
import type { FeedRow } from "@/lib/marketing/facts-live";
import s from "./facts-live.module.css";

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Runs `on(true)` while the element is on screen and `on(false)` once it leaves. */
function useInView(ref: React.RefObject<HTMLElement | null>, threshold = 0.25) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setSeen(e.isIntersecting), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, threshold]);
  return seen;
}

/**
 * R1472: the panel. Marks itself `data-on` the first time it scrolls into view, which rolls every number wheel to its
 * value (facts-live.module.css). Without JS, and under reduced motion, the numbers are simply there.
 */
export function FactsStage({ children, className }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.3);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (seen || (typeof window !== "undefined" && reduced())) setOn(true);
  }, [seen]);
  return (
    <div ref={ref} className={className} data-facts="" data-on={on ? "" : undefined}>
      {children}
    </div>
  );
}

const STEP_MS = 2800;

/**
 * The feed column: what each platform gets from one upload, moving up one row at a time like a live feed, but every
 * row is a product rule, never an event. Pauses on hover, off screen and in a hidden tab; reduced motion lists every
 * row and stays still. Screen readers get the plain list (the moving copy is aria-hidden).
 */
export function FactsFeed({ rows, title }: { rows: FeedRow[]; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, 0.2);
  const [step, setStep] = useState(0);
  const [jump, setJump] = useState(false);
  const [hold, setHold] = useState(false);
  // More rows than the window shows: the track holds two copies and moves. The server renders it the same way, and
  // CSS shows every row once (copies hidden, window open) under reduced motion or without JS, so nothing shifts here.
  const moving = rows.length > 3;

  useEffect(() => {
    if (!moving || !seen || hold || reduced()) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") setStep((n) => n + 1);
    }, STEP_MS);
    return () => clearInterval(t);
  }, [moving, seen, hold]);
  // One full lap later the second copy sits exactly where the first began: jump back without a transition.
  useEffect(() => {
    if (step < rows.length) return;
    const t = setTimeout(() => {
      setJump(true);
      setStep(0);
    }, 760);
    return () => clearTimeout(t);
  }, [step, rows.length]);
  useEffect(() => {
    if (!jump) return;
    let f2 = 0;
    const f1 = requestAnimationFrame(() => (f2 = requestAnimationFrame(() => setJump(false))));
    return () => {
      cancelAnimationFrame(f1);
      cancelAnimationFrame(f2);
    };
  }, [jump]);

  const track = moving ? [...rows, ...rows] : rows;
  return (
    <div className={s.feed}>
      <p className={s.feedHead}>{title}</p>
      <ul className="sr-only">
        {rows.map((r) => (
          <li key={r.platform}>
            {r.name}: {r.format}. {r.fact}.{r.note ? ` ${r.note}.` : ""}
          </li>
        ))}
      </ul>
      <div
        ref={ref}
        className={s.feedWindow}
        data-moves={moving ? "" : undefined}
        aria-hidden="true"
        onPointerEnter={() => setHold(true)}
        onPointerLeave={() => setHold(false)}
      >
        <ul className={s.feedTrack} data-jump={jump ? "" : undefined} style={{ ["--step" as string]: step }}>
          {track.map((r, i) => (
            <li key={`${r.platform}-${i}`} className={s.feedRow} data-copy={i >= rows.length ? "" : undefined} data-top={i === step ? "" : undefined}>
              <PlatformGlyph platform={r.platform} surface="dark" className={s.feedGlyph} />
              <div className="min-w-0">
                <p className={s.feedName}>
                  {r.name} <span className={s.feedFormat}>{r.format}</span>
                </p>
                <p className={s.feedFact}>
                  {r.fact}
                  {r.note && <span className={s.feedNote}>{r.note}</span>}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** IANA zone -> [lat, lng, place]. The common zones only; any other zone gets the clock without a pin. */
const ZONES: Record<string, [number, number, string]> = {
  "Asia/Kolkata": [22.57, 88.36, "Kolkata"], "Asia/Calcutta": [22.57, 88.36, "Kolkata"], "Asia/Dubai": [25.2, 55.27, "Dubai"],
  "Asia/Karachi": [24.86, 67.0, "Karachi"], "Asia/Dhaka": [23.81, 90.41, "Dhaka"], "Asia/Kathmandu": [27.72, 85.32, "Kathmandu"],
  "Asia/Colombo": [6.93, 79.86, "Colombo"], "Asia/Singapore": [1.35, 103.82, "Singapore"], "Asia/Kuala_Lumpur": [3.14, 101.69, "Kuala Lumpur"],
  "Asia/Jakarta": [-6.2, 106.85, "Jakarta"], "Asia/Bangkok": [13.76, 100.5, "Bangkok"], "Asia/Ho_Chi_Minh": [10.82, 106.63, "Ho Chi Minh City"],
  "Asia/Manila": [14.6, 120.98, "Manila"], "Asia/Hong_Kong": [22.32, 114.17, "Hong Kong"], "Asia/Shanghai": [31.23, 121.47, "Shanghai"],
  "Asia/Taipei": [25.03, 121.57, "Taipei"], "Asia/Seoul": [37.57, 126.98, "Seoul"], "Asia/Tokyo": [35.68, 139.69, "Tokyo"],
  "Asia/Riyadh": [24.71, 46.68, "Riyadh"], "Asia/Qatar": [25.29, 51.53, "Doha"], "Asia/Tehran": [35.69, 51.39, "Tehran"],
  "Asia/Jerusalem": [31.77, 35.21, "Jerusalem"], "Europe/Istanbul": [41.01, 28.98, "Istanbul"], "Europe/Moscow": [55.76, 37.62, "Moscow"],
  "Europe/London": [51.51, -0.13, "London"], "Europe/Dublin": [53.35, -6.26, "Dublin"], "Europe/Lisbon": [38.72, -9.14, "Lisbon"],
  "Europe/Madrid": [40.42, -3.7, "Madrid"], "Europe/Paris": [48.86, 2.35, "Paris"], "Europe/Brussels": [50.85, 4.35, "Brussels"],
  "Europe/Amsterdam": [52.37, 4.9, "Amsterdam"], "Europe/Berlin": [52.52, 13.4, "Berlin"], "Europe/Zurich": [47.38, 8.54, "Zurich"],
  "Europe/Rome": [41.9, 12.5, "Rome"], "Europe/Vienna": [48.21, 16.37, "Vienna"], "Europe/Stockholm": [59.33, 18.07, "Stockholm"],
  "Europe/Oslo": [59.91, 10.75, "Oslo"], "Europe/Copenhagen": [55.68, 12.57, "Copenhagen"], "Europe/Helsinki": [60.17, 24.94, "Helsinki"],
  "Europe/Warsaw": [52.23, 21.01, "Warsaw"], "Europe/Prague": [50.08, 14.44, "Prague"], "Europe/Athens": [37.98, 23.73, "Athens"],
  "Europe/Bucharest": [44.43, 26.1, "Bucharest"], "Europe/Kyiv": [50.45, 30.52, "Kyiv"], "Europe/Kiev": [50.45, 30.52, "Kyiv"],
  "Africa/Lagos": [6.52, 3.38, "Lagos"], "Africa/Cairo": [30.04, 31.24, "Cairo"], "Africa/Nairobi": [-1.29, 36.82, "Nairobi"],
  "Africa/Johannesburg": [-26.2, 28.05, "Johannesburg"], "Africa/Casablanca": [33.57, -7.59, "Casablanca"], "Africa/Accra": [5.6, -0.19, "Accra"],
  "America/New_York": [40.71, -74.0, "New York"], "America/Toronto": [43.65, -79.38, "Toronto"], "America/Chicago": [41.88, -87.63, "Chicago"],
  "America/Denver": [39.74, -104.99, "Denver"], "America/Phoenix": [33.45, -112.07, "Phoenix"], "America/Los_Angeles": [34.05, -118.24, "Los Angeles"],
  "America/Vancouver": [49.28, -123.12, "Vancouver"], "America/Anchorage": [61.22, -149.9, "Anchorage"], "America/Mexico_City": [19.43, -99.13, "Mexico City"],
  "America/Bogota": [4.71, -74.07, "Bogota"], "America/Lima": [-12.05, -77.04, "Lima"], "America/Santiago": [-33.45, -70.67, "Santiago"],
  "America/Sao_Paulo": [-23.55, -46.63, "Sao Paulo"], "America/Argentina/Buenos_Aires": [-34.6, -58.38, "Buenos Aires"], "America/Halifax": [44.65, -63.58, "Halifax"],
  "Pacific/Honolulu": [21.31, -157.86, "Honolulu"], "Australia/Perth": [-31.95, 115.86, "Perth"], "Australia/Adelaide": [-34.93, 138.6, "Adelaide"],
  "Australia/Brisbane": [-27.47, 153.03, "Brisbane"], "Australia/Sydney": [-33.87, 151.21, "Sydney"], "Australia/Melbourne": [-37.81, 144.96, "Melbourne"],
  "Pacific/Auckland": [-36.85, 174.76, "Auckland"],
};

/**
 * The one live thing on the map, and it is real: the visitor's own clock, pinned where their browser's time zone is.
 * Nothing is sent anywhere. Empty on the server and the first render (no hydration mismatch), then filled in.
 */
export function FactsHere({ line }: { line: string }) {
  const [here, setHere] = useState<{ time: string; place: string | null; at: { x: number; y: number } | null } | null>(null);
  useEffect(() => {
    let zone = "";
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    } catch {}
    const z = ZONES[zone];
    const read = () =>
      setHere({
        time: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
        place: z?.[2] ?? null,
        at: z ? mapPoint(z[0], z[1]) : null,
      });
    read();
    const t = setInterval(() => document.visibilityState === "visible" && read(), 15_000);
    return () => clearInterval(t);
  }, []);
  return (
    <>
      {here?.at && (
        <span className={s.here} style={{ left: `${here.at.x}%`, top: `${here.at.y}%` }} aria-hidden="true">
          <span className={s.hereRing} />
          <span className={s.hereRing} data-late="" />
          <span className={s.hereDot} />
        </span>
      )}
      <p className={s.clock}>
        <span className={s.clockTime} data-ready={here ? "" : undefined}>
          {here ? (here.place ? `${here.time} in ${here.place}` : `${here.time} where you are`) : "\u00a0"}
        </span>
        <span className={s.clockLine}>{line}</span>
      </p>
    </>
  );
}
