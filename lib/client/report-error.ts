import { isChunkError } from "./chunk-reload";

/**
 * R1460: an error screen tells Admin, Errors what broke in the browser, once per kind of error per page load. Not
 * sent: errors the server already recorded (they carry a digest, shown as "Ref ..."), an old build's missing chunk
 * (a reload fixes it), anything while offline, and anything while an admin views the studio as a creator.
 */
const sent = new Set<string>();

export function reportError(error: (Error & { digest?: string }) | null | undefined) {
  try {
    if (!error || typeof window === "undefined" || error.digest) return;
    if (isChunkError(error) || !navigator.onLine || document.documentElement.hasAttribute("data-view-as")) return;
    const key = `${error.name}|${error.message}`;
    if (sent.has(key) || sent.size >= 5) return;
    sent.add(key);
    void fetch("/api/errors", {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: String(error.name || "Error").slice(0, 80), message: String(error.message || "").slice(0, 1000), stack: String(error.stack || "").slice(0, 8000), path: window.location.pathname.slice(0, 600) }),
    }).catch(() => {});
  } catch {
    /* reporting must never break the error screen */
  }
}
