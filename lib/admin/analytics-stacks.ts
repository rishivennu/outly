import type { SankeyLink, SankeyNode } from "@/components/ui/stacks/core";
import type { GlobeMarker } from "@/components/ui/stacks/DotGlobe";
import { countryName } from "@/lib/analytics/outlly-core";
import { placePoint } from "@/lib/geo-points";
import type { OutllyAnalytics } from "./analytics-core";

/**
 * R1456: each source's new accounts, split by whether they connected a platform, then by whether they pay now. Paying
 * is not a subset of connected (a plan can be bought before linking anything), so both middle steps feed both ends.
 */
export function signupFlow(sources: OutllyAnalytics["sources"]): { nodes: SankeyNode[]; links: SankeyLink[]; highlight: string[] } {
  const src = sources.filter((s) => s.signups > 0);
  const tot = src.reduce((a, s) => ({ c: a.c + s.connected, cp: a.cp + s.connectedPaid, p: a.p + s.paid, s: a.s + s.signups }), { c: 0, cp: 0, p: 0, s: 0 });
  const nodes: SankeyNode[] = [...src.map((s, i) => ({ id: `s${i}`, label: s.label })), { id: "con", label: "Connected" }, { id: "nocon", label: "Not connected" }, { id: "pay", label: "Paying" }, { id: "free", label: "Not paying" }];
  const links: SankeyLink[] = [
    ...src.flatMap((s, i) => [{ source: `s${i}`, target: "con", value: s.connected }, { source: `s${i}`, target: "nocon", value: s.signups - s.connected }]),
    { source: "con", target: "pay", value: tot.cp },
    { source: "con", target: "free", value: tot.c - tot.cp },
    { source: "nocon", target: "pay", value: tot.p - tot.cp },
    { source: "nocon", target: "free", value: tot.s - tot.c - tot.p + tot.cp },
  ].filter((l) => l.value > 0);
  const lead = src.reduce<number>((b, s, i) => (b < 0 || s.signups > src[b].signups ? i : b), -1);
  const highlight = lead < 0 ? [] : tot.cp > 0 ? [`s${lead}`, "con", "pay"] : [`s${lead}`, src[lead].connected > 0 ? "con" : "nocon"];
  return { nodes, links, highlight };
}

/** R1456: new accounts by country as globe markers (country centres only, never anything finer). */
export function countryMarkers(codes: OutllyAnalytics["countryCodes"]): GlobeMarker[] {
  return codes.flatMap((c) => {
    const p = placePoint(c.code);
    return p ? [{ id: c.code, label: countryName(c.code), lat: p.lat, lon: p.lng, value: c.count }] : [];
  });
}
