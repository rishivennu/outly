/**
 * R1558: the Calendar's search and filters as the address bar and /api/calendar carry them, plus the small pure
 * rules the new views share (hour placement, the default view, the "No caption" marker). Client-safe: the page,
 * the route and the browser read the same params the same way.
 */
import { PLATFORMS, PLATFORM_META, type Platform } from "@/lib/domain";
import { MEDIA_Q_MAX } from "@/lib/media/library-core";
import { fromTzParts, partsInTz } from "@/lib/client/tz";
import { ALL_PROFILES, PICK_MAX } from "@/lib/accounts-bar-core";
import { isView, placedAt, type CalView } from "./range";

export const CAL_Q_MAX = MEDIA_Q_MAX;
export const SEARCH_PAGE = 50;
export const BATCHES_MAX = 50;
export const BATCH_ID = /^[A-Za-z0-9_-]{8,40}$/;
export const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** R1603: `account` may carry up to ACCOUNTS_MAX ids, comma separated (one id stays valid). R1624: as many as the profiles bar can pick. */
export const ACCOUNTS_MAX = PICK_MAX;
export const ACCOUNT_LIST = /^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,99}$/;
export const accountIdsOf = (account: string | null | undefined): string[] => (account ? [...new Set(account.split(",").filter((s) => ACCOUNT_ID.test(s)))].slice(0, ACCOUNTS_MAX) : []);
export const accountParam = (ids: readonly string[]): string | null => {
  const clean = [...new Set(ids.filter((s) => ACCOUNT_ID.test(s)))].slice(0, ACCOUNTS_MAX);
  return clean.length ? clean.join(",") : null;
};

/** Post.status values, plus "attention": failed, partly published, or booked with no caption anywhere. */
export const CAL_STATUSES = ["scheduled", "draft", "publishing", "published", "partial", "failed", "attention"] as const;
export type CalStatus = (typeof CAL_STATUSES)[number];
export const CAL_STATUS_LABEL: Record<CalStatus, string> = {
  scheduled: "Scheduled",
  draft: "Draft",
  publishing: "Publishing",
  published: "Published",
  partial: "Partly published",
  failed: "Failed",
  attention: "Needs attention",
};
export const isCalStatus = (v: unknown): v is CalStatus => typeof v === "string" && (CAL_STATUSES as readonly string[]).includes(v);
const isPlatform = (v: unknown): v is Platform => typeof v === "string" && (PLATFORMS as readonly string[]).includes(v);

