"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { COMMUNITY_REFRESH_MS } from "@/lib/community/core";

/** R1479: asks the server for the Live tab again every minute, only while the tab is on screen. */
export function CommunityRefresh() {
  const router = useRouter();
  useEffect(() => {
    let t: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (t || document.visibilityState !== "visible") return;
      t = setInterval(() => router.refresh(), COMMUNITY_REFRESH_MS);
    };
    const stop = () => {
      if (t) clearInterval(t);
      t = null;
    };
    const onVis = () => {
      if (document.visibilityState === "visible") {
        router.refresh(); // back on the tab: catch up at once, then every minute
        start();
      } else stop();
    };
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [router]);
  return null;
}
