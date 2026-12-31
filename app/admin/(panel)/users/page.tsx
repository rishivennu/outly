import Link from "next/link";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/guard";
import { formatMoney } from "@/lib/billing/money";
import { SAMPLE_DOMAIN } from "@/lib/admin/sample";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { Empty, Pill, Table, ago, fmtDate } from "@/components/admin/ui";
import { CustomerHead, MilestonePanel, Panel, PlanMixPanel, ProfilePanel, SummaryPanel, type Recent, type Summary } from "@/components/admin/users/CustomerOverview";
import { FoldAll } from "@/components/admin/users/Fold";
import { Download, Users as UsersIcon } from "lucide-react";
import { DataSwap } from "@/components/shared/DataSwap";
import { FilterChips, FilterSelect, MoreFilters, SearchBox } from "@/components/admin/SearchBox";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/admin/Pagination";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { looksRelayed, placeLabel } from "@/lib/geo";
import { can } from "@/lib/admin/perms";
import { aiAccessRows } from "@/lib/ai/entitlements";
import { AiAccessButton } from "@/components/admin/AiAccessPanel";
import { ViewAsButton } from "@/components/admin/users/ViewAsButton";
import { canViewAs } from "@/lib/view-as-core";
import { adminHost } from "@/lib/hosts";
import { listOptions, listWhere, openPaymentFailures, paidFor, setupFor, type SetupInfo } from "@/lib/admin/customers";
import { JOINED, SORTS, TAGS, filterQuery, narrowingCount, orderFor, proven, readFilters, rowFlags, setupLabel, signInWays } from "@/lib/admin/customers-core";

export const metadata = { title: "Users" };
export const dynamic = "force-dynamic"; // Refresh must always read fresh rows
const PER = 50;

type Params = { q?: string; f?: string; plan?: string; joined?: string; platform?: string; tag?: string; sort?: string; page?: string };

