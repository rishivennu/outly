import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { isPlatform } from "../domain";
import { fmtHandle } from "../handle";
import { ACTIVE_WHERE } from "../posts/library";
import { inScope, pickAccount, type Scope } from "../profiles-core";
import { coverPreviewBase, isPublicPath, mediaPreviewBase, previewKey, previewPath } from "../media/preview-core";
import { addDays, civilAt, civilKey, daysBetween, dayStart, type Civil } from "../agent/dates-core";
import { hmKey, rulesOf, type Frequency, type HM } from "./calendar-core";
import { readHolds, readSchedulePrefs } from "./calendar-server";
import { AV_ACCOUNTS_MAX, AV_FROM_MAX_DAYS, AV_FIND_MAX, AV_ITEMS_CAP, AV_SPAN_DEFAULT, AV_SPAN_MAX, AV_SPAN_MIN, availabilityDays, findFreeDates, type AvAccount, type AvailabilityJson, type AvItem } from "./availability-core";
import { effective, ONE_PER_DAY } from "../agent/schedule-core";

export type AvailabilityOpts = {
  tz: string;
  scope: Scope;
  accountIds?: readonly string[];
  /** Used when no account ids are given: each platform's default account, as a batch books it. */
  platforms?: readonly string[];
  from?: Civil | null;
  span?: number | null;
  /** The batch's rhythm; undefined = the creator's limit (null = one a day), as GET /api/posts/bulk. */
  freq?: Frequency | null;
  /** Find this many free dates for the batch. */
  find?: number | null;
  time?: HM | null;
  excludeHold?: string | null;
  now?: Date;
  signal?: AbortSignal;
};

const ABORTED = () => new HttpError(499, "The request was cancelled.", "ABORTED");

type AccountRow = { id: string; platform: string; username: string; displayName: string | null; avatar: string | null; status: string; createdAt: Date };

/**
 * The selected accounts: ids the owner has, a team member may use and are not disconnected (others are left out,
 * never shown); without ids, each platform's default account. At most AV_ACCOUNTS_MAX.
 */
export function selectAccounts(all: readonly AccountRow[], o: { scope: Scope; accountIds?: readonly string[]; platforms?: readonly string[] }): AccountRow[] {
  const usable = all.filter((a) => isPlatform(a.platform) && a.status !== "disconnected" && inScope(o.scope, a.id));
  const picked = o.accountIds?.length
    ? o.accountIds.map((id) => usable.find((a) => a.id === id))
    : [...new Set(o.platforms ?? [])].filter(isPlatform).map((p) => pickAccount(p, null, [...all], o.scope));
  const out: AccountRow[] = [];
  for (const a of picked) if (a && a.status !== "disconnected" && !out.some((x) => x.id === a.id)) out.push(a);
  return out.slice(0, AV_ACCOUNTS_MAX);
}

/** The account a destination with no account of its own goes out on (as the calendar counts it). */
function defaultsByPlatform(all: readonly AccountRow[]) {
  const map = new Map<string, AccountRow>();
  for (const a of all) {
    if (!isPlatform(a.platform)) continue;
    const cur = map.get(a.platform);
    if (!cur || (cur.status !== "connected" && a.status === "connected")) map.set(a.platform, a);
  }
  return new Map([...map].filter(([, a]) => a.status !== "disconnected").map(([p, a]) => [p, a.id]));
}

const titleOf = (r: { title: string | null; hook: string | null }) => (r.title || r.hook?.split("\n")[0] || "").trim().slice(0, 80) || "Untitled post";

/**
 * R1605: what is already on the SELECTED accounts, day by day in the creator's zone, for a bounded window (default
 * AV_SPAN_DEFAULT days from today or `from`, at most AV_SPAN_MAX; `nextFrom` pages on). One post query with only the
 * columns needed, plus a count and a next-post read per account. Read only: nothing is held or written.
 */
