import { db } from "@/lib/db";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { audit } from "@/lib/billing/access";
import { listOptions, listWhere, paidFor, setupFor } from "@/lib/admin/customers";
import { CSV_HEAD, csvRow, filterQuery, orderFor, proven, readFilters, setupLabel } from "@/lib/admin/customers-core";
import { toCsv } from "@/lib/growth/core";

export const dynamic = "force-dynamic";

const MAX = 5000;

/** R1539: the customer list as a CSV, with exactly the filters and order on screen. The export is logged. */
export const GET = adminRoute(
  "users",
  async (req, { admin }) => {
    const { plans, platforms } = await listOptions();
    const x = readFilters(Object.fromEntries(req.nextUrl.searchParams), plans, platforms);
    const where = await listWhere(x);
    const rows = await db.user.findMany({
      where,
      orderBy: orderFor(x.sort),
      take: MAX,
      select: {
        id: true, name: true, email: true, createdAt: true, lastActiveAt: true, lastSeenAt: true, foundingNo: true, totpEnabledAt: true, suspendedAt: true,
        emailVerifiedAt: true, emailVerifiedFor: true, locCountry: true, locCity: true, signupSource: true,
        subscriptions: { where: { status: "active" }, take: 1, select: { priceMinor: true, currency: true, cancelAtPeriodEnd: true, currentPeriodEnd: true, plan: { select: { name: true } } } },
        socialAccounts: { where: { status: { in: ["connected", "needs_reconnect"] } }, select: { platform: true, status: true } },
        _count: { select: { tickets: true, posts: true } },
      },
    });
    const ids = rows.map((r) => r.id);
    const [setup, paid] = await Promise.all([setupFor(ids), paidFor(ids)]);
    const csv = toCsv(
      CSV_HEAD,
      rows.map((u) => {
        const s = u.subscriptions[0];
        const st = setup.get(u.id);
        return csvRow({
          name: u.name, email: u.email, plan: s?.plan.name ?? null, priceMinor: s?.priceMinor ?? null, currency: s?.currency ?? null, periodEnd: s?.currentPeriodEnd ?? null, cancelling: !!s?.cancelAtPeriodEnd,
          paid: (paid.get(u.id) ?? []).map((t) => `${t.currency} ${(t.minor / 100).toFixed(2)}`).join("; "),
          createdAt: u.createdAt, seenAt: u.lastSeenAt ?? u.lastActiveAt, country: u.locCountry, city: u.locCity,
          setup: setupLabel(st?.view, !!st?.started),
          platforms: [...new Set(u.socialAccounts.filter((a) => a.status === "connected").map((a) => a.platform))],
          reconnect: u.socialAccounts.filter((a) => a.status === "needs_reconnect").length,
          posts: u._count.posts, tickets: u._count.tickets, foundingNo: u.foundingNo, twoStep: !!u.totpEnabledAt, proven: proven(u), onHold: !!u.suspendedAt, source: u.signupSource,
        });
      }),
    );
    const scope = filterQuery(x) || "everyone";
    await audit({ actor: { login: admin.login, role: admin.role }, action: "users.export", targetType: "user", targetId: null, email: null, after: { rows: rows.length }, note: scope.slice(0, 300) });
    await adminEvent("users", `${admin.name} exported ${rows.length} customers`, scope === "everyone" ? "Everyone" : `Filtered: ${scope.slice(1, 200)}`, "/admin/users");
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="outlly-customers-${new Date().toISOString().slice(0, 10)}.csv"`,
        "cache-control": "no-store",
      },
    });
  },
  [10, 60_000],
);
