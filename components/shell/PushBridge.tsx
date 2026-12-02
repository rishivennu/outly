"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { SEEN_KEY, currentSub, installedNow, permission, resubscribe } from "@/lib/client/push";

export const NOTICES_EVENT = "outlly:notices";

const b64u = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * 1118: the page side of Web Push. The service worker says when a push arrived (the bell reloads) and asks an
 * open tab to go to a tapped notification's page when it can't navigate the tab itself. Once a day it tells the
 * server this device is still here, so Settings > Notifications shows a true "last active".
 */
export function PushBridge({ owner }: { owner: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; href?: string } | null;
      if (d?.type === "outlly:notice") window.dispatchEvent(new Event(NOTICES_EVENT));
      if (d?.type === "outlly:open" && typeof d.href === "string" && /^\/(?![/\\])/.test(d.href)) router.push(d.href);
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, [router]);

  useEffect(() => {
    if (!owner || permission() !== "granted") return;
    try {
      if (Date.now() - Number(localStorage.getItem(SEEN_KEY) || 0) < 864e5) return;
    } catch {}
    const t = setTimeout(async () => {
      const sub = await currentSub().catch(() => null);
      const key = sub?.options?.applicationServerKey;
      if (!sub || !key) return;
      // Plain fetch, not api(): a background refresh must not drop the tabs' remembered answers.
      const body = { sub: sub.toJSON(), installed: installedNow(), touchMac: navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1, key: b64u(key) };
      const r = await fetch("/api/settings/notifications/devices", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
      let ok = !!r?.ok;
      // R1350: 409 vapid_changed = this subscription was made for a key the server no longer has. Permission is
      // granted, so subscribe again with the key the answer names; the device stays on without a visit to Settings.
      if (r?.status === 409) {
        const j = (await r.json().catch(() => null)) as { code?: string; publicKey?: string } | null;
        if (j?.code === "vapid_changed" && typeof j.publicKey === "string") ok = !!(await resubscribe(j.publicKey).catch(() => null));
      }
      if (ok) try { localStorage.setItem(SEEN_KEY, String(Date.now())); } catch {}
    }, 4000);
    return () => clearTimeout(t);
  }, [owner]);
  return null;
}
