"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { adminDeviceHere, adminPushFlag, syncAdminPush } from "@/lib/client/admin-push";
import { onIdle } from "@/lib/client/when-idle";

/** The bell reloads on this: a push just reached this browser, so its row is already waiting on the server. */
export const ADMIN_EVENTS = "outlly:admin-events";
const SYNCED = "outlly:admin-push-synced";
const EVERY = 6 * 3600_000;

/**
 * R1623: the page side of admin pushes, on every console page. It used to live on two pages only (System Health and Live
 * Support), so a device whose subscription the browser had renewed or dropped stayed on the server's list, dead, until
 * the admin happened to open one of them. A few times a day, once the page is idle, it saves the subscription again; at
 * once when a different admin signed in on this browser, or the alerts would still go to the one before.
 */
export function AdminPushBridge({ adminId }: { adminId: string }) {
  const router = useRouter();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; href?: string } | null;
      if (d?.type === "outlly:notice") window.dispatchEvent(new Event(ADMIN_EVENTS));
      if (d?.type === "outlly:open" && typeof d.href === "string" && /^\/(?![/\\])/.test(d.href)) router.push(d.href);
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, [router]);

  // Signing out names this device, so the server stops its alerts with the session. This browser stays opted in: the next
  // sign-in on it registers the device again, for whoever signed in.
  useEffect(() => {
    const onSubmit = (e: SubmitEvent) => {
      const f = e.target as HTMLFormElement;
      const id = adminDeviceHere();
      if (!id || !f.action?.endsWith("/api/admin/logout")) return;
      const i = document.createElement("input");
      i.type = "hidden";
      i.name = "device";
      i.value = id;
      f.appendChild(i);
      try {
        localStorage.removeItem(SYNCED);
      } catch {}
    };
    document.addEventListener("submit", onSubmit, true);
    return () => document.removeEventListener("submit", onSubmit, true);
  }, []);

  useEffect(() => {
    if (!adminPushFlag()) return;
    try {
      const [who, when] = (localStorage.getItem(SYNCED) ?? "").split("|");
      if (who === adminId && Date.now() - Number(when || 0) < EVERY) return;
    } catch {
      return;
    }
    return onIdle(async () => {
      try {
        const r = await fetch("/api/admin/push?key=1", { credentials: "same-origin", cache: "no-store" });
        if (!r.ok) return;
        const { publicKey } = (await r.json()) as { publicKey?: string };
        if (await syncAdminPush(publicKey)) localStorage.setItem(SYNCED, `${adminId}|${Date.now()}`);
      } catch {}
    });
  }, [adminId]);
  return null;
}
