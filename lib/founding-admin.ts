import "server-only";
import { activeGateway, mockAllowed } from "./billing/service";
import { gatewayName } from "./billing/overview-core";
import { listPlans } from "./billing/plans";
import { getPolicy } from "./subscriptions";
import type { FoundingGateway, FoundingTrial } from "./founding-config";

/**
 * R1507: what the founding admin page needs beyond the seats. A seat only ever comes with a first payment,
 * so the page warns when nobody can pay (gatewayWarning), and its popup preview shows the trial as new users see it.
 */

export async function foundingGateway(): Promise<FoundingGateway> {
  try {
    const { cfg, provider, misconfigured } = await activeGateway();
    if (provider === "mock") {
      if (misconfigured && cfg.provider !== "mock") return { name: gatewayName(cfg.provider), live: false, problem: "broken" };
      return mockAllowed() ? { name: gatewayName("mock"), live: false, problem: "simulated" } : { name: "", live: false, problem: "none" };
    }
    if (cfg.mode !== "live") return { name: gatewayName(provider), live: false, problem: "test" };
    return { name: gatewayName(provider), live: true, problem: null };
  } catch {
    return { name: "", live: false, problem: "none" };
  }
}

/** The trial the popup can offer: off when the pricing policy is off or gives no trial days. */
export async function foundingTrial(): Promise<FoundingTrial> {
  try {
    const policy = await getPolicy();
    if (!policy.enabled || policy.trialDays <= 0) return null;
    const plan = (await listPlans({ includeHidden: true })).find((p) => p.slug === policy.trialPlanSlug);
    return { days: policy.trialDays, planName: plan?.name ?? "Creator" };
  } catch {
    return null;
  }
}
