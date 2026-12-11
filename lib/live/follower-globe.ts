import type { GlobeMarker } from "@/components/ui/stacks/DotGlobe";
import { placePoint } from "@/lib/geo-points";
import type { PlatformDashboard } from "./types";

/** R1456: a two-letter country code as sent, upper-cased, or undefined for anything else (the globe then skips it). */
export function countryCode(raw?: string | null) {
  const c = (raw ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? c : undefined;
}

/** R1456: the follower countries that carry a code and a known point, as globe markers, in the list's order. */
export function followerMarkers(items: NonNullable<PlatformDashboard["breakdown"]>["items"]): GlobeMarker[] {
  return items.flatMap((i) => {
    const code = countryCode(i.code);
    const p = code ? placePoint(code) : null;
    return p && code ? [{ id: code, label: i.label, lat: p.lat, lon: p.lng, value: i.value }] : [];
  });
}
