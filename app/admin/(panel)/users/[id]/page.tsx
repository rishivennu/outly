import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CreditCard, History, LifeBuoy, Link2, ListChecks, Mail, MessageSquare, PenLine, Smartphone, StickyNote, User, Users } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { customerDetail, mayRun, type CustomerDetail } from "@/lib/admin/customers";
import { auditLabel, rowFlags, setupLabel } from "@/lib/admin/customers-core";
import { formatMoney } from "@/lib/billing/money";
import { SAMPLE_DOMAIN } from "@/lib/admin/sample";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { placeLabel } from "@/lib/geo";
import { fmtHandle } from "@/lib/handle";
import { can } from "@/lib/admin/perms";
import { canViewAs } from "@/lib/view-as-core";
import { adminHost } from "@/lib/hosts";
import { Pill, StatusBadge, Table, ago, fmtDate } from "@/components/admin/ui";
import { Avatar, Panel } from "@/components/admin/users/CustomerOverview";
import { FoldAll } from "@/components/admin/users/Fold";
import { StoragePanel } from "@/components/admin/users/StoragePanel";
import { CustomerActions } from "@/components/admin/users/CustomerActions";
import { CustomerNotes } from "@/components/admin/users/CustomerNotes";
import { ViewAsButton } from "@/components/admin/users/ViewAsButton";
import { AiAccessButton } from "@/components/admin/AiAccessPanel";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { Button } from "@/components/ui/button";

/**
 * R1539: one customer on one page. Who they are, what they pay and have paid, what they connected and posted,
 * how far the guided setup got, their tickets, devices and referrals, the team's notes and the support fixes.
 * Everything is read from the database for this request; nothing is estimated. Dates are in IST (fmtDate).
 */

export const metadata = { title: "Customer" };
export const dynamic = "force-dynamic";

const SOURCE: Record<string, string> = { paid: "paid plan", gift: "gift subscription", referral: "referral reward", admin: "grant from the team", free: "the Free floor" };
const POST_STATS: { key: string[]; label: string }[] = [
  { key: ["scheduled"], label: "Scheduled" },
  { key: ["published", "partial"], label: "Published" },
  { key: ["failed"], label: "Failed" },
  { key: ["draft"], label: "Drafts" },
];
const linkCls = "rounded-sm underline decoration-foreground/30 underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:decoration-foreground";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const known = (p: string): p is Platform => p in PLATFORM_META;

export default async function CustomerPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const admin = await requireAdmin("users");
  if (!id || id.length > 64) notFound();
  const now = new Date();
  const c = await customerDetail(id, now);
  if (!c) notFound();
  const u = c.user;
  const shown = u.name || u.email.split("@")[0];
  const viewAs = canViewAs(admin.role) && !adminHost({ ADMIN_HOST: process.env.ADMIN_HOST, APP_URL: process.env.APP_URL });
  const flags = rowFlags({ suspendedAt: u.suspendedAt, reconnect: c.accounts.filter((a) => a.status === "needs_reconnect").length, failedPayAt: c.openFail, proven: u.proven });

  return (
    <>
      <nav aria-label="Back" className="mb-3">
        <Link href="/admin/users" className="inline-flex min-h-11 items-center gap-2 rounded-full pr-3 text-[13.5px] font-medium text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> All customers
        </Link>
      </nav>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar person={u} size="lg" />
          <div className="min-w-0">
            <p className="eyebrow mb-1.5 text-[11px] pwa:hidden">Run · Users · Customer</p>
            <h1 className="text-[26px] font-[650] leading-[1.2] [overflow-wrap:anywhere] lg:text-[28px]">{shown}</h1>
            <p className="mt-1 text-[13.5px] text-muted-foreground [overflow-wrap:anywhere]">{u.email}</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <Pill tone={c.active ? "lime" : "muted"}>{c.access?.plan ?? (c.active ? c.active.plan.name : "Free")}</Pill>
              {u.email.endsWith(SAMPLE_DOMAIN) && <Pill tone="info">sample</Pill>}
              {u.foundingNo && <Pill tone="lime">founding #{u.foundingNo}</Pill>}
              {u.totpEnabledAt && <Pill>2-step</Pill>}
              {flags.map((x) => <Pill key={x.key} tone={x.tone}>{x.label}</Pill>)}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FoldAll />
          <Button asChild variant="outline" size="sm">
            <a href={`mailto:${u.email}`}><Mail className="h-4 w-4" aria-hidden /> Email</a>
          </Button>
          <AiAccessButton userId={u.id} name={shown} canManage={can(admin.role, "plans")} label="AI access" />
          {viewAs && <span className="flex [&>button]:mt-0"><ViewAsButton userId={u.id} name={shown} /></span>}
        </div>
      </header>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Billing c={c} />
          <PostsAndAccounts c={c} />
          <Setup c={c} />
          <Tickets c={c} />
          <Trail c={c} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Details c={c} />
          <Panel id="cu-support" icon={LifeBuoy} title="Support" hint="Every fix asks first and goes in the history">
            <CustomerActions
              userId={u.id}
              name={shown}
              email={u.email}
              suspendedAt={u.suspendedAt ? u.suspendedAt.toISOString() : null}
              twoStep={!!u.totpEnabledAt}
              proven={u.proven}
              sessions={c.sessions.length}
              canSecure={mayRun(admin.role, "sign_out")}
              canDelete={admin.role === "super"}
            />
          </Panel>
          <Panel id="cu-notes" icon={StickyNote} title="Team notes" hint="Only admins see these, never the customer">
            <CustomerNotes userId={u.id} initial={c.notes.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() }))} me={admin.id} superAdmin={admin.role === "super"} />
          </Panel>
          <Devices c={c} />
          <Referrals c={c} />
          <StoragePanel userId={u.id} />
        </div>
      </div>
    </>
  );
}

