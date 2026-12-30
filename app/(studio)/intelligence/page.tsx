import { getCurrentUser } from "@/lib/auth";
import { activeProfile, listProfiles } from "@/lib/profiles";
import { intelligenceAccounts } from "@/lib/intelligence/scope";
import { parseScope, type IntelScope } from "@/lib/intelligence/scope-core";
import { intelligenceAccess } from "@/lib/intelligence/entitlements";
import { overview } from "@/lib/intelligence/service";
import { outcomesFor } from "@/lib/intelligence/outcome";
import { getBrandProfile, listBrandProfiles } from "@/lib/intelligence/memory";
import { DAY_OPTIONS, hasOutcomeLine, type ClientProfile } from "@/components/intelligence/view-core";
import { tabFromParam } from "@/components/intelligence/hub-core";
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
 * fetches it itself, so one slow query never costs the whole page. R1553: ?account= (one account), ?platform= (every
 * account of one platform this person may see) and ?days= open the same read the hub's picker and nav link to.
 * R1618: ?tab= opens one of the five tabs, so the server paints the tab a link asked for.
 * R1624: ?account= takes several ids, and "all". An address that asks for nothing opens on the profile picked on Home,
 * shown as the picked photo in the bar.
 */
export default async function IntelligencePage(props: { searchParams: Promise<{ account?: string; platform?: string; days?: string; tab?: string }> }) {
  const search = await props.searchParams;
  const user = (await getCurrentUser())!;
  const linked = parseScope({ account: search.account, platform: search.platform });
  const home = linked.kind === "all" && !linked.every ? await activeProfile(user) : null;
  const scope: IntelScope = home ? { kind: "account", id: home.id } : linked;
  // R1373: inside a workspace the owner's view follows it: that workspace's objective and recommendations, with the
  // numbers already narrowed to its accounts by the session. A member keeps the studio's objective (only the owner
  // reads client profiles) and still sees only the accounts they may work on.
  const preset = user.ws && user.role === "owner" ? await getBrandProfile(user.id, user.ws.key).catch(() => null) : null;
  const client = preset && user.ws ? user.ws.key : "";
  // R1406: the owner's client list comes with the page, so the Client picker is there at first paint instead of
  // arriving later and pushing every card down (a cold layout shift). null = the switcher reads it itself.
  const profilesP: Promise<ClientProfile[] | null> = !user.actor && !client
    ? listBrandProfiles(user.id).then((ps) => ps.map((p) => ({ scopeKey: p.scopeKey, name: p.name, objective: p.objective, accountIds: p.accountIds }))).catch(() => null)
    : Promise.resolve(null);
  // R1388: the window picker and the first read stay inside the plan's analytics history.
  const { maxDays } = analyticsWindow(await entitlements(user.id), 28);
  const asked = Number(search.days);
  const days = (DAY_OPTIONS as readonly number[]).includes(asked) && asked <= maxDays ? asked : fitWindow(DAY_OPTIONS, 28, maxDays);
  const scopeProfilesP = listProfiles(user.id, user.scope)
    .then((ps) => ps.map((p) => ({ id: p.id, platform: p.platform, username: p.username, displayName: p.displayName ?? null, avatar: p.avatar ?? null, status: p.status })))
    .catch(() => []);
  const initial = await intelligenceAccounts(user, scope)
    .then((accountIds) => overview(user, { days, accountIds, narrowed: scope.kind !== "all", ...(client ? { objective: preset!.objective, scopeKey: client } : {}) }))
    .catch(() => null);
  // R1248: the accepted cards' outcomes come with the first paint (one server read, no client round trip).
  const accepted = initial?.recommendations.filter((r) => hasOutcomeLine(r.status)).map((r) => r.id) ?? [];
  const initialOutcomes = accepted.length ? await outcomesFor(user.id, accepted).catch(() => undefined) : {};
  // R1334: the personal layer is a plan perk, decided here on the server; the view only renders what it is told.
  const access = await intelligenceAccess(user.id);
  const [profiles, scopeProfiles] = await Promise.all([profilesP, scopeProfilesP]);
  return <IntelligenceView initial={initial} initialProfiles={profiles} initialScope={scope} scopeProfiles={scopeProfiles} initialOutcomes={initialOutcomes} personal={{ enabled: access.enabled, planName: access.planName }} workspaceClient={client} maxDays={maxDays} initialTab={tabFromParam(search.tab)} />;
}
