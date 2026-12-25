"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "@/lib/client/api";
import { OFFER_OPEN, readOffer, type DeviceOffer } from "@/lib/render/rollout-core";

/**
 * R1585: what this studio is offered, as the server last said. Open until the server says otherwise, so the first
 * paint is what it has always been; a "no" hides the device choice everywhere on the page at once. A request that
 * fails changes nothing.
 */
let offer: DeviceOffer = OFFER_OPEN;
let askedAt = 0;
let asking: Promise<void> | null = null;
const subs = new Set<() => void>();

export function setDeviceOffer(v: unknown): void {
  const next = readOffer(v, offer);
  if (next.editor === offer.editor && next.clipper === offer.clipper) return;
  offer = next;
  for (const f of subs) f();
}

/** How long an answer is good for before the export window or the Clipper asks again. */
export const OFFER_FRESH_MS = 30_000;

/** Asks the server, unless it answered a moment ago. Safe to call from every screen that shows the choice. */
export function refreshDeviceOffer(now = Date.now()): Promise<void> {
  if (asking) return asking;
  if (askedAt && now - askedAt < OFFER_FRESH_MS) return Promise.resolve();
  asking = api<{ device?: unknown }>("/api/me/rendering")
    .then((r) => {
      askedAt = Date.now();
      setDeviceOffer(r.device);
    })
    .catch(() => {})
    .finally(() => {
      asking = null;
    });
  return asking;
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
const get = () => offer;
const getServer = () => OFFER_OPEN;

export const useDeviceOffer = (): DeviceOffer => useSyncExternalStore(subscribe, get, getServer);

/**
 * For Shorts Clipper: whether to show "Make on this device". `might` is the quick look at the browser; the server's
 * answer is asked for once the screen is up, and the choice goes away if it says no.
 */
export function useDeviceClips(might: () => boolean): boolean {
  const offered = useDeviceOffer().clipper;
  const [can, setCan] = useState(false);
  useEffect(() => {
    void refreshDeviceOffer();
  }, []);
  useEffect(() => setCan(offered && might()), [offered, might]);
  return can;
}