export default async function Users(props: { searchParams: Promise<Params> }) {
  const searchParams = await props.searchParams;
  const admin = await requireAdmin("users");
  const viewAs = canViewAs(admin.role) && !adminHost({ ADMIN_HOST: process.env.ADMIN_HOST, APP_URL: process.env.APP_URL }); // R1459: support and super admins can open a creator's studio, read only
  // R1539: the filters, the search (name, email, @handle, phone, id) and the order live in lib/admin/customers-core.ts,
  // shared with the CSV export, so what you download is exactly what the list shows.
  const { plans: PLANS, platforms: PLATS } = await listOptions();
  const x = readFilters(searchParams, PLANS, PLATS);
  const { q, f, plan, joined, platform, tag, sort } = x;
  const page = Math.min(10000, Math.max(1, Math.floor(Number(searchParams.page)) || 1));
  const now = Date.now();
  const since7 = new Date(now - 7 * 864e5);
  const where = await listWhere(x, now);

  const [rows, total] = await Promise.all([
    db.user.findMany({
      where,
      orderBy: orderFor(sort),
      take: PER,
      skip: (page - 1) * PER,
      select: {
        id: true, name: true, email: true, createdAt: true, lastActiveAt: true, lastSeenAt: true, foundingNo: true, totpEnabledAt: true, timezone: true,
        suspendedAt: true, emailVerifiedAt: true, emailVerifiedFor: true, passwordHash: true, authId: true, appleSub: true, phoneVerifiedAt: true,
        locCountry: true, locRegion: true, locCity: true, locVia: true, locAt: true,
        subscriptions: { where: { status: "active" }, take: 1, select: { priceMinor: true, currency: true, cancelAtPeriodEnd: true, currentPeriodEnd: true, plan: { select: { name: true } } } },
        socialAccounts: { where: { status: { in: ["connected", "needs_reconnect"] } }, select: { platform: true, status: true } },
        _count: { select: { tickets: true, posts: true, pushDevices: true } },
      },
    }),
    db.user.count({ where }),
  ]);
  // R1180: the overview above the list always describes every account, whatever the list is filtered to.
  const since14 = new Date(now - 14 * 864e5);
  const connectedWhere = { socialAccounts: { some: { status: "connected" } } };
  const [all, paying, active7, new7, prev7, founding, verified, connected, posted, twoStep, setUp, planRows, newest] = await Promise.all([
    db.user.count(),
    db.user.count({ where: { subscriptions: { some: { status: "active" } } } }),
    db.user.count({ where: { lastActiveAt: { gte: since7 } } }),
    db.user.count({ where: { createdAt: { gte: since7 } } }),
    db.user.count({ where: { createdAt: { gte: since14, lt: since7 } } }),
    db.user.count({ where: { foundingNo: { not: null } } }),
    db.user.count({ where: { emailVerifiedAt: { not: null } } }),
    db.user.count({ where: connectedWhere }),
    db.user.count({ where: { posts: { some: {} } } }),
    db.user.count({ where: { totpEnabledAt: { not: null } } }),
    db.user.count({ where: { AND: [connectedWhere, { posts: { some: {} } }] } }),
    db.plan.findMany({ orderBy: { sortOrder: "asc" }, select: { name: true, _count: { select: { subscriptions: { where: { status: "active" } } } } } }),
    db.user.findMany({
      orderBy: { createdAt: "desc" },
      take: 3,
      select: {
        id: true, name: true, email: true, createdAt: true, lastSeenAt: true, lastActiveAt: true,
        locCountry: true, locRegion: true, locCity: true, locVia: true,
        subscriptions: { where: { status: "active" }, take: 1, select: { plan: { select: { name: true } } } },
        socialAccounts: { where: { status: "connected" }, select: { platform: true } },
      },
    }),
  ]);
  const summary: Summary = {
    total: all, paying, active7, new7, prev7, founding, verified, connected, posted, twoStep, setUp,
    plans: planRows.map((p) => ({ name: p.name, count: p._count.subscriptions })),
  };
  const recent: Recent[] = newest.map((u) => ({
    id: u.id, name: u.name, email: u.email, createdAt: u.createdAt, seenAt: u.lastSeenAt ?? u.lastActiveAt,
    plan: u.subscriptions[0]?.plan.name ?? null,
    platforms: [...new Set(u.socialAccounts.map((a) => a.platform))],
    loc: { country: u.locCountry, region: u.locRegion, city: u.locCity, via: u.locVia },
  }));
  // Phase 3 (A4): AI usage this month, monthly limit and Unlimited AI Access for this page of people.
  // R1539: guided setup, lifetime paid and failed payments still open, each one batched read for the whole page.
  const ids = rows.map((r) => r.id);
  const [ai, setup, paid, failed] = await Promise.all([
    aiAccessRows(ids).catch(() => new Map()),
    setupFor(ids).catch(() => new Map<string, SetupInfo>()),
    paidFor(ids).catch(() => new Map<string, { currency: string; minor: number }[]>()),
    openPaymentFailures(new Date(now), ids).catch(() => new Map<string, Date>()),
  ]);
  const manageAi = can(admin.role, "plans");
  const narrowing = narrowingCount(x);
  return (
    <>
      <CustomerHead
        recent={recent}
        summary={summary}
        body={`${total.toLocaleString("en-IN")} ${narrowing ? "matching" : "creator accounts"}. Last seen updates every minute while someone is in the app; locations are approximate, estimated from the network address.`}
        actions={<><FoldAll /><RefreshButton total={total} loadedAt={new Date(now).toISOString()} /><ExportLink href={`/api/admin/users/export${filterQuery(x)}`} narrowed={narrowing > 0} /></>}
      />
      {/* R1378: every panel folds, so a column never stretches a folded panel to its neighbour's height. */}
      <div className="cx-grid mb-5 grid items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <SummaryPanel s={summary} />
          <div className="grid items-start gap-5 2xl:grid-cols-2">
            <MilestonePanel s={summary} />
            <PlanMixPanel s={summary} />
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <ProfilePanel p={recent[0] ?? null} />
        </div>
      </div>
      <Panel id="cx-list" icon={UsersIcon} title="Customer list" hint={`${total.toLocaleString("en-IN")} ${narrowing ? (total === 1 ? "matches the filters" : "match the filters") : total === 1 ? "account" : "accounts"}, ${PER} per page`}>
        {/* Phones: status chips in one sideways row, search on its own full-width row, Plan + Sort side by side,
            the rest behind "More filters". From 640px: chips and search share a row, every filter sits in one
            row that wraps only when it runs out of room. All of it lives in the URL, so it survives refresh and back. */}
        <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <FilterChips param="f" current={f} options={[{ value: "", label: "All" }, { value: "paying", label: "Paying" }, { value: "active", label: "Active 7d" }, { value: "dormant", label: "Dormant" }]} />
          <SearchBox placeholder="Name, email, @handle, phone" />
        </div>
        <div role="group" aria-label="More filters" className="mb-4 grid grid-flow-row-dense grid-cols-2 items-end gap-2.5 border-t border-border/60 pt-3 sm:flex sm:flex-wrap">
          <FilterSelect fill param="plan" label="Plan" current={plan} options={PLANS} />
          <FilterSelect fill param="sort" label="Sort" current={sort} options={SORTS} />
          <MoreFilters wide={narrowing + (sort ? 1 : 0) === 0} active={[joined, platform, tag].filter(Boolean).length}>
            <FilterSelect fill param="joined" label="Joined" current={joined} options={JOINED} />
            <FilterSelect fill param="platform" label="Connected" current={platform} options={PLATS} />
            <FilterSelect fill param="tag" label="Who" current={tag} options={TAGS} />
          </MoreFilters>
          {/* R1378: on phones "More filters" and "Clear all" are equal halves; alone, "More filters" spans the row. */}
          {narrowing + (sort ? 1 : 0) > 0 && (
            <Button asChild variant="outline" className="w-full sm:w-auto">
              <Link href="/admin/users" scroll={false}>Clear all</Link>
            </Button>
          )}
        </div>
        <DataSwap k={[q, f, plan, joined, platform, tag, sort, page].join("|")}>
        {rows.length === 0 ? (
          <Empty title={q ? `No one matches "${q}"` : narrowing ? "No one matches these filters" : "No users yet"} body={q || narrowing ? "Loosen a filter, or try part of an email, a first name, an @handle or a phone number." : "Sign-ups appear here as soon as someone creates an account."} />
        ) : (
          <Table label="Customers" head={["User", "Plan", "Total paid", "Setup", "Connected", "AI this month", "Last seen", "Location", "Joined", "Posts", "Tickets"]}>
            {rows.map((u) => {
              const s = u.subscriptions[0];
              const live = [...new Set(u.socialAccounts.filter((a) => a.status === "connected").map((a) => a.platform))].filter((p): p is Platform => p in PLATFORM_META);
              const flags = rowFlags({ suspendedAt: u.suspendedAt, reconnect: u.socialAccounts.filter((a) => a.status === "needs_reconnect").length, failedPayAt: failed.get(u.id) ?? null, proven: proven(u) });
              const ways = signInWays(u);
              const money = paid.get(u.id) ?? [];
              const st = setup.get(u.id);
              return (
                <tr key={u.id}>
                  <td>
                    <span className="block font-medium">
                      <Link prefetch={false} href={`/admin/users/${u.id}`} className="rounded-sm underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:underline">{u.name || u.email.split("@")[0]}</Link>
                      {u.email.endsWith(SAMPLE_DOMAIN) && <Pill className="ml-2" tone="info">sample</Pill>}
                      {u.foundingNo && <Pill className="ml-2" tone="lime">founding #{u.foundingNo}</Pill>}
                      {u.totpEnabledAt && <Pill className="ml-2">2-step</Pill>}
                    </span>
                    <span className="block text-[12px] text-muted-foreground">{u.email}</span>
                    {flags.length > 0 && (
                      <span className="mt-1.5 flex flex-wrap gap-1.5">
                        {flags.map((x) => <Pill key={x.key} tone={x.tone}>{x.label}</Pill>)}
                      </span>
                    )}
                    <span className="mt-1 block text-[11.5px] text-muted-foreground">
                      Signs in with {ways.length ? ways.join(", ") : "Google or an email code"}
                      {u._count.pushDevices > 0 && " · has the app"}
                    </span>
                    {viewAs && <ViewAsButton userId={u.id} name={u.name} />}
                  </td>
                  <td>
                    {s ? (
                      <>
                        <span className="flex flex-wrap items-center gap-1.5"><Pill tone="lime">{s.plan.name}</Pill><span className="text-[12px] text-muted-foreground">{formatMoney(s.priceMinor, s.currency)}</span>{s.cancelAtPeriodEnd && <Pill tone="warn">cancelling</Pill>}</span>
                        <span className="mt-1 block whitespace-nowrap text-[11.5px] text-muted-foreground">{s.cancelAtPeriodEnd ? "Ends" : "Renews"} {fmtDate(s.currentPeriodEnd)}</span>
                      </>
                    ) : <span className="text-muted-foreground">Free</span>}
                  </td>
                  <td className="whitespace-nowrap">{money.length ? money.map((t) => formatMoney(t.minor, t.currency)).join(" + ") : <span className="text-muted-foreground">Nothing yet</span>}</td>
                  <td className="whitespace-nowrap">
                    {st?.view.finished ? <Pill tone="ok">Finished</Pill> : <span className={st?.started || st?.view.done ? "" : "text-muted-foreground"}>{setupLabel(st?.view, !!st?.started)}</span>}
                  </td>
                  <td>
                    {live.length ? (
                      <span className="flex flex-wrap items-center gap-1">
                        {live.map((p) => <PlatformOrb key={p} platform={p} size={20} />)}
                        <span className="sr-only">{live.map((p) => PLATFORM_META[p].name).join(", ")}</span>
                      </span>
                    ) : <span className="text-[12.5px] text-muted-foreground">Nothing</span>}
                  </td>
                  <td className="min-w-[11rem]"><AiCell row={ai.get(u.id)} userId={u.id} name={u.name} manage={manageAi} /></td>
                  <td className="whitespace-nowrap">
                    {ago(u.lastSeenAt ?? u.lastActiveAt)}
                    {(u.lastSeenAt ?? u.lastActiveAt) && <span className="block text-[11.5px] text-muted-foreground">{fmtStamp(u.lastSeenAt ?? u.lastActiveAt)}</span>}
                  </td>
                  <td className="min-w-[12rem]"><Place u={u} /></td>
                  <td className="whitespace-nowrap text-muted-foreground">{fmtDate(u.createdAt)}</td>
                  <td className="tabular">{u._count.posts}</td>
                  <td className="tabular">{u._count.tickets}</td>
                </tr>
              );
            })}
          </Table>
        )}
        <Pagination total={total} page={page} limit={PER} label="Customer list pages" />
        </DataSwap>
      </Panel>
    </>
  );
}

/** R1539: the list as a spreadsheet, with the filters on screen. A plain link, so the browser downloads it. */
function ExportLink({ href, narrowed }: { href: string; narrowed: boolean }) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={href} download>
        <Download className="h-4 w-4" aria-hidden />
        {narrowed ? "Export these" : "Export CSV"}
      </a>
    </Button>
  );
}

