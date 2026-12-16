/**
 * Draft collaboration (1037): pure rules, unit-tested. Several people edit one draft; owners and managers
 * approve it in the app (or a client approves through a review link, as before).
 */

export type CopyShape = {
  mediaId?: string | null;
  title?: string | null;
  story?: string | null;
  hook?: string | null;
  /** R1492: socialAccountId on the stored side; accountId / accountIds on an edit (the accounts it names). */
  targets?: { platform: string; socialAccountId?: string | null; accountId?: string | null; accountIds?: string[]; title?: string | null; caption?: string | null; description?: string | null; hashtags?: string | null; firstComment?: string | null; options?: string | null; thread?: string | null }[];
};

type CopyTarget = NonNullable<CopyShape["targets"]>[number];

/** R1492: the accounts one platform's edit entries name (lib/posts/destinations-core namedAccounts; kept here so this file stays dependency free). */
function named(group: readonly CopyTarget[]): Set<string> | null {
  if (group.length < 2 && !group[0]?.accountIds?.length) return null;
  return new Set(group.flatMap((e) => (e.accountIds?.length ? e.accountIds : e.accountId ? [e.accountId] : [])));
}

const norm = (v: string | null | undefined) => (v ?? "").trim();
const FIELDS = ["title", "caption", "description", "hashtags", "firstComment", "options", "thread"] as const;

/**
 * Did the words, the video or the destinations change? Autosave sends the whole draft every few seconds,
 * so only a real difference counts as an edit (and only a real edit needs approving again).
 * A field the client didn't send (undefined) is not a change.
 */
export function copyChanged(before: CopyShape & { targets: NonNullable<CopyShape["targets"]> }, after: CopyShape, opts: { replaceTargets?: boolean } = {}) {
  if (after.mediaId !== undefined && after.mediaId !== before.mediaId) return true;
  for (const k of ["title", "story", "hook"] as const) if (after[k] !== undefined && norm(after[k]) !== norm(before[k])) return true;
  if (!after.targets) return false;
  const was = new Map<string, CopyTarget[]>();
  for (const t of before.targets) was.set(t.platform, [...(was.get(t.platform) ?? []), t]);
  if (opts.replaceTargets) {
    const now = new Set(after.targets.map((t) => t.platform));
    if (now.size !== was.size || [...now].some((p) => !was.has(p))) return true;
    // R1492: an account added to or taken off a platform is a change of destinations too. A row not tied to an
    // account yet (it goes to the platform default) taking one is not: opening an older draft must not undo its approval.
    for (const p of now) {
      const ids = named(after.targets.filter((t) => t.platform === p));
      if (!ids) continue;
      const rows = was.get(p)!;
      const tied = new Set(rows.flatMap((w) => (w.socialAccountId ? [w.socialAccountId] : [])));
      const added = [...ids].filter((id) => !tied.has(id)).length;
      if ([...tied].some((id) => !ids.has(id)) || added > rows.length - tied.size) return true;
    }
  }
  for (const t of after.targets) {
    const ws = was.get(t.platform);
    if (!ws?.length) return true;
    // An entry naming its accounts is compared with those accounts' rows; any other with every row of its platform.
    const ids = opts.replaceTargets ? (t.accountIds?.length ? t.accountIds : after.targets.filter((x) => x.platform === t.platform).length > 1 && t.accountId ? [t.accountId] : null) : null;
    const mine = ids ? ws.filter((w) => !w.socialAccountId || ids.includes(w.socialAccountId)) : ws;
    for (const w of mine) for (const f of FIELDS) if (t[f] !== undefined && norm(t[f]) !== norm(w[f])) return true;
  }
  return false;
}

/** An approval only counts for the version it saw: one older than the last edit doesn't clear the post. */
export function approvalCurrent(reviews: { status: string; decidedAt: Date | string | null }[], editedAt: Date | string | null) {
  const cut = editedAt ? +new Date(editedAt) : 0;
  return reviews.some((r) => r.status === "approved" && r.decidedAt !== null && +new Date(r.decidedAt) >= cut);
}

/** Who may approve in the app: the owner always; a manager, but not for a change they made themselves. */
export function approveBlock(role: "owner" | "manager" | "editor", actorId: string, editedById: string | null): string | null {
  if (role === "editor") return "Editors can't approve posts. Ask the owner or a manager.";
  if (role === "manager" && editedById && editedById === actorId) return "You made the last change, so someone else has to approve it.";
  return null;
}

/** Autosave mustn't flood the activity list: one "edited" line per person per window. */
export const EDIT_NOTE_WINDOW_MS = 15 * 60_000;
export function shouldLogEdit(last: { kind: string; authorId: string; createdAt: Date | string } | null, actorId: string, now = Date.now()) {
  if (!last || last.kind !== "edit" || last.authorId !== actorId) return true;
  return now - +new Date(last.createdAt) > EDIT_NOTE_WINDOW_MS;
}
