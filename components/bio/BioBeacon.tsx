"use client";
import { useEffect } from "react";

/** R1457: tells the server once that a person opened the page (link previews and crawlers don't run this). */
export function BioBeacon({ handle }: { handle: string }) {
  useEffect(() => {
    const t = window.setTimeout(() => {
      void fetch("/api/bio/view", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ handle }) }).catch(() => {});
    }, 800);
    return () => window.clearTimeout(t);
  }, [handle]);
  return null;
}
