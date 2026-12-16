/**
 * R1492: one post, several accounts on the same platform (3 Instagram accounts = 3 destinations). A save names them
 * as one entry per platform with `accountIds`, or one entry per account; each account becomes its own PostTarget row,
 * so it gets its own job, status, retry and result. Pure, so the matching rules are unit-tested without a database
 * (lib/posts/compose.ts does the reads and writes).
 */

export type DestinationEntry = { platform: string; accountId?: string | null; accountIds?: string[] };
export type StoredRow = { id: string; platform: string; socialAccountId: string | null };

/** One destination a save wants. `legacy`: an older save naming at most one account, which may keep the stored one. */
export type Want<E> = { platform: string; accountId: string | null; entry: E; legacy: boolean; rowId?: string };

/**
 * The accounts one platform's entries name in the R1492 way, in order, or null when they don't: a single entry with
 * no `accountIds` is the one-account save every older client (and the Android app) sends.
 */
export function namedAccounts(group: readonly DestinationEntry[]): string[] | null {
  if (group.length < 2 && !group[0]?.accountIds?.length) return null;
  const out: string[] = [];
  for (const e of group) for (const id of e.accountIds?.length ? e.accountIds : e.accountId ? [e.accountId] : []) out.push(id);
  return out;
}

const byPlatform = <T extends { platform: string }>(xs: readonly T[]) => {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const list = m.get(x.platform);
    if (list) list.push(x);
    else m.set(x.platform, [x]);
  }
  return m;
};

/**
 * Every destination a save wants, one per account. A platform that names its accounts gets exactly those. A single
 * entry that doesn't (an older client) keeps a platform already going to several accounts as it is, since that
 * client can't see them, and otherwise stays the one destination it always was (`legacyPin` = pinTargets' answer).
 */
export function planDestinations<E extends DestinationEntry>(entries: readonly E[], stored: readonly StoredRow[], legacyPin: Record<string, string>, name: (platform: string) => string = (p) => p): { wants: Want<E>[] } | { error: string } {
  const rows = byPlatform(stored);
  const wants: Want<E>[] = [];
  for (const [platform, group] of byPlatform(entries)) {
    const named = namedAccounts(group);
    if (named) {
      if (group.some((e) => !e.accountIds?.length && !e.accountId)) return { error: `Name the ${name(platform)} account for each of its entries.` };
      if (new Set(named).size !== named.length) return { error: `The same ${name(platform)} account is in there twice.` };
      for (const e of group) for (const id of e.accountIds?.length ? e.accountIds : [e.accountId!]) wants.push({ platform, accountId: id, entry: e, legacy: false });
      continue;
    }
    const mine = rows.get(platform) ?? [];
    if (mine.length >= 2) {
      for (const r of mine) wants.push({ platform, accountId: r.socialAccountId, entry: group[0], legacy: false, rowId: r.id });
      continue;
    }
    wants.push({ platform, accountId: legacyPin[platform] ?? mine[0]?.socialAccountId ?? null, entry: group[0], legacy: true });
  }
  return { wants };
}

export type RowWrite<E> = { rowId: string; entry: E; socialAccountId?: string };
export type RowCreate<E> = { platform: string; entry: E; socialAccountId: string | null };

/**
 * Which stored row each wanted destination lands on. An account keeps its own row (its history, retries and live
 * post stay with it); a row not tied to an account yet takes the first account named on its platform; anything left
 * is a new row, and every stored row no destination wants is deleted.
 */
export function matchRows<E>(wants: readonly Want<E>[], stored: readonly StoredRow[], legacyPin: Record<string, string>) {
  const used = new Set<string>();
  const updates: RowWrite<E>[] = [];
  const creates: RowCreate<E>[] = [];
  const free = (pred: (r: StoredRow) => boolean) => stored.find((r) => !used.has(r.id) && pred(r));
  for (const w of wants) {
    const row = w.rowId
      ? free((r) => r.id === w.rowId)
      : w.legacy
        ? free((r) => r.platform === w.platform)
        : (free((r) => r.platform === w.platform && r.socialAccountId === w.accountId) ?? free((r) => r.platform === w.platform && r.socialAccountId === null));
    const pin = w.legacy ? legacyPin[w.platform] : (w.accountId ?? undefined);
    if (row) {
      used.add(row.id);
      updates.push({ rowId: row.id, entry: w.entry, ...(pin && pin !== row.socialAccountId ? { socialAccountId: pin } : {}) });
    } else creates.push({ platform: w.platform, entry: w.entry, socialAccountId: pin ?? null });
  }
  return { updates, creates, deletes: stored.filter((r) => !used.has(r.id)).map((r) => r.id) };
}

/**
 * Two destinations of one post that would reach the same account (a row whose account was removed falls back to the
 * platform default, which another row may already use). The first clash, or null; launch refuses it rather than
 * posting twice to one account.
 */
export function sameAccountTwice<T extends { id: string }>(picks: readonly { target: T; accountId: string | null | undefined }[]): { first: T; second: T; accountId: string } | null {
  const seen = new Map<string, T>();
  for (const p of picks) {
    if (!p.accountId) continue;
    const before = seen.get(p.accountId);
    if (before) return { first: before, second: p.target, accountId: p.accountId };
    seen.set(p.accountId, p.target);
  }
  return null;
}

/**
 * The permission each platform needs before Outlly may post, as its connector names it. Only judged where the
 * connection recorded what was granted (lib/services accountAuth `scopes`): one that recorded nothing is not judged,
 * since the connectors already refuse a connection without it (YouTube's upload grant, Instagram's professional account).
 */
const POST_SCOPES: Partial<Record<string, RegExp>> = {
  instagram: /(^|_)content_publish$/,
  threads: /^threads_content_publish$/,
  facebook: /^pages_manage_posts$/,
  youtube: /(^|\/)youtube(\.upload|\.force-ssl)?$/,
  linkedin: /^w_(member|organization)_social$/,
  x: /^tweet\.write$/,
  tiktok: /^video\.(publish|upload)$/,
};

/** True when an account's recorded grants leave out the one its platform needs to post. */
export function missingPublishScope(platform: string, scopes: readonly string[]): boolean {
  const need = POST_SCOPES[platform];
  return !!need && scopes.length > 0 && !scopes.some((s) => need.test(s));
}