/** `every` (R1624, ?account=all): every profile was asked for, so the one picked on Home does not narrow the answer. */
export type CalFilters = { q: string; platform: Platform | null; account: string | null; batch: string | null; status: CalStatus | null; every?: true };
export const FILTER_KEYS = ["q", "platform", "account", "batch", "status"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export const NO_FILTERS: CalFilters = { q: "", platform: null, account: null, batch: null, status: null };

type Source = URLSearchParams | Record<string, string | string[] | undefined>;
const one = (s: Source, k: string) => {
  const v = s instanceof URLSearchParams ? s.get(k) : s[k];
  return typeof v === "string" ? v : null;
};
export const cleanQ = (q: string | null | undefined) => (q ?? "").replace(/\s+/g, " ").trim().slice(0, CAL_Q_MAX);

/** From an address bar someone may have typed into: anything that isn't valid is dropped, never an error. */
export function parseFilters(s: Source): CalFilters {
  const platform = one(s, "platform");
  const account = one(s, "account");
  const batch = one(s, "batch");
  const status = one(s, "status");
  return {
    q: cleanQ(one(s, "q")),
    platform: isPlatform(platform) ? platform : null,
    account: account && account !== ALL_PROFILES && ACCOUNT_LIST.test(account) ? accountParam(accountIdsOf(account)) : null,
    batch: batch && BATCH_ID.test(batch) ? batch : null,
    status: isCalStatus(status) ? status : null,
    ...(account === ALL_PROFILES ? { every: true as const } : {}),
  };
}

export const hasFilters = (f: CalFilters) => FILTER_KEYS.some((k) => !!f[k]);
export const filterCount = (f: CalFilters) => FILTER_KEYS.filter((k) => k !== "q" && !!f[k]).length;
export const sameFilters = (a: CalFilters, b: CalFilters) => FILTER_KEYS.every((k) => (a[k] || null) === (b[k] || null));

/** "q=..&platform=.." in a fixed order (so one filter set is one cache key), empty when nothing is set. */
export function filterParams(f: CalFilters) {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (f[k]) p.set(k, f[k] as string);
  return p.toString();
}
export const withFilters = (url: string, f: CalFilters) => {
  const p = filterParams(f);
  return p ? `${url}${url.includes("?") ? "&" : "?"}${p}` : url;
};

/** R1624: how the Calendar page asks: its bar decides alone, so no pick is said as "all". */
export const askUrl = (url: string, f: CalFilters) => {
  const u = withFilters(url, f);
  return f.platform || f.account ? u : `${u}${u.includes("?") ? "&" : "?"}account=${ALL_PROFILES}`;
};
/** Only the profiles: what the summary counts and the batch list follow. */
export const pickOnly = (f: CalFilters): CalFilters => ({ ...NO_FILTERS, platform: f.platform, account: f.account, ...(f.every ? { every: true as const } : {}) });

export type FilterPill = { key: FilterKey; label: string };
export function filterPills(f: CalFilters, names: { account?: (id: string) => string | undefined; batch?: (id: string) => string | undefined } = {}): FilterPill[] {
  const out: FilterPill[] = [];
  if (f.q) out.push({ key: "q", label: `Search: ${f.q}` });
  if (f.platform) out.push({ key: "platform", label: PLATFORM_META[f.platform]?.name ?? f.platform });
  if (f.account) {
    const ids = accountIdsOf(f.account);
    out.push({ key: "account", label: ids.length > 1 ? `${ids.length} accounts` : `Account: ${names.account?.(f.account) ?? "selected account"}` });
  }
  if (f.batch) out.push({ key: "batch", label: `Batch: ${names.batch?.(f.batch) ?? "selected batch"}` });
  if (f.status) out.push({ key: "status", label: CAL_STATUS_LABEL[f.status] });
  return out;
}

type Captioned = { status: string; targets: { caption?: string | null; description?: string | null }[] };
/** Booked to go out with no words on any destination. */
export const captionless = (p: Captioned) => p.status === "scheduled" && p.targets.every((t) => !t.caption?.trim() && !t.description?.trim());

export type CalSummary = { upcoming: number; today: number; week: number; attention: number };
export type CalBatch = { id: string; name: string; count: number; first: string | null; last: string | null };

/** A phone starts on what's coming up, anything wider on the week, unless the person picked a view before. */
export const PHONE_MAX = 767.98;
export function defaultView(width: number, saved: unknown): CalView {
  if (isView(saved)) return saved;
  return width > 0 && width <= PHONE_MAX ? "upcoming" : "week";
}

export const HOURS = Array.from({ length: 24 }, (_, i) => i);
type Placed = { scheduledAt: string | null; publishedAt: string | null };
/** The hour (0 to 23, in `tz`) a post sits in on the Day timeline. */
export const hourOf = (p: Placed, tz: string) => {
  const t = placedAt(p);
  return t ? partsInTz(new Date(t), tz).h : null;
};
export function byHour<P extends Placed>(posts: P[], tz: string) {
  const m = new Map<number, P[]>();
  for (const p of posts) {
    const h = hourOf(p, tz);
    if (h === null) continue;
    const list = m.get(h);
    if (list) list.push(p);
    else m.set(h, [p]);
  }
  return m;
}
/** A drop on an hour row: that day and hour in `tz`, keeping the minutes the post had. */
export function atHour(iso: string, key: string, hour: number, tz: string) {
  const was = partsInTz(new Date(iso), tz);
  const [y, m, d] = key.split("-").map(Number);
  return fromTzParts(y, m, d, hour, was.min, tz);
}
/** Where the Day timeline opens: the current hour today, else the first post, else the working morning. */
export function startHour(posts: Placed[], tz: string, nowHour: number | null) {
  if (nowHour !== null) return Math.max(0, nowHour - 1);
  const hs = posts.map((p) => hourOf(p, tz)).filter((h): h is number => h !== null);
  return hs.length ? Math.min(...hs) : 8;
}
