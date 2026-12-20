/**
 * R1539: Admin, Users, the pure half (unit tested). The list's filter options, how the search box and the filters
 * become one Prisma `where`, the order, what a row flags, the ways someone can sign in, money totals, audit wording
 * and the CSV columns. The list page and the CSV export both read it, so a filtered list and its export always agree.
 */

export type Option = { value: string; label: string };

export const JOINED: Option[] = [
  { value: "", label: "Any time" },
  { value: "1", label: "Today" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

export const TAGS: Option[] = [
  { value: "", label: "Anyone" },
  { value: "reconnect", label: "Account needs reconnecting" },
  { value: "payfailed", label: "Payment failed (30 days)" },
  { value: "suspended", label: "On hold" },
  { value: "founding", label: "Founding members" },
  { value: "2fa", label: "Two-step sign-in on" },
  { value: "no2fa", label: "Two-step sign-in off" },
  { value: "verified", label: "Email proven" },
  { value: "unverified", label: "Email not proven" },
  { value: "noposts", label: "Never posted" },
  { value: "noaccounts", label: "Nothing connected" },
  { value: "referred", label: "Came from a referral" },
  { value: "aiunlimited", label: "Unlimited AI Access" },
  { value: "real", label: "Real people only" },
  { value: "sample", label: "Sample users only" },
];

export const SORTS: Option[] = [
  { value: "", label: "Newest first" },
  { value: "old", label: "Oldest first" },
  { value: "active", label: "Last active" },
  { value: "name", label: "Name, A to Z" },
  { value: "posts", label: "Most posts" },
];

export const STATUS = ["paying", "active", "dormant"] as const;

/** Only values from the given list get through: anything else reads as "no filter". */
export const pick = (v: string | undefined | null, list: { value: string }[]) => (v && list.some((o) => o.value === v) ? v : "");

export type UserFilters = { q: string; f: string; plan: string; joined: string; platform: string; tag: string; sort: string };

/** The URL's search params, cleaned against the option lists. */
export function readFilters(sp: Record<string, string | undefined>, plans: Option[], platforms: Option[]): UserFilters {
  return {
    q: (sp.q ?? "").trim().slice(0, 120),
    f: (STATUS as readonly string[]).includes(sp.f ?? "") ? sp.f! : "",
    plan: pick(sp.plan, plans),
    joined: pick(sp.joined, JOINED),
    platform: pick(sp.platform, platforms),
    tag: pick(sp.tag, TAGS),
    sort: pick(sp.sort, SORTS),
  };
}

/** How many filters narrow the list (sort only orders it). */
export const narrowingCount = (x: UserFilters) => [x.q, x.f, x.plan, x.joined, x.platform, x.tag].filter(Boolean).length;

/** The same filters as a query string, for the CSV link and "Back to the list". */
export function filterQuery(x: UserFilters): string {
  const p = new URLSearchParams();
  for (const k of ["q", "f", "plan", "joined", "platform", "tag", "sort"] as const) if (x[k]) p.set(k, x[k]);
  const s = p.toString();
  return s ? `?${s}` : "";
}

const CUID = /^c[a-z0-9]{20,32}$/;

/**
 * The search box: name and email as before, plus an @handle, a phone number (any spacing, with or without +)
 * and an exact account id, so links that carry an id (the fair-use alert) find the person.
 */
export function searchClause(raw: string, ci: object = {}): { OR: object[] } | null {
  const q = raw.trim().slice(0, 120);
  if (!q) return null;
  const or: object[] = [{ name: { contains: q, ...ci } }, { email: { contains: q, ...ci } }];
  const handle = q.replace(/^@/, "").toLowerCase();
  if (/^[a-z0-9._]{2,30}$/.test(handle)) or.push({ handle: { contains: handle } });
  const digits = q.replace(/[\s().-]/g, "");
  if (/^\+?\d{5,15}$/.test(digits)) or.push({ phone: { contains: digits.replace(/^\+/, "") } });
  if (CUID.test(q)) or.push({ id: q });
  return { OR: or };
}

/** Every filter is its own AND clause, so two that both need an OR (search + dormant) never overwrite each other. */
export function buildWhere(x: UserFilters, o: { ci?: object; now: number; sampleDomain: string; payFailedIds?: string[] }): object {
  const since7 = new Date(o.now - 7 * 864e5);
  const and: object[] = [];
  const s = searchClause(x.q, o.ci);
  if (s) and.push(s);
  if (x.f === "paying") and.push({ subscriptions: { some: { status: "active" } } });
  if (x.f === "active") and.push({ lastActiveAt: { gte: since7 } });
  if (x.f === "dormant") and.push({ OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: since7 } }] });
  if (x.plan === "free") and.push({ subscriptions: { none: { status: "active" } } });
  else if (x.plan) and.push({ subscriptions: { some: { status: "active", plan: { slug: x.plan } } } });
  if (x.joined) and.push({ createdAt: { gte: new Date(o.now - Number(x.joined) * 864e5) } });
  if (x.platform) and.push({ socialAccounts: { some: { platform: x.platform, status: "connected" } } });
  const t = x.tag;
  if (t === "reconnect") and.push({ socialAccounts: { some: { status: "needs_reconnect" } } });
  // Open failures only (no successful payment since), worked out by the server half; without them, any failure in 30 days.
  if (t === "payfailed") and.push(o.payFailedIds ? { id: { in: o.payFailedIds } } : { payments: { some: { status: "failed", createdAt: { gte: new Date(o.now - 30 * 864e5) } } } });
  if (t === "suspended") and.push({ suspendedAt: { not: null } });
  if (t === "founding") and.push({ foundingNo: { not: null } });
  if (t === "2fa") and.push({ totpEnabledAt: { not: null } });
  if (t === "no2fa") and.push({ totpEnabledAt: null });
  if (t === "verified") and.push({ emailVerifiedAt: { not: null } });
  if (t === "unverified") and.push({ emailVerifiedAt: null });
  if (t === "noposts") and.push({ posts: { none: {} } });
  if (t === "noaccounts") and.push({ socialAccounts: { none: { status: "connected" } } });
  if (t === "referred") and.push({ referredById: { not: null } });
  if (t === "aiunlimited") and.push({ aiEntitlements: { some: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(o.now) } }] } } });
  if (t === "real") and.push({ NOT: { email: { endsWith: o.sampleDomain } } });
  if (t === "sample") and.push({ email: { endsWith: o.sampleDomain } });
  return and.length ? { AND: and } : {};
}

