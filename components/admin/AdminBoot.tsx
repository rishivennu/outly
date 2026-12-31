"use client";
import { useEffect, useLayoutEffect } from "react";
import { onIdle } from "@/lib/client/when-idle";

const useIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * R1378: <html data-area="admin"> while the console is mounted. The admin's page scrollbar and the type of its
 * portalled dialogs used to hang on html:has(.admin-root) and body:has(.admin-root): with those in the sheet the
 * browser re-checks the whole document's style on every node added under <body> (a dialog, a toast, a tooltip, the
 * drawer). An attribute costs nothing to match. A full load gets it from the inline script in the panel layout
 * (lib/admin/area.ts); arriving by a client move (no parse, no inline script) is covered by the layout effect here,
 * which runs before that first paint.
 */
export function AdminArea() {
  useIso(() => {
    const d = document.documentElement;
    d.setAttribute("data-area", "admin");
    return () => d.removeAttribute("data-area");
  }, []);
  return null;
}

const WARM_KEY = "outlly:admin:warm";
// R1632: remembered per build. A tab left open across a release kept the old mark and never fetched the new files.
const BUILD = process.env.NEXT_PUBLIC_BUILD || "dev";
type Conn = { saveData?: boolean; effectiveType?: string };

/** Fetch a few at a time, only while the browser is idle, into the HTTP cache. Returns a stop. */
export function warmFiles(files: string[], per = 6, gap = 250): () => void {
  let off = false;
  let cancel = () => {};
  const have = new Set(performance.getEntriesByType("resource").map((e) => e.name));
  const list = files.map((f) => new URL(f, location.origin).href).filter((u) => !have.has(u));
  const probe = document.createElement("link");
  const byLink = !!probe.relList?.supports?.("prefetch");
  let i = 0;
  const step = () => {
    if (off || i >= list.length) return;
    for (const u of list.slice(i, i + per)) {
      if (byLink) {
        const l = document.createElement("link");
        l.rel = "prefetch";
        l.as = "script";
        l.href = u;
        document.head.appendChild(l);
      } else {
        // Safari has no rel=prefetch: a plain low-priority fetch fills the same cache. The body must be read to the end.
        void fetch(u, { credentials: "same-origin", priority: "low" } as RequestInit).then((r) => r.arrayBuffer()).catch(() => {});
      }
    }
    i += per;
    const t = window.setTimeout(() => (cancel = onIdle(step)), gap);
    cancel = () => window.clearTimeout(t);
  };
  step();
  return () => {
    off = true;
    cancel();
  };
}

/**
 * R1378: the first visit to each admin page after a release used to wait a second round trip, for that page's own
 * script files, after the server had already answered. A few seconds after the console has settled, once per app
 * session and build, this asks which files the other pages need (/api/admin/warm, read from the build's own manifest) and
 * fetches them at idle priority, so a tap finds them on the device. Skipped on Save-Data and on 2G.
 */
export function WarmChunks() {
  useEffect(() => {
    const c = (navigator as Navigator & { connection?: Conn }).connection;
    if (c?.saveData || /(^|-)2g$/.test(c?.effectiveType ?? "")) return;
    try {
      if (sessionStorage.getItem(WARM_KEY) === BUILD) return;
    } catch {
      return; // storage blocked: do not repeat this on every page
    }
    let stop = () => {};
    let off = false;
    const t = window.setTimeout(() => {
      stop = onIdle(async () => {
        try {
          const res = await fetch("/api/admin/warm", { credentials: "same-origin" });
          if (!res.ok || off) return;
          const { files } = (await res.json()) as { files?: string[] };
          if (off || !Array.isArray(files)) return;
          sessionStorage.setItem(WARM_KEY, BUILD);
          stop = warmFiles(files);
        } catch {
          /* best effort: the files are fetched on demand as before */
        }
      });
    }, 3500);
    return () => {
      off = true;
      window.clearTimeout(t);
      stop();
    };
  }, []);
  return null;
}
