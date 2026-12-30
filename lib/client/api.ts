"use client";

import { VIEW_AS_WORDS } from "@/lib/view-as-words";
import { SHELL_HEADER, runningInstalled } from "@/lib/analytics/shell";
import { realStatus } from "@/lib/edge-status";
import { announcePostsChanged, changeOf } from "@/lib/client/posts-changed";

export class ApiError extends Error {
  /** `data` = the whole error body, for routes that send more than a message (e.g. the post's new state). */
  constructor(public status: number, message: string, public code?: string, public data?: Record<string, unknown>) {
    super(message);
  }
}

export const UPGRADE_EVENT = "outlly:upgrade";
export type UpgradeDetail = { message: string; feature?: string };

/** Opens the global "Upgrade to post more" popup (UpgradeDialog in the studio layout). */
export function offerUpgrade(message: string, feature?: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<UpgradeDetail>(UPGRADE_EVENT, { detail: { message, feature } }));
}

/** R1209: an upload refused for the monthly allowance, storage or the plan's per-file cap (413), and what it sells. */
const QUOTA_SELLS: Record<string, string> = { quota_monthly: "uploads", quota_storage: "storage", file_too_big: "upload" };

/**
 * Any 402 PLAN_LIMIT from the server opens the upgrade popup; the caller still gets the error. R1209: so does a 413
 * quota refusal, except a per-file cap a bigger plan would not lift (its message then has no "Upgrade").
 */
function planLimit(status: number, data: { error?: string; code?: string; feature?: string }) {
  if (status === 402 && data.code === "PLAN_LIMIT" && data.error) offerUpgrade(data.error, data.feature);
  else if (status === 413 && data.error && data.code && QUOTA_SELLS[data.code] && (data.code !== "file_too_big" || /upgrade/i.test(data.error))) offerUpgrade(data.error, QUOTA_SELLS[data.code]);
}

/*
 * Short-lived memory of GET answers (1039), so a tab can be warmed before it is opened and opened
 * again without waiting. In memory only: a reload, sign-out or another browser starts empty.
 * Any change sent through api() (POST, PATCH, DELETE: a profile switch, a disconnect, a new review)
 * forgets everything, so a cached answer never outlives the thing that changed it.
 */
type Memo = { at: number; p: Promise<unknown>; v?: unknown; done?: boolean; asks: number; stop: () => void };
const memo = new Map<string, Memo>();

/** R1624: one ask of `entry` is over. The last one leaving a request still in flight cancels it and forgets it. */
function letGo(url: string, entry: Memo) {
  if (entry.done || --entry.asks > 0) return;
  if (memo.get(url) === entry) memo.delete(url);
  entry.stop();
}

/**
 * The same GET as api(), shared with anyone who asked for it in the last `maxAge` ms (in flight included).
 * R1624: a page that asks again when a filter changes passes `signal` (lib/client/latest.ts). Its old ask is then
 * withdrawn, and the request is cancelled unless somebody else is still waiting for the same answer.
 */
export function cachedApi<T>(url: string, maxAge = 60_000, signal?: AbortSignal): Promise<T> {
  const hit = memo.get(url);
  // R1224: a request still in flight is shared whatever `maxAge` says, maxAge 0 included. A quiet refresh that
  // lands while a warm-up for the same URL is still out used to send the identical request a second time
  // (measured: two GET /api/analytics?days=7 on opening Analytics); the answer on its way is the freshest there is.
  if (hit && (Date.now() - hit.at < maxAge || !hit.done)) {
    hit.asks++;
    signal?.addEventListener("abort", () => letGo(url, hit), { once: true });
    return hit.p as Promise<T>;
  }
  const c = new AbortController();
  const p = api<T>(url, { signal: c.signal });
  const entry: Memo = { at: Date.now(), p, asks: 1, stop: () => c.abort() };
  memo.set(url, entry);
  signal?.addEventListener("abort", () => letGo(url, entry), { once: true });
  // 1114: the answer itself too, so a tab opening on a remembered range can paint it in its first frame (peekCached).
  p.then((v) => ((entry.v = v), (entry.done = true))).catch(() => {});
  // A failure is never remembered: the next ask tries again.
  p.catch(() => memo.get(url)?.p === p && memo.delete(url));
  return p;
}

/** 1114: a remembered answer that has already arrived (no waiting, no request), or undefined. */
export function peekCached<T>(url: string, maxAge = 60_000): T | undefined {
  const hit = memo.get(url);
  return hit?.done && Date.now() - hit.at < maxAge ? (hit.v as T) : undefined;
}

/**
 * 1114: when this tab last sent a change (client clock, 0 = never). A page kept from a background preload checks
 * it, so a tab rendered before you posted or edited something refreshes itself when you open it.
 */
let wroteAt = 0;
export const lastWriteAt = () => wroteAt;

/**
 * Stale-while-revalidate: hand over what is remembered (up to `keep` ms old) at once, then, if it is
 * older than `fresh` ms, fetch again and hand that over too. Throws only when nothing could be shown.
 */
export async function swrApi<T>(url: string, show: (d: T) => void, { fresh = 30_000, keep = 5 * 60_000 } = {}) {
  const hit = memo.get(url);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < keep) {
    const d = await (hit.p as Promise<T>).catch(() => null);
    if (d) {
      show(d);
      if (age < fresh) return;
      return cachedApi<T>(url, 0).then(show, () => {}); // keep showing the older numbers if this fails
    }
  }
  show(await cachedApi<T>(url, 0));
}