export function orderFor(sort: string) {
  return sort === "old" ? [{ createdAt: "asc" as const }]
    : sort === "active" ? [{ lastActiveAt: { sort: "desc" as const, nulls: "last" as const } }, { createdAt: "desc" as const }]
    : sort === "name" ? [{ name: "asc" as const }]
    : sort === "posts" ? [{ posts: { _count: "desc" as const } }, { createdAt: "desc" as const }]
    : [{ createdAt: "desc" as const }];
}

/** Proven = the exact address on the account was proven (a changed email is unproven again). Same rule as lib/founding.ts. */
export const proven = (u: { email: string; emailVerifiedAt: Date | null; emailVerifiedFor: string | null }) =>
  !!u.emailVerifiedAt && (u.emailVerifiedFor ?? "").toLowerCase() === u.email.toLowerCase();

export type Flag = { key: "hold" | "reconnect" | "payfailed" | "unproven"; label: string; tone: "bad" | "warn" | "muted" };

/** What needs someone's attention on this account, most urgent first. Only facts from the database. */
export function rowFlags(x: { suspendedAt: Date | null; reconnect: number; failedPayAt: Date | null; proven: boolean }): Flag[] {
  const out: Flag[] = [];
  if (x.suspendedAt) out.push({ key: "hold", label: "On hold", tone: "bad" });
  if (x.reconnect > 0) out.push({ key: "reconnect", label: x.reconnect === 1 ? "1 account to reconnect" : `${x.reconnect} accounts to reconnect`, tone: "warn" });
  if (x.failedPayAt) out.push({ key: "payfailed", label: "Payment failed", tone: "warn" });
  if (!x.proven) out.push({ key: "unproven", label: "Email not proven", tone: "muted" });
  return out;
}

