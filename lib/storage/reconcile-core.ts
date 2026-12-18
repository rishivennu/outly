import type { ListedObject } from "./s3x";

/**
 * R1508: the pure half of the bucket reconcile (lib/storage/reconcile.ts), kept apart so tests need no database.
 *
 * Only prefixes whose every object belongs to a Media row are walked: uploads (videos/, images/, docs/), rendered
 * clips (clips/) and thumbnails (thumbs/). Covers, support photos, partner files, profile cards, backups and the
 * sample/ library have other owners and are never listed, so nothing there can look like an orphan.
 */
export const RECONCILE_PREFIXES = ["clips/", "thumbs/", "videos/", "images/", "docs/"] as const;
export type ReconcileMode = "off" | "report" | "delete";

const DAY = 864e5;
/** An object this young may still be on its way to its row (a thumbnail is stored before its key is saved). */
export const ORPHAN_MIN_AGE_MS = 2 * DAY;
/**
 * Deleting waits longer than reporting: a database restored a few days back (or a copy sharing the bucket) sees the
 * newest files as orphans, and those are reported for days before any of them may go.
 */
export const ORPHAN_DELETE_AGE_MS = 7 * DAY;
/** Objects per list call (ListObjectsV2 returns at most 1000). */
export const RECONCILE_PAGE = 500;
/**
 * The breaker: a page where most objects have no row means this database is not the bucket's owner (a copy of the
 * data, another environment on the same bucket, a restore in progress), not that files leaked. Deleting stops for
 * the run and the admin feed says so.
 */
export const BREAKER_MIN = 3;
export const BREAKER_SHARE = 0.5;

export type ReconcileCursor = { i: number; after: string };

/** The saved cursor, or the start of the first prefix when it is missing, damaged or from an older prefix list. */
export function parseCursor(v?: string | null): ReconcileCursor {
  try {
    const c = JSON.parse(v ?? "") as Partial<ReconcileCursor>;
    if (Number.isInteger(c.i) && c.i! >= 0 && c.i! < RECONCILE_PREFIXES.length && typeof c.after === "string" && (c.after === "" || c.after.startsWith(RECONCILE_PREFIXES[c.i!])))
      return { i: c.i!, after: c.after };
  } catch {}
  return { i: 0, after: "" };
}

/** Where the next page starts: further into this prefix, the next prefix, or (passDone) back to the first one. */
export function advance(c: ReconcileCursor, items: ListedObject[], truncated: boolean): { cursor: ReconcileCursor; passDone: boolean } {
  if (truncated && items.length) return { cursor: { i: c.i, after: items[items.length - 1].key }, passDone: false };
  const i = c.i + 1;
  return i >= RECONCILE_PREFIXES.length ? { cursor: { i: 0, after: "" }, passDone: true } : { cursor: { i, after: "" }, passDone: false };
}

/** Listed objects no row knows about, old enough that no upload or render can still be about to claim them. */
export function orphansOf(items: ListedObject[], known: Set<string>, now: Date, minAgeMs = ORPHAN_MIN_AGE_MS): ListedObject[] {
  return items.filter((o) => !known.has(o.key) && now.getTime() - o.modified.getTime() >= minAgeMs);
}

/** True when a page has too many orphans to trust (see BREAKER_SHARE). */
export const tooManyOrphans = (listed: number, orphans: number) => orphans >= BREAKER_MIN && orphans > listed * BREAKER_SHARE;

/** Media rows whose stored object is not the size the row (and so the owner's storage meter) says. */
export function sizeMismatches(items: ListedObject[], rows: { storageKey: string; bytes: number }[]): { key: string; stored: number; recorded: number }[] {
  const size = new Map(items.map((o) => [o.key, o.size]));
  const out: { key: string; stored: number; recorded: number }[] = [];
  for (const r of rows) {
    const stored = size.get(r.storageKey);
    if (stored !== undefined && stored !== r.bytes) out.push({ key: r.storageKey, stored, recorded: r.bytes });
  }
  return out;
}
