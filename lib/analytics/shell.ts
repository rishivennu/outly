/**
 * R1486: which shell a request comes from, shared by the browser tracker (components/shared/ActivityTracker.tsx), api()
 * (lib/client/api.ts) and the server's placement (lib/analytics/activity.ts). No imports, so any client file can use it.
 *
 * The installed web app names itself on each request (x-outlly-shell). The cookie stays as the fallback for requests
 * that cannot carry the header, but on Android and desktop a browser tab shares cookies with the installed app, so the
 * header always wins: a stale "pwa" cookie no longer files browser visits under the installed app.
 */
export const SHELL_COOKIE = "outly_shell";
export const SHELL_HEADER = "x-outlly-shell";
export const INSTALL_HEADER = "x-outlly-install";

/** Running as the installed web app (standalone or fullscreen, or added to the iOS home screen). False on the server. */
export function runningInstalled(): boolean {
  try {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: fullscreen)").matches || (navigator as { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

/** The shell a request names: the header when it says "pwa" or "web", else the cookie. */
export const shellOf = (header: string | null | undefined, cookie: string | null | undefined): string | null => (header === "pwa" || header === "web" ? header : cookie ?? null);