export async function loadAvailability(ownerId: string, o: AvailabilityOpts): Promise<AvailabilityJson> {
  const alive = () => {
    if (o.signal?.aborted) throw ABORTED();
  };
  const now = o.now ?? new Date();
  const tz = o.tz;
  const today = civilAt(now, tz);
  // Never before today, never more than a year ahead.
  const from = o.from && daysBetween(today, o.from) > 0 ? (daysBetween(today, o.from) > AV_FROM_MAX_DAYS ? addDays(today, AV_FROM_MAX_DAYS) : o.from) : today;
  const span = Math.max(AV_SPAN_MIN, Math.min(AV_SPAN_MAX, Math.floor(o.span ?? AV_SPAN_DEFAULT) || AV_SPAN_DEFAULT));
  const [all, prefs] = await Promise.all([
    db.socialAccount.findMany({ where: { userId: ownerId }, select: { id: true, platform: true, username: true, displayName: true, avatar: true, status: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    readSchedulePrefs(ownerId),
  ]);
  alive();
  const freq = o.freq !== undefined ? o.freq : prefs.limit;
  const rules = rulesOf({ ...prefs, limit: freq });
  const base = {
    tz,
    now: now.toISOString(),
    from: civilKey(from),
    span,
    nextFrom: civilKey(addDays(from, span)),
    rhythm: freq,
    perDay: effective(freq ?? ONE_PER_DAY).perDay ?? 1,
    scope: prefs.scope,
    rules: { intervalMin: rules.intervalMin, range: { from: hmKey(rules.range.from), to: hmKey(rules.range.to) }, maxPerDay: rules.maxPerDay, platformTimes: Object.fromEntries(Object.entries(rules.platformTimes).map(([p, ts]) => [p, ts.map(hmKey)])) },
  };
  const accounts = selectAccounts(all, o);
  if (!accounts.length) return { ...base, truncated: false, accounts: [], items: [], days: availabilityDays({ items: [], accounts: [], freq, scope: prefs.scope, tz, from, span }), found: o.find ? { dates: [], more: false } : null };

  const ids = accounts.map((a) => a.id);
  const selected = new Set(ids);
  const defaults = defaultsByPlatform(all);
  const viaDefault = [...defaults].filter(([, id]) => selected.has(id)).map(([p]) => p);
  const onSelected = { OR: [{ socialAccountId: { in: ids } }, ...(viaDefault.length ? [{ socialAccountId: null, platform: { in: viaDefault } }] : [])] };
  const workspace = prefs.scope === "workspace";
  const winFrom = dayStart(addDays(from, -7), tz);
  const winTo = dayStart(addDays(from, span), tz);
  const rows = await db.post.findMany({
    where: {
      userId: ownerId,
      ...ACTIVE_WHERE,
      // A workspace-wide limit counts every account's posts; only the selected accounts' are listed.
      ...(workspace ? {} : { targets: { some: onSelected } }),
      OR: [
        { status: { in: ["scheduled", "publishing"] }, scheduledAt: { gte: winFrom, lt: winTo } },
        { status: { in: ["published", "partial"] }, OR: [{ publishedAt: { gte: winFrom, lt: winTo } }, { publishedAt: null, scheduledAt: { gte: winFrom, lt: winTo } }] },
        { status: "draft", requireApproval: true, scheduledAt: { gte: now, lt: winTo } },
      ],
    },
    select: {
      id: true,
      status: true,
      title: true,
      hook: true,
      format: true,
      mediaId: true,
      splitGroup: true,
      coverKey: true,
      scheduledAt: true,
      publishedAt: true,
      media: { select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true } },
      targets: { select: { platform: true, socialAccountId: true } },
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    take: AV_ITEMS_CAP + 1,
  });
  alive();
  const truncated = rows.length > AV_ITEMS_CAP;
  const items: AvItem[] = [];
  const workspaceOnly: { at: string; content: string }[] = [];
  const shownFrom = dayStart(from, tz).getTime();
  const counted: AvItem[] = [];
  for (const r of rows.slice(0, AV_ITEMS_CAP)) {
    const at = (r.status === "published" || r.status === "partial" ? r.publishedAt : null) ?? r.scheduledAt;
    if (!at) continue;
    const content = r.splitGroup ? `s:${r.splitGroup}` : r.mediaId ? `m:${r.mediaId}|${Math.floor(at.getTime() / 60_000)}` : `p:${r.id}`;
    const dest = r.targets.flatMap((t) => {
      const account = t.socialAccountId ?? defaults.get(t.platform) ?? null;
      return account && selected.has(account) ? [{ account, platform: t.platform }] : [];
    });
    if (!dest.length) {
      workspaceOnly.push({ at: at.toISOString(), content });
      continue;
    }
    const cover = r.coverKey ? (isPublicPath(r.coverKey) ? r.coverKey : previewPath(coverPreviewBase(r.id), "file", r.coverKey)) : null;
    const key = r.media ? previewKey(r.media, "thumb") : null;
    const thumb = cover ?? (key ? (isPublicPath(key) ? key : previewPath(mediaPreviewBase(r.media!.id), "thumb", key)) : null);
    const status = r.status === "draft" ? "approval" : r.status;
    const it: AvItem = { id: r.id, content, title: titleOf(r), thumb, at: at.toISOString(), status, format: r.format ?? null, dest };
    counted.push(it);
    if (at.getTime() >= shownFrom) items.push(it);
  }
  // Other tabs' reservations on these accounts hold their times too.
  for (const h of await readHolds(ownerId, now, o.excludeHold)) {
    const dest = h.accounts.filter((a) => selected.has(a)).map((a) => ({ account: a, platform: accounts.find((x) => x.id === a)!.platform }));
    if (!dest.length || h.at.getTime() >= winTo.getTime()) continue;
    const it: AvItem = { id: h.id, content: `h:${h.id}`, title: "Being scheduled in another tab", thumb: null, at: h.at.toISOString(), status: "hold", format: null, dest };
    counted.push(it);
    items.push(it);
  }
  alive();
  const days = availabilityDays({ items: counted, accounts: ids, freq, scope: prefs.scope, tz, from, span, workspaceOnly });

  const upcomingWhere = (a: AccountRow) => ({
    userId: ownerId,
    ...ACTIVE_WHERE,
    status: { in: ["scheduled", "publishing"] },
    scheduledAt: { gte: now },
    targets: { some: { OR: [{ socialAccountId: a.id }, ...(defaults.get(a.platform) === a.id ? [{ socialAccountId: null, platform: a.platform }] : [])] } },
  });
  const reads = await Promise.all(
    accounts.map((a) =>
      Promise.all([
        db.post.count({ where: upcomingWhere(a) }),
        db.post.findFirst({ where: upcomingWhere(a), select: { title: true, hook: true, scheduledAt: true }, orderBy: [{ scheduledAt: "asc" }, { id: "asc" }] }),
      ]),
    ),
  );
  alive();
  const summaries: AvAccount[] = [];
  for (const [i, a] of accounts.entries()) {
    const [upcoming, next] = reads[i]!;
    summaries.push({
      id: a.id,
      platform: a.platform,
      handle: fmtHandle(a.username),
      name: a.displayName,
      avatar: a.avatar,
      status: a.status,
      upcoming,
      busyDays: days.filter((d) => (d.accounts[a.id]?.posts ?? 0) > 0).length,
      next: next?.scheduledAt ? { at: next.scheduledAt.toISOString(), title: titleOf(next) } : null,
    });
  }
  const find = o.find ? Math.max(1, Math.min(AV_FIND_MAX, Math.floor(o.find))) : 0;
  const found = find ? findFreeDates({ av: { items: counted, days, tz }, accounts: ids, freq, scope: prefs.scope, now, start: from, span, count: find, time: o.time ?? prefs.time, workspaceOnly }) : null;
  return { ...base, truncated, accounts: summaries, items, days, found };
}