type AiRow = { monthUsed: number; total: number; monthLimit: number; grant: { features: unknown; expiresAt: Date | null } | null };

/** AI usage this month against the plan's monthly limit, and Unlimited AI Access with its expiry. */
function AiCell({ row, userId, name, manage }: { row: AiRow | undefined; userId: string; name: string; manage: boolean }) {
  if (!row) return <span className="text-[12.5px] text-muted-foreground">Unknown</span>;
  const all = row.grant?.features === "all";
  const near = !row.grant && row.monthLimit > 0 && row.monthUsed >= row.monthLimit * 0.8;
  return (
    <div className="flex flex-col items-start gap-1.5 text-[12.5px]">
      <span className="tabular-nums">
        {row.monthLimit > 0 ? `${row.monthUsed} of ${row.monthLimit}` : `${row.monthUsed}, no monthly limit`}
        {row.total > row.monthUsed && <span className="text-muted-foreground"> ({row.total} counted)</span>}
      </span>
      {row.grant ? (
        <Pill tone="ok">{all ? "Unlimited AI" : "Unlimited (some features)"}{row.grant.expiresAt ? `, to ${fmtDate(row.grant.expiresAt)}` : ", permanent"}</Pill>
      ) : near ? (
        <Pill tone="warn">Near limit</Pill>
      ) : null}
      <AiAccessButton userId={userId} name={name} canManage={manage} />
    </div>
  );
}

const fmtStamp = (d: Date | null) => (d ? d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) + " IST" : "");

type Loc = { timezone: string; locCountry: string | null; locRegion: string | null; locCity: string | null; locVia: string | null; locAt: Date | null };

/** Where the network says they are (1053): approximate, from the IP only, so it can be a VPN or a carrier hub. */
function Place({ u }: { u: Loc }) {
  const net = placeLabel({ country: u.locCountry, region: u.locRegion, city: u.locCity, via: u.locVia });
  const relayed = u.locVia === "tor" || looksRelayed(u.locCountry, u.timezone);
  if (!net) return <span className="text-[12.5px] text-muted-foreground">Unknown</span>;
  return (
    <div className="text-[12.5px] leading-snug">
      <span className="block" title="Estimated from the network address. Not an exact address.">
        <span aria-hidden>≈ </span>
        {net}
      </span>
      <span className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
        Approximate (network){u.locAt ? ` · ${ago(u.locAt)}` : ""}
        {relayed && <Pill tone="warn">{u.locVia === "tor" ? "Tor" : "possible VPN"}</Pill>}
      </span>
    </div>
  );
}