function Rows({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="divide-y divide-[hsl(var(--cx-edge))]">
      {rows.map(([k, v]) => (
        <div key={k} className="grid gap-0.5 py-2.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
          <dt className="text-[12px] text-muted-foreground sm:pt-px">{k}</dt>
          <dd className="text-[13.5px] font-medium [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const Muted = ({ children }: { children: React.ReactNode }) => <span className="font-normal text-muted-foreground">{children}</span>;
const Sub = ({ children }: { children: React.ReactNode }) => <h3 className="mb-2 mt-5 text-[13px] font-semibold text-muted-foreground">{children}</h3>;

function Details({ c }: { c: CustomerDetail }) {
  const u = c.user;
  const place = placeLabel({ country: u.locCountry, region: u.locRegion, city: u.locCity, via: u.locVia });
  const rows: [string, React.ReactNode][] = [
    ["Email", <>{u.email} {u.proven ? <Pill tone="ok">proven</Pill> : <Pill>not proven</Pill>}</>],
    ["Phone", u.phone ? <>{u.phone} {u.phoneVerifiedAt && <Muted>(WhatsApp, proven {fmtDate(u.phoneVerifiedAt)})</Muted>}</> : <Muted>Not added</Muted>],
    ["Handle", u.handle ? fmtHandle(u.handle) : <Muted>Not set</Muted>],
    ["Niche", u.niche?.trim() || <Muted>Not set</Muted>],
    ["Signs in with", u.signIn.length ? <>{u.signIn.join(", ")} <Muted>(Google and email codes work too)</Muted></> : "Google or an email code"],
    ["Two-step sign-in", u.totpEnabledAt ? `On since ${fmtDate(u.totpEnabledAt)}` : <Muted>Off</Muted>],
    ...(u.suspendedAt ? [["On hold", `Since ${fmtDate(u.suspendedAt, true)}`] as [string, React.ReactNode]] : []),
    ...(u.foundingNo ? [["Founding member", `#${u.foundingNo}${u.foundingAt ? `, since ${fmtDate(u.foundingAt)}` : ""}`] as [string, React.ReactNode]] : []),
    ["Location", place ? <>≈ {place} <Muted>(network, {ago(u.locAt)})</Muted></> : <Muted>Unknown</Muted>],
    ["Time zone", u.timezone],
    ["Came from", u.signupSource ?? <Muted>Unknown</Muted>],
    ["Joined", fmtDate(u.createdAt, true)],
    ["Last seen", ago(u.lastSeenAt ?? u.lastActiveAt)],
    ["Emails", u.weeklyReport ? "Weekly report on" : <Muted>Weekly report off</Muted>],
    ["Original videos", u.keepOriginals ? "Kept after posting" : <Muted>Go to Trash 7 days after posting</Muted>],
    ["Account id", <code className="font-mono text-[12px]">{u.id}</code>],
  ];
  return (
    <Panel id="cu-details" icon={User} title="Account" hint={`Joined ${ago(u.createdAt)}`}>
      <Rows rows={rows} />
    </Panel>
  );
}

function Billing({ c }: { c: CustomerDetail }) {
  const a = c.active;
  const past = c.subs.filter((s) => s.id !== a?.id);
  const rows: [string, React.ReactNode][] = [
    ["Access now", c.access ? <>{c.access.plan} <Muted>from {SOURCE[c.access.source] ?? c.access.source}{c.access.endsAt ? `, to ${fmtDate(c.access.endsAt)}` : ""}</Muted></> : <Muted>Unknown</Muted>],
    [
      "Subscription",
      a ? (
        <>
          {a.plan.name}, {formatMoney(a.priceMinor, a.currency)} a {a.interval === "year" ? "year" : "month"} <Muted>via {a.provider}</Muted>
          <span className="mt-1 flex flex-wrap gap-1.5">
            <Pill tone={a.cancelAtPeriodEnd ? "warn" : "ok"}>{a.cancelAtPeriodEnd ? `Ends ${fmtDate(a.currentPeriodEnd)}` : `${a.autoRenew ? "Renews by itself" : "Renews"} ${fmtDate(a.currentPeriodEnd)}`}</Pill>
            {a.pausedUntil && a.pausedUntil > new Date() && <Pill tone="warn">Paused to {fmtDate(a.pausedUntil)}</Pill>}
            {a.sample && <Pill tone="info">sample</Pill>}
          </span>
        </>
      ) : <Muted>None active</Muted>,
    ],
    ["Total paid", c.paid.length ? <>{c.paid.map((t) => formatMoney(t.minor, t.currency)).join(" + ")} <Muted>over {plural(c.paidCount, "payment")}</Muted></> : <Muted>Nothing yet</Muted>],
    ...(c.refunds ? [["Refunded", plural(c.refunds, "payment")] as [string, React.ReactNode]] : []),
    ...(c.openFail ? [["Payment failed", <Pill tone="warn">{fmtDate(c.openFail, true)}, nothing went through since</Pill>] as [string, React.ReactNode]] : []),
  ];
  return (
    <Panel id="cu-billing" icon={CreditCard} title="Plan and billing" hint={a ? `${a.plan.name} plan` : "Free plan"}>
      <Rows rows={rows} />
      {c.payments.length > 0 && (
        <>
          <Sub>Payments</Sub>
          <Table label="Payments" head={["When", "Amount", "Status", "For", "Via"]}>
            {c.payments.slice(0, 10).map((p) => (
              <tr key={p.id}>
                <td className="whitespace-nowrap">{fmtDate(p.createdAt, true)}</td>
                <td className="whitespace-nowrap">{formatMoney(p.amountMinor, p.currency)}</td>
                <td>
                  <StatusBadge status={p.status} size="sm" />
                  {p.failureReason && <span className="mt-1 block max-w-[16rem] text-[11.5px] text-muted-foreground">{p.failureReason}</span>}
                </td>
                <td>{p.purpose}{p.purpose !== "topup" ? `, ${p.interval}` : ""}</td>
                <td className="text-muted-foreground">{p.provider}</td>
              </tr>
            ))}
          </Table>
          <p className="mt-3 text-[12.5px]"><Link className={linkCls} href={`/admin/payments?q=${encodeURIComponent(c.user.email)}`}>All their payments and invoices</Link></p>
        </>
      )}
      {past.length > 0 && (
        <>
          <Sub>Earlier subscriptions</Sub>
          <ul className="divide-y divide-[hsl(var(--cx-edge))] text-[13px]">
            {past.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                <span className="font-medium">{s.plan.name}</span>
                <StatusBadge status={s.status} size="sm" />
                <Muted>{fmtDate(s.createdAt)} to {fmtDate(s.canceledAt ?? s.currentPeriodEnd)}{s.endReason ? `, ${s.endReason.replace(/_/g, " ")}` : ""}</Muted>
              </li>
            ))}
          </ul>
        </>
      )}
      {c.grants.length > 0 && (
        <>
          <Sub>Plan grants</Sub>
          <ul className="divide-y divide-[hsl(var(--cx-edge))] text-[13px]">
            {c.grants.map((g) => (
              <li key={g.id} className="py-2">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{g.plan.name}</span>
                  <StatusBadge status={g.revokedAt ? "revoked" : g.status} size="sm" />
                  <Muted>{g.source === "referral" ? "referral reward" : `by ${g.grantedBy ?? "the team"}`}, {fmtDate(g.startsAt)} to {fmtDate(g.endsAt)}</Muted>
                </span>
                {g.note && <span className="mt-0.5 block text-[12px] text-muted-foreground">{g.note}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

function PostsAndAccounts({ c }: { c: CustomerDetail }) {
  const n = (keys: string[]) => keys.reduce((s, k) => s + (c.posts.counts[k] ?? 0), 0);
  return (
    <Panel id="cu-posts" icon={PenLine} title="Posts and accounts" hint={`${plural(c.posts.total, "post")}, ${plural(c.accounts.length, "account")} linked`}>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {POST_STATS.map((s) => (
          <li key={s.label} className="rounded-2xl bg-secondary/60 px-3.5 py-3">
            <span className="block text-[20px] font-semibold leading-tight tabular-nums">{n(s.key)}</span>
            <span className="text-[12px] text-muted-foreground">{s.label}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3">
        <Rows
          rows={[
            ["Next post", c.posts.next ? fmtDate(c.posts.next, true) : <Muted>Nothing booked</Muted>],
            ["Last published", c.posts.last ? ago(c.posts.last) : <Muted>Never</Muted>],
            ["Media library", plural(c.mediaCount, "file")],
          ]}
        />
      </div>
      {c.posts.failed.length > 0 && (
        <>
          <Sub>Failed in the last 30 days</Sub>
          <ul className="space-y-2 text-[13px]">
            {c.posts.failed.map((t) => (
              <li key={t.id} className="flex items-start gap-2.5">
                {known(t.platform) ? <PlatformOrb platform={t.platform} size={22} /> : <span className="size-[22px]" aria-hidden />}
                <span className="min-w-0">
                  <span className="block [overflow-wrap:anywhere]">{t.errorMessage || t.errorCode || "No reason given"}</span>
                  <span className="text-[11.5px] text-muted-foreground">{known(t.platform) ? PLATFORM_META[t.platform].name : t.platform}, {ago(t.updatedAt)}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <Sub>Connected accounts</Sub>
      {c.accounts.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Nothing connected yet.</p>
      ) : (
        <ul className="divide-y divide-[hsl(var(--cx-edge))]">
          {c.accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-2.5">
              {known(a.platform) ? <PlatformOrb platform={a.platform} size={28} /> : <Link2 className="size-5 text-muted-foreground" aria-hidden />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{a.displayName || a.username || (known(a.platform) ? PLATFORM_META[a.platform].name : a.platform)}</span>
                <span className="block truncate text-[11.5px] text-muted-foreground">
                  {known(a.platform) ? PLATFORM_META[a.platform].name : a.platform}{a.username ? ` · ${fmtHandle(a.username)}` : ""} · since {fmtDate(a.createdAt)}
                </span>
              </span>
              <span className="flex shrink-0 flex-wrap justify-end gap-1.5">
                {a.practice && <Pill tone="info">practice</Pill>}
                <Pill tone={a.status === "connected" ? "ok" : a.status === "needs_reconnect" ? "warn" : "muted"}>{a.status === "connected" ? "Connected" : a.status === "needs_reconnect" ? "Needs reconnecting" : a.status.replace(/_/g, " ")}</Pill>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Setup({ c }: { c: CustomerDetail }) {
  const s = c.setup;
  return (
    <Panel id="cu-setup" icon={ListChecks} title="Guided setup" hint={setupLabel(s?.view, !!s?.started)} phoneClosed>
      {!s ? (
        <p className="text-[13px] text-muted-foreground">Couldn&apos;t read their setup.</p>
      ) : (
        <>
          {!s.started && <p className="mb-3 text-[13px] text-muted-foreground">They haven&apos;t opened the guided setup. Steps marked done come from what their account already shows.</p>}
          {s.view.finishedAt && <p className="mb-3 text-[13px] text-muted-foreground">Finished on {fmtDate(s.view.finishedAt)}.</p>}
          <ol className="divide-y divide-[hsl(var(--cx-edge))]">
            {s.view.steps.map((st, i) => (
              <li key={st.id} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-[12px] font-semibold tabular-nums">{i + 1}</span>
                <span className="min-w-0 flex-1">{st.title}</span>
                {st.status === "done" ? <Pill tone="ok">{st.auto ? "Done (seen in their data)" : "Done"}</Pill> : st.status === "skipped" ? <Pill>Skipped</Pill> : <Muted>Not yet</Muted>}
              </li>
            ))}
          </ol>
        </>
      )}
    </Panel>
  );
}

function Tickets({ c }: { c: CustomerDetail }) {
  return (
    <Panel id="cu-tickets" icon={MessageSquare} title="Tickets" hint={c.tickets.length ? plural(c.tickets.length, "ticket") : "None"} phoneClosed>
      {c.tickets.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">They haven&apos;t asked for help.</p>
      ) : (
        <ul className="divide-y divide-[hsl(var(--cx-edge))]">
          {c.tickets.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <span className="min-w-0">
                <Link href={`/admin/tickets/${t.id}`} className={`block text-[13.5px] font-medium ${linkCls}`}>{t.subject}</Link>
                <span className="text-[11.5px] text-muted-foreground">{t.ref} · opened {fmtDate(t.createdAt)} · updated {ago(t.updatedAt)}</span>
              </span>
              <span className="flex gap-1.5">
                {t.priority !== "normal" && <StatusBadge status={t.priority} size="sm" />}
                <StatusBadge status={t.status} size="sm" />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Devices({ c }: { c: CustomerDetail }) {
  return (
    <Panel id="cu-devices" icon={Smartphone} title="Devices and sessions" hint={`${plural(c.sessions.length, "session")} signed in`} phoneClosed>
      {c.sessions.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Not signed in anywhere right now.</p>
      ) : (
        <ul className="divide-y divide-[hsl(var(--cx-edge))]">
          {c.sessions.map((s) => (
            <li key={s.id} className="py-2.5 text-[13px]">
              <span className="flex flex-wrap items-center gap-1.5 font-medium">{s.label}{s.app && <Pill tone="info">app</Pill>}</span>
              <span className="text-[11.5px] text-muted-foreground">{s.place ? `≈ ${s.place} · ` : ""}active {ago(s.lastSeenAt)} · since {fmtDate(s.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
      <Rows
        rows={[
          ["Outlly app", c.devices.length ? c.devices.map((d) => `${d.platform === "ios" ? "iPhone" : d.platform === "android" ? "Android" : d.platform}, seen ${ago(d.lastSeenAt)}`).join("; ") : <Muted>No app notifications set up</Muted>],
          ["Remembered devices", c.trusted ? `${plural(c.trusted, "device")} skip two-step` : <Muted>None</Muted>],
        ]}
      />
    </Panel>
  );
}

function Referrals({ c }: { c: CustomerDetail }) {
  const made = Object.entries(c.referrals).filter(([, n]) => n > 0);
  return (
    <Panel id="cu-referrals" icon={Users} title="Referrals and team" phoneClosed>
      <Rows
        rows={[
          ["Invited by", c.referrer ? <Link className={linkCls} href={`/admin/users/${c.referrer.id}`}>{c.referrer.name || c.referrer.email}</Link> : <Muted>Nobody</Muted>],
          ["Their invite code", c.user.referralCode ?? <Muted>None yet</Muted>],
          ["People they invited", made.length ? made.map(([s, n]) => `${n} ${s}`).join(", ") : <Muted>None</Muted>],
          ["Their team", c.seats ? plural(c.seats, "teammate") : <Muted>Works alone</Muted>],
          [
            "Member of",
            c.team.length ? (
              <span className="flex flex-col gap-0.5">
                {c.team.map((t) => <span key={t.owner.id}><Link className={linkCls} href={`/admin/users/${t.owner.id}`}>{t.owner.name}</Link> <Muted>({t.role})</Muted></span>)}
              </span>
            ) : <Muted>No other workspace</Muted>,
          ],
        ]}
      />
    </Panel>
  );
}

function Trail({ c }: { c: CustomerDetail }) {
  return (
    <Panel id="cu-history" icon={History} title="History" hint="What the team and the system did on this account" phoneClosed>
      {c.history.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Nothing recorded yet.</p>
      ) : (
        <ol className="divide-y divide-[hsl(var(--cx-edge))]">
          {c.history.map((h) => (
            <li key={h.id} className="py-2.5 text-[13px]">
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-medium">{auditLabel(h.action)}</span>
                <span className="text-[11.5px] text-muted-foreground">{fmtDate(h.createdAt, true)}</span>
              </span>
              <span className="block text-[12px] text-muted-foreground">by {h.actor}{h.actorRole ? ` (${h.actorRole})` : ""}</span>
              {h.note && <span className="mt-0.5 block text-[12.5px] [overflow-wrap:anywhere]">{h.note}</span>}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