/** The sign-in methods linked to the account. Google and emailed codes work for any address, so they are not listed. */
export function signInWays(u: { passwordHash?: string | null; authId?: string | null; appleSub?: string | null; phoneVerifiedAt?: Date | null }): string[] {
  const out: string[] = [];
  if (u.passwordHash || u.authId) out.push("Password");
  if (u.appleSub) out.push("Apple");
  if (u.phoneVerifiedAt) out.push("WhatsApp");
  return out;
}

/** Succeeded payments summed per currency (refunds are their own status, so they are already left out). */
export function totals(rows: { currency: string; minor: number }[]): { currency: string; minor: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.currency, (m.get(r.currency) ?? 0) + r.minor);
  return [...m].map(([currency, minor]) => ({ currency, minor })).sort((a, b) => b.minor - a.minor);
}

/** "Finished", "Not started" or "3 of 6", from the merged onboarding view. */
export function setupLabel(v: { done: number; total: number; finished: boolean } | null | undefined, started: boolean): string {
  if (!v) return "Unknown";
  if (v.finished) return "Finished";
  if (!started && v.done === 0) return "Not started";
  return `${v.done} of ${v.total}`;
}

const AUDIT: Record<string, string> = {
  "account.suspend": "Put on hold",
  "account.restore": "Restored from hold",
  "account.2fa_reset": "Two-step sign-in reset",
  "account.sign_out_all": "Signed out of every device",
  "account.confirm_link": "Email confirm link sent",
  "account.note_delete": "Note deleted",
  "user.viewas": "Opened View as",
  "user.viewas.end": "Closed View as",
  "grant.create": "Plan granted",
  "grant.extend": "Grant extended",
  "grant.change": "Grant changed",
  "grant.revoke": "Grant revoked",
  "grant.activate": "Grant started",
  "grant.expire": "Grant ended",
  "referral.reward": "Referral reward given",
  "referral.revoke": "Referral reward taken back",
  "ai.grant": "Unlimited AI given",
  "ai.change": "AI access changed",
  "ai.revoke": "AI access removed",
};

export const auditLabel = (action: string) => AUDIT[action] ?? action.replace(/[._]+/g, " ");

export const CSV_HEAD = [
  "name", "email", "plan", "price", "currency", "renews_or_ends", "cancelling", "total_paid", "joined", "last_seen", "country", "city",
  "setup", "connected", "needs_reconnect", "posts", "tickets", "founding_no", "two_step", "email_proven", "on_hold", "signup_source",
];

export type CsvInput = {
  name: string; email: string; plan: string | null; priceMinor: number | null; currency: string | null; periodEnd: Date | null; cancelling: boolean;
  paid: string; createdAt: Date; seenAt: Date | null; country: string | null; city: string | null; setup: string; platforms: string[]; reconnect: number;
  posts: number; tickets: number; foundingNo: number | null; twoStep: boolean; proven: boolean; onHold: boolean; source: string | null;
};

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

/** Prices go out in major units ("499.00") so a spreadsheet can add them; dates are UTC days. */
export function csvRow(r: CsvInput): (string | number)[] {
  return [
    r.name, r.email, r.plan ?? "Free", r.priceMinor == null ? "" : (r.priceMinor / 100).toFixed(2), r.currency ?? "", day(r.periodEnd), r.cancelling ? "yes" : "",
    r.paid, day(r.createdAt), day(r.seenAt), r.country ?? "", r.city ?? "", r.setup, r.platforms.join(" "), r.reconnect || "",
    r.posts, r.tickets, r.foundingNo ?? "", r.twoStep ? "yes" : "", r.proven ? "yes" : "", r.onHold ? "yes" : "", r.source ?? "",
  ];
}

export const NOTE_MAX = 2000;