/** Forget remembered answers: all of them, or those whose URL starts with `prefix`. */
export function forgetCached(prefix?: string) {
  if (!prefix) return memo.clear();
  for (const k of Array.from(memo.keys())) if (k.startsWith(prefix)) memo.delete(k);
}

/** R1459: an admin viewing as a creator (the banner marks the page): changes are refused here, before any request. */
const viewingAs = () => typeof document !== "undefined" && document.documentElement.hasAttribute("data-view-as");
const refuseWhileViewing = (url: string) => {
  if (viewingAs() && !url.startsWith("/api/admin/view-as/end")) throw new ApiError(403, VIEW_AS_WORDS, "VIEW_AS");
};

/**
 * R1484: `upsell: false` keeps a 402 or 413 quiet (no upgrade popup) for a background read the creator did not ask
 * for, e.g. the Launch forecast; the caller still gets the ApiError and decides what to show.
 */
/** R1486: same-origin calls name the shell (installed web app or browser tab), so the server files their analytics right. */
const shellHeader = (url: string): Record<string, string> => (typeof window !== "undefined" && url.startsWith("/") && !url.startsWith("//") ? { [SHELL_HEADER]: runningInstalled() ? "pwa" : "web" } : {});

export async function api<T>(url: string, init?: RequestInit & { json?: unknown; upsell?: boolean }): Promise<T> {
  const { json, upsell = true, ...rest } = init ?? {};
  const writes = (rest.method ?? "GET").toUpperCase() !== "GET";
  if (writes) refuseWhileViewing(url);
  if (writes) (memo.clear(), (wroteAt = Date.now()));
  const res = await fetch(url, {
    ...rest,
    headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...shellHeader(url), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  // Again once the change has landed, so a warm-up that ran meanwhile cannot keep the old answer.
  if (writes) (memo.clear(), (wroteAt = Date.now()));
  if (res.status === 401 && typeof window !== "undefined" && !url.startsWith("/api/auth")) {
    window.location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  }
  // R1557: an open Calendar (this tab or another) shows the change without a reload. A server error on a post write
  // is announced too: part of it may have landed (a batch answers BULK_UNCERTAIN), so the Calendar asks again.
  const change = writes && (res.ok || res.status >= 500) ? changeOf(url, rest.method ?? "GET") : null;
  if (change) announcePostsChanged(res.ok ? change : {});
  if (!res.ok) {
    if (upsell) planLimit(res.status, data);
    throw new ApiError(realStatus(res), data.error ?? "Something got in the way.", data.code, data);
  }
  return data as T;
}

/**
 * A POST whose answer arrives in parts (1053, the AI writers): `onEvent` gets each part the moment the
 * server sends it, the promise resolves with the final `done` data. Same errors as api(); a server that
 * answers with plain JSON (an older deploy) still works. Gives up after `timeoutMs` of silence.
 */
export async function streamApi<T>(url: string, json: unknown, onEvent: (ev: { t: string } & Record<string, unknown>) => void, { signal, timeoutMs = 30_000 }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  refuseWhileViewing(url);
  memo.clear();
  wroteAt = Date.now();
  const quiet = new AbortController();
  const stop = () => quiet.abort();
  signal?.addEventListener("abort", stop);
  let timer = setTimeout(stop, timeoutMs);
  const poke = () => {
    clearTimeout(timer);
    timer = setTimeout(stop, timeoutMs);
  };
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/x-ndjson, application/json" }, body: JSON.stringify(json), credentials: "same-origin", signal: quiet.signal });
    if (!(res.headers.get("content-type") ?? "").includes("ndjson") || !res.body) {
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && typeof window !== "undefined") window.location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
      if (!res.ok) {
        planLimit(res.status, data);
        throw new ApiError(realStatus(res), data.error ?? "Something got in the way.", data.code, data);
      }
      const change = changeOf(url, "POST");
      if (change) announcePostsChanged(change);
      return data as T;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (value) buf += dec.decode(value, { stream: !done });
      poke();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0 || (done && buf.trim())) {
        const line = (nl >= 0 ? buf.slice(0, nl) : buf).trim();
        buf = nl >= 0 ? buf.slice(nl + 1) : "";
        if (!line) continue;
        let ev: { t: string } & Record<string, unknown>;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.t === "done") {
          const change = changeOf(url, "POST");
          if (change) announcePostsChanged(change);
          return ev.data as T;
        }
        if (ev.t === "error") throw new ApiError(500, String(ev.error ?? "Something got in the way."), ev.code as string | undefined);
        onEvent(ev);
      }
      if (done) throw new ApiError(0, "We lost the connection. Let's try again.");
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (signal?.aborted) throw e; // the caller cancelled: let them tell
    throw new ApiError(0, quiet.signal.aborted ? "That took longer than it should. Let's try again." : "We lost the connection. Let's try again.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** Streams a file with real progress (fetch has no upload progress). */
export function uploadWithProgress<T>(url: string, file: File, onProgress: (p: number) => void, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    refuseWhileViewing(url);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("content-type", file.type || "video/mp4");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: { error?: string; code?: string; feature?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else {
        planLimit(xhr.status, data);
        reject(new ApiError(realStatus({ status: xhr.status, headers: { get: (n) => xhr.getResponseHeader(n) } }), data.error ?? "Something got in the way.", data.code));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "We lost the connection. Let's try again."));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}
