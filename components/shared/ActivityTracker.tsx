"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { HEARTBEAT_MS, INSTALL_HEADER, MAX_BATCH, SHELL_COOKIE, SHELL_HEADER, runningInstalled, sectionOf, type EventName } from "@/lib/analytics/activity-core";
import { isAdminPath } from "@/lib/analytics/track";

/**
 * R1308 App Analytics, the browser side. Mounted once in the studio layout for signed-in people. It
 *  - records a page_view (section only, never the full URL) plus dashboard_visit / analytics_visit on navigation,
 *  - sends them in small batches (every 10 s, or at once when the tab hides), with keepalive so nothing is lost on close,
 *  - heartbeats every HEARTBEAT_MS while the tab is visible so "online now" and session length stay honest,
 *  - names its shell on every call (x-outlly-shell) and, running installed, its install id (x-outlly-install), so the
 *    install's last visit stays current (R1486: before, only the first open was ever recorded),
 *  - keeps the outly_shell cookie in step each time the window comes to the front: set while installed, cleared in a
 *    browser tab (R1486: Android and desktop share cookies between the two, so a stale cookie filed tab visits as the app;
 *    raw fetch("/api/...") calls that skip api() carry only the cookie, so with the app and a tab both open such a call
 *    can be filed under whichever came to the front last; tracking calls always send the header, so analytics are exact),
 *  - reports the install (appinstalled, or the first standalone run) with an id this browser keeps, and marks it sent
 *    only once the server answered (R1486: a first open while offline used to lose the install for good).
 * Nothing here ever throws into the app, and nothing runs on admin pages.
 */

const FLUSH_MS = 10_000;
const INSTALL_ID_KEY = "outly_install_id";
// R1486: v2, so every installed app reports once more and an install whose first report was lost gets its row.
const INSTALL_SENT_KEY = "outly_install_sent_v2";
const OLD_SENT_KEY = "outly_install_sent";

type Queued = { n: EventName; meta?: Record<string, string> };

const installId = () => {
  try {
    let id = localStorage.getItem(INSTALL_ID_KEY);
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9_-]/g, "");
      localStorage.setItem(INSTALL_ID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
};

/** Every tracking call says which shell it comes from; only the installed app adds its install id (a tab never refreshes it). */
function trackHeaders(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (runningInstalled()) {
    h[SHELL_HEADER] = "pwa";
    const id = installId();
    if (id) h[INSTALL_HEADER] = id;
  } else {
    h[SHELL_HEADER] = "web";
  }
  return h;
}

function send(body: Record<string, unknown>, keepalive = false): Promise<Response | null> {
  try {
    return fetch("/api/track", { method: "POST", credentials: "same-origin", keepalive, headers: trackHeaders(), body: JSON.stringify(body) }).catch(() => null);
  } catch {
    /* offline, blocked: nothing to do */
    return Promise.resolve(null);
  }
}

/** The cookie the server falls back on for requests without the header: "pwa" while installed, removed in a browser tab. */
function syncShellCookie(installed: boolean) {
  try {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    if (installed) document.cookie = `${SHELL_COOKIE}=pwa; path=/; SameSite=Lax${secure}`;
    else if (document.cookie.split("; ").some((c) => c.startsWith(`${SHELL_COOKIE}=`))) document.cookie = `${SHELL_COOKIE}=; path=/; Max-Age=0; SameSite=Lax${secure}`;
  } catch {}
}

export function ActivityTracker() {
  const pathname = usePathname();
  const queue = useRef<Queued[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reporting = useRef(false);

  // Navigation: one page_view per studio page, folded into its section.
  useEffect(() => {
    if (!pathname || isAdminPath(pathname)) return;
    const section = sectionOf(pathname);
    const q = queue.current;
    q.push({ n: "page_view", meta: { section } });
    if (section === "home" || section === "dashboard") q.push({ n: "dashboard_visit" });
    if (section === "analytics") q.push({ n: "analytics_visit" });
    if (q.length >= MAX_BATCH) flush();
    else if (!timer.current) timer.current = setTimeout(flush, FLUSH_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  useEffect(() => {
    // Each time the window comes to the front: the cookie follows the shell, and a pending install report tries again.
    const front = () => {
      const installed = runningInstalled();
      syncShellCookie(installed);
      if (installed) void reportInstall("standalone");
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush(true);
      else front();
    };
    const onInstalled = () => void reportInstall("appinstalled");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    window.addEventListener("focus", front);
    window.addEventListener("online", front);
    window.addEventListener("outly:installed", onInstalled);
    front();

    // Heartbeat while visible: "online now" and the open session, without a storm (one small request every 2 minutes).
    const hb = setInterval(() => {
      if (document.visibilityState === "visible") void send({ hb: true });
    }, HEARTBEAT_MS);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("focus", front);
      window.removeEventListener("online", front);
      window.removeEventListener("outly:installed", onInstalled);
      clearInterval(hb);
      flush(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function flush(keepalive = false) {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const events = queue.current.splice(0, MAX_BATCH);
    if (!events.length) return;
    void send({ events }, keepalive);
    if (queue.current.length) timer.current = setTimeout(flush, FLUSH_MS);
  }

  async function reportInstall(source: "appinstalled" | "standalone") {
    if (reporting.current) return;
    try {
      if (localStorage.getItem(INSTALL_SENT_KEY) === "1") return;
      const id = installId();
      if (!id) return;
      reporting.current = true;
      const res = await send({ install: { id, platform: "pwa", source } });
      // Only a stored row marks it sent; offline, signed out or a server hiccup, the next time the app comes to the front tries again.
      const body = res?.ok ? ((await res.json().catch(() => null)) as { stored?: boolean } | null) : null;
      if (body?.stored === true) {
        localStorage.setItem(INSTALL_SENT_KEY, "1");
        localStorage.removeItem(OLD_SENT_KEY);
      }
    } catch {
      /* storage blocked: nothing to do */
    } finally {
      reporting.current = false;
    }
  }

  return null;
}
