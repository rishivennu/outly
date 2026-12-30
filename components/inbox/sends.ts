"use client";
import { useSyncExternalStore } from "react";

/**
 * R1624: how the reply to one comment is going, by its draft key. It lives outside the open comment, because that pane
 * is drawn anew on every switch of profile, tab or comment: coming back while a reply is still on its way finds it
 * still sending, so the same words can't be sent twice, and a failure that happened meanwhile is still told.
 */
export type ReplySend = { busy: boolean; state: "idle" | "sent" | "failed" | "unsure"; err: string | null; waitUntil: number; left: number | null };

const NONE: ReplySend = { busy: false, state: "idle", err: null, waitUntil: 0, left: null };
const sends = new Map<string, ReplySend>();
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

export const readSend = (k: string): ReplySend => sends.get(k) ?? NONE;
export function writeSend(k: string, change: Partial<ReplySend>) {
  sends.set(k, { ...readSend(k), ...change });
  tell();
}
/** The comment is closed: forget an outcome that was on screen. One still on its way, unsure or held back stays. */
export function leaveSend(k: string, now = Date.now()) {
  const s = readSend(k);
  if (s.busy || s.state === "unsure" || s.waitUntil > now) return;
  if (sends.delete(k)) tell();
}
export const useSend = (k: string): ReplySend => useSyncExternalStore(subscribe, () => readSend(k), () => NONE);
