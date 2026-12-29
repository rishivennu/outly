import { baselineRows, recoCompare, recoView, type IntelligencePulse } from "@/lib/intelligence/pulse-core";
import { BaselinesCard, RecoCard, type RecoData } from "./IntelCards";

/**
 * R1606: Intelligence pulse inside the Analytics Home grid. Rendered only when intelligencePulse() returns one, so the
 * plan gating is the engine's own. The Clipper has its own summary on this page.
 *
 * R1617: split in two for the phone. The recommendation (IntelPanel) sits right under Views over time as a compact
 * comparison card; the baselines (IntelBaselines) are their own card further down, closed by default. Both are worked
 * out here on the server and handed to small client cards as plain data, which keep to the platform picked on Home.
 */
/** An entitled owner with nothing learned yet (or a read that ran out of time) still gets the panel, in words. */
export const EMPTY_INTEL: IntelligencePulse = { platforms: [], recommendation: null, clipper: null, computedAt: "" };

export function recoData(p: IntelligencePulse): RecoData {
  const x = p.recommendation;
  if (!x) return null;
  const v = recoView(x);
  return { platformId: x.platform, platform: v.platform, action: v.action, confidence: v.confidence, compare: recoCompare(x), support: v.support, sample: v.sample, caveat: v.caveat };
}

export function IntelPanel({ p }: { p: IntelligencePulse }) {
  return <RecoCard r={recoData(p)} />;
}

export function IntelBaselines({ p }: { p: IntelligencePulse }) {
  return <BaselinesCard rows={baselineRows(p)} />;
}
