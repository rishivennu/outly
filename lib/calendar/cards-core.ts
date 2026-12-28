/**
 * R1603: what a Calendar card shows beyond the post itself, pure and client-safe.
 *  - Split parts (Post.splitGroup, one batch item booked at its own time on each place) are ONE item: the earliest
 *    part leads, the item carries every part's destinations, and every part moves with it.
 *  - The conflict mark: only on a booked post that breaks the creator's own limit or gap, with the same rules the
 *    server holds (lib/schedule/calendar-core.ts).
 *  - The account avatars a card shows.
 */
import { batchConflicts, intervalConflicts, mergeConflicts, NO_CONFLICTS, type CalEntry, type ConflictKind, type Frequency, type LimitScope, type Proposal } from "@/lib/schedule/calendar-core";
import { placedAt } from "./range";

type Target = { id: string; platform: string };
export type CardPost = { id: string; status: string; scheduledAt: string | null; publishedAt: string | null; splitGroup?: string | null; targets: Target[]; accountIds: Record<string, string | null>; title?: string | null };
export type SplitPart = { id: string; at: string | null; platforms: string[]; status: string };
export type Grouped<P> = P & { parts?: SplitPart[] };

const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : Infinity);

/**
 * Parts of one split item shown as one. Parts that already went out stay their own cards (they can't move with the
 * rest). The lead keeps its own fields; targets and accountIds are every part's, so the icons and avatars show them all.
 */
export function groupSplits<P extends CardPost>(posts: readonly P[]): Grouped<P>[] {
  const groups = new Map<string, P[]>();
  for (const p of posts) if (p.splitGroup && (p.status === "scheduled" || p.status === "draft")) groups.set(p.splitGroup, [...(groups.get(p.splitGroup) ?? []), p]);
  const done = new Set<string>();
  const out: Grouped<P>[] = [];
  for (const p of posts) {
    const list = p.splitGroup ? groups.get(p.splitGroup) : undefined;
    if (!list || list.length < 2) {
      out.push(p);
      continue;
    }
    if (done.has(p.splitGroup!)) continue;
    done.add(p.splitGroup!);
    const sorted = [...list].sort((a, b) => ms(placedAt(a)) - ms(placedAt(b)) || a.id.localeCompare(b.id));
    const lead = sorted[0]!;
    out.push({
      ...lead,
      targets: sorted.flatMap((x) => x.targets),
      accountIds: Object.assign({}, ...sorted.map((x) => x.accountIds)),
      parts: sorted.map((x) => ({ id: x.id, at: placedAt(x), platforms: [...new Set(x.targets.map((t) => t.platform))], status: x.status })),
    });
  }
  return out;
}

/** Every post an item stands for (its parts, or itself). */
export const partIds = (p: { id: string; parts?: SplitPart[] }) => (p.parts?.length ? p.parts.map((x) => x.id) : [p.id]);

/** The accounts a post goes to (an unpinned destination counts as its platform). */
export const accountKeys = (p: Pick<CardPost, "targets" | "accountIds">) => [...new Set(p.targets.map((t) => p.accountIds[t.id] ?? `platform:${t.platform}`))];

export type ConflictPrefs = { limit: Frequency | null; scope: LimitScope; intervalMin: number | null };
export type ConflictMarks = Map<string, ConflictKind[]>;

/**
 * Booked posts still to go out that break the creator's posting limit or gap among themselves (what is loaded).
 * Nothing is marked when the creator set neither. Split parts count once on a workspace-wide limit.
 */
export function conflictMarks(posts: readonly CardPost[], prefs: ConflictPrefs | null, tz: string, now = Date.now()): ConflictMarks {
  const marks: ConflictMarks = new Map();
  if (!prefs || (!prefs.limit && !prefs.intervalMin)) return marks;
  const seen = new Set<string>();
  const live = posts.filter((p) => {
    if (p.status !== "scheduled" || !p.scheduledAt || ms(p.scheduledAt) < now) return false;
    if (prefs.scope === "workspace" && p.splitGroup) {
      if (seen.has(p.splitGroup)) return false;
      seen.add(p.splitGroup);
    }
    return true;
  });
  const proposed: Proposal[] = live.map((p) => ({ id: p.id, at: new Date(p.scheduledAt!), accounts: accountKeys(p), title: p.title ?? null }));
  const none: CalEntry[] = [];
  const day = prefs.limit ? batchConflicts(none, proposed, { freq: prefs.limit, scope: prefs.scope, tz }) : NO_CONFLICTS;
  const all = prefs.intervalMin ? mergeConflicts(day, intervalConflicts(none, proposed, { minutes: prefs.intervalMin, tz })) : day;
  for (const d of all.days) for (const id of d.proposed) marks.set(id, [...new Set([...(marks.get(id) ?? []), ...d.kinds])]);
  return marks;
}

export const conflictWord = (kinds: readonly ConflictKind[] | undefined) => (!kinds?.length ? null : kinds.includes("interval") && kinds.length === 1 ? "Too close to another post" : "Over your posting limit");

/** The marks an item shows: any of its parts. */
export const itemConflict = (marks: ConflictMarks, p: { id: string; parts?: SplitPart[] }) => {
  const kinds = partIds(p).flatMap((id) => marks.get(id) ?? []);
  return kinds.length ? [...new Set(kinds)] : undefined;
};

export type CardAccount = { id: string; platform: string; name: string; displayName?: string | null; avatar?: string | null };
/** The accounts a card shows avatars for, in target order, at most `max`. */
export function avatarsOf<A extends CardAccount>(p: Pick<CardPost, "targets" | "accountIds">, accounts: readonly A[], max = 3): A[] {
  const out: A[] = [];
  for (const t of p.targets) {
    const a = accounts.find((x) => x.id === p.accountIds[t.id]);
    if (a && !out.includes(a)) out.push(a);
  }
  return out.slice(0, max);
}

/** A short title for a compact card: whole words up to `max` characters. */
export function shortTitle(s: string, max = 48): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,.;:-]+$/, "")}\u2026`;
}

type Box = { top: number; bottom: number; left: number; right: number };
/**
 * R1603 QA: where a card's overflow menu sits on screen. Under the button with right edges lined up, flipped above
 * it when there is no room below, and kept inside the viewport either way.
 */
export function menuSpot(anchor: Box, size: { w: number; h: number }, view: { w: number; h: number }, gap = 6, pad = 8) {
  const below = anchor.bottom + gap;
  const up = below + size.h > view.h - pad && anchor.top - gap - size.h >= pad;
  const top = up ? anchor.top - gap - size.h : Math.max(pad, Math.min(below, view.h - pad - size.h));
  const left = Math.max(pad, Math.min(anchor.right - size.w, view.w - pad - size.w));
  return { top, left, up };
}

/** The menu item a key moves focus to, wrapping at the ends; null for a key the menu does not handle. */
export function menuStep(at: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") return (at + 1 + count) % count;
  if (key === "ArrowUp") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
