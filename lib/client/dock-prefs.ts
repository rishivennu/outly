"use client";
import { useSyncExternalStore } from "react";
import { api } from "./api";
import { DOCK_DEFAULT, applyDock, newestDock, parseDock, type DockPatch, type DockPrefs } from "./dock-core";

/**
 * R1620: the dock preferences on this device. The layout hands down the account's copy (so the first paint already
 * has the right order); a copy in localStorage keeps a change made offline, and the newer of the two wins. A change
 * shows at once (here, in every open tab) and is saved to the account behind it. The local copy names its person, so
 * someone else signing in on this browser never gets it (or has it saved over their own).
 */
const KEY = "outlly:dock";
const subs = new Set<() => void>();
let cur: DockPrefs = DOCK_DEFAULT;
let person = "";
let seq = 0;

const emit = () => subs.forEach((f) => f());
function readLocal(): DockPrefs | null {
  try {
    const raw = localStorage.getItem(KEY);
    const o = raw ? JSON.parse(raw) : null;
    return o && o.who === person ? parseDock(o) : null;
  } catch {
    return null;
  }
}
function writeLocal(p: DockPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...p, who: person }));
  } catch {
    /* private mode: the account still has it */
  }
}
function subscribe(f: () => void) {
  subs.add(f);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    const next = readLocal();
    if (next) {
      cur = next;
      f();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    subs.delete(f);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Once per person per page load, with the account's copy: the newer of it and this device's wins. A newer local copy (a change
 * whose save never landed) is sent up again.
 */
export function seedDock(who: string, account: DockPrefs) {
  if (person === who) return;
  person = who;
  const local = readLocal();
  cur = newestDock(local, account);
  writeLocal(cur);
  if (cur !== account && cur.at) {
    const { mode, quick, motion, look } = cur;
    void api("/api/me/dock", { method: "PUT", json: { mode, quick, motion, look } }).catch(() => {});
  }
  emit();
}

/** The dock as this device has it. `initial` is the account's copy, for the server render and hydration. */
export function useDockPrefs(initial: DockPrefs = DOCK_DEFAULT): DockPrefs {
  return useSyncExternalStore(subscribe, () => (person ? cur : initial), () => initial);
}

/** Change it (or "reset" to the defaults): shown at once, saved to the account behind it; a failed save keeps it here. */
export async function saveDock(change: DockPatch | "reset"): Promise<DockPrefs> {
  const mine = ++seq;
  cur = applyDock(cur, change, new Date().toISOString());
  writeLocal(cur);
  emit();
  const r = await api<{ dock: unknown }>("/api/me/dock", { method: "PUT", json: change === "reset" ? { reset: true } : change });
  // a later change made while this one was on its way stays
  if (mine === seq) {
    cur = parseDock(r.dock);
    writeLocal(cur);
    emit();
  }
  return cur;
}

export const DOCK_PANEL_EVENT = "outlly:dock-panel";
/** Open the navigation panel (the long press on the dock, the announcement). */
export const openDockPanel = () => window.dispatchEvent(new Event(DOCK_PANEL_EVENT));
