import { getCurrentUser } from "@/lib/auth";
import { analyticsScope } from "@/lib/profiles";
import { intelligenceAccess } from "@/lib/intelligence/entitlements";
import { overview } from "@/lib/intelligence/service";
import { outcomesFor } from "@/lib/intelligence/outcome";
import { getBrandProfile } from "@/lib/intelligence/memory";
import { DAY_OPTIONS, hasOutcomeLine } from "@/components/intelligence/view-core";
import { entitlements } from "@/lib/billing/entitlements";
import { analyticsWindow, fitWindow } from "@/lib/billing/plan-rules";
import { IntelligenceView } from "@/components/intelligence/IntelligenceView";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Content Intelligence" };
}

/**
 * R1238: Content Intelligence. The first read is computed on the server so the page paints with real numbers; the
 * client switches windows and objectives through /api/intelligence/overview. A failed read is not fatal: the view
 * fetches it itself, so one slow query never costs the whole page.
 */
export default async function IntelligencePage(props: { searchParams: Promise<{ account?: string }> }) {
  const search = await props.searchParams;
  const user = (await getCurrentUser())!;
  const account = typeof search.account === "string" && search.account.length <= 64 ? search.account : null;
  // R1373: inside a workspace the owner's view follows it: that workspace's objective and recommendations, with the
  // numbers already narrowed to its accounts by the session. A member keeps the studio's objective (only the owner
  // reads client profiles) and still sees only the accounts they may work on.
  const preset = user.ws && user.role === "owner" ? await getBrandProfile(user.id, user.ws.key).catch(() => null) : null;
  const client = preset && user.ws ? user.ws.key : "";
  // R1388: the window picker and the first read stay inside the plan's analytics history.
  const { maxDays } = analyticsWindow(await entitlements(user.id), 28);
  const days = fitWindow(DAY_OPTIONS, 28, maxDays);
  const initial = await analyticsScope(user, account)
    .then((accountIds) => overview(user, client ? { days, accountIds, objective: preset!.objective, scopeKey: client } : { days, accountIds }))
    .catch(() => null);
  // R1248: the accepted cards' outcomes come with the first paint (one server read, no client round trip).
  const accepted = initial?.recommendations.filter((r) => hasOutcomeLine(r.status)).map((r) => r.id) ?? [];
  const initialOutcomes = accepted.length ? await outcomesFor(user.id, accepted).catch(() => undefined) : {};
  // R1334: the personal layer is a plan perk, decided here on the server; the view only renders what it is told.
  const access = await intelligenceAccess(user.id);
  return <IntelligenceView initial={initial} account={account} initialOutcomes={initialOutcomes} personal={{ enabled: access.enabled, planName: access.planName }} workspaceClient={client} maxDays={maxDays} />;
}
