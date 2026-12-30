// R1558: the Content page's view rules (sort, filters, view and density, card title, bulk eligibility). Pure and
// client-safe, so the server (lib/posts/library.ts) and the page share one list and tests need no browser.
import { PLATFORMS, type Platform } from "@/lib/domain";
import { titleFromFilename } from "@/lib/posts/bulk";

export const LIBRARY_SORTS = ["updated", "created", "oldest", "upcoming", "published", "title"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];
export const isLibrarySort = (v: unknown): v is LibrarySort => typeof v === "string" && (LIBRARY_SORTS as readonly string[]).includes(v);
export const SORT_LABEL: Record<LibrarySort, string> = {
  updated: "Recently updated",
  created: "Recently created",
  oldest: "Oldest created",
  upcoming: "Upcoming publish time",
  published: "Recently published",
  title: "Title A-Z",
};

/** Scheduled reads in publishing order and Published newest first, until the person picks a sort. */
export const defaultSort = (tab: string): LibrarySort => (tab === "scheduled" ? "upcoming" : tab === "published" ? "published" : "updated");

export const isPlatformId = (v: unknown): v is Platform => typeof v === "string" && (PLATFORMS as readonly string[]).includes(v);
export const BATCH_ID_MAX = 64;
export const cleanBatchId = (v: string | null | undefined) => {
  const s = v?.trim();
  return s && s.length <= BATCH_ID_MAX ? s : null;
};

/** One batch for the Batch filter: newest booking first. */
export type LibraryBatch = { id: string; name: string | null; posts: number; at: string };
export const batchLabel = (b: Pick<LibraryBatch, "name" | "at">) => b.name?.trim() || `Batch from ${b.at.slice(0, 10)}`;

/** R1624: this page's address. The status tab and the profile pick both stay in it, so a reload or a shared link opens the same view. */
export const contentUrl = (filter: string, account: string | null) => {
  const q = [filter === "all" ? "" : `filter=${filter}`, account ? `account=${account}` : ""].filter(Boolean).join("&");
  return q ? `/content?${q}` : "/content";
};

export const CONTENT_VIEWS = ["gallery", "list", "compact"] as const;
export type ContentView = (typeof CONTENT_VIEWS)[number];
export const VIEW_LABEL: Record<ContentView, string> = { gallery: "Gallery", list: "List", compact: "Compact" };
export const DENSITIES = ["comfortable", "standard", "compact"] as const;
export type Density = (typeof DENSITIES)[number];
export const DENSITY_LABEL: Record<Density, string> = { comfortable: "Comfortable", standard: "Standard", compact: "Compact" };
/** The narrowest a card gets from a tablet up; a phone always fits two. */
export const CARD_MIN: Record<Density, number> = { comfortable: 260, standard: 210, compact: 160 };
export const COMPACT_VIEW_MIN = 132;

export type ViewPrefs = { view: ContentView; density: Density };
export const DEFAULT_PREFS: ViewPrefs = { view: "gallery", density: "standard" };
export const prefsKey = (who: string) => `outlly:content-view:${who}`;
export function readPrefs(raw: string | null | undefined): ViewPrefs {
  try {
    const o = raw ? (JSON.parse(raw) as Partial<Record<keyof ViewPrefs, unknown>>) : null;
    if (!o || typeof o !== "object") return DEFAULT_PREFS;
    return {
      view: (CONTENT_VIEWS as readonly unknown[]).includes(o.view) ? (o.view as ContentView) : DEFAULT_PREFS.view,
      density: (DENSITIES as readonly unknown[]).includes(o.density) ? (o.density as Density) : DEFAULT_PREFS.density,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

type Titled = {
  title: string | null;
  hook?: string | null;
  media: { filename: string | null } | null;
  targets: { title: string | null; caption: string | null; description?: string | null }[];
};
const firstLine = (s: string | null | undefined) => (s ?? "").split("\n").map((x) => x.trim()).find(Boolean) ?? "";
const clip = (s: string, n = 120) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}\u2026`);
const bare = (s: string) => s.toLowerCase().replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[^a-z0-9]+/g, "");
/** A title that is only the upload's file name ("IMG_2034.mov" or "IMG 2034"). */
export function isFileTitle(title: string, filename: string | null | undefined) {
  if (!filename) return false;
  const t = title.trim();
  return t === filename || t === titleFromFilename(filename) || (!!bare(t) && bare(t) === bare(filename));
}

/** What a card calls a post: its own title, a platform title, the caption's first line, a file-name title, "Untitled". Never the file name while anything better exists. */
export function cardTitle(p: Titled): string {
  const own = p.title?.trim() ?? "";
  if (own && !isFileTitle(own, p.media?.filename)) return own;
  const platform = p.targets.map((t) => t.title?.trim()).find((t) => !!t && !isFileTitle(t, p.media?.filename));
  if (platform) return platform;
  const hook = firstLine(p.hook);
  if (hook) return clip(hook);
  const caption = p.targets.map((t) => firstLine(t.caption) || firstLine(t.description)).find(Boolean);
  if (caption) return clip(caption);
  return own || "Untitled";
}

type Timed = { status: string; scheduledAt: string | null; publishedAt: string | null; updatedAt: string; createdAt?: string; targets: { publishedAt?: string | null }[] };
const latestLive = (p: Timed) => p.publishedAt ?? p.targets.map((t) => t.publishedAt ?? null).filter((x): x is string => !!x).sort().at(-1) ?? null;
/** The one time a card shows, and what it means. */
export function cardWhen(p: Timed): { label: string; at: string } {
  if (p.status === "scheduled" && p.scheduledAt) return { label: "Scheduled", at: p.scheduledAt };
  const live = latestLive(p);
  if ((p.status === "published" || p.status === "partial") && live) return { label: "Published", at: live };
  if (p.status === "publishing") return { label: "Sending", at: p.scheduledAt ?? p.updatedAt };
  return { label: p.status === "draft" ? "Edited" : "Updated", at: p.updatedAt };
}

type Sortable = Titled & Timed & { id: string; createdAt: string };
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** Nulls last both ways, then the id, as the server orders them (lib/posts/library.ts orderFor). */
const nullsLast = (x: string | null, y: string | null, dir: 1 | -1) => (x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -dir : dir);
/** The same order as the server, for a library that is loaded in full. "updated" keeps the order the posts arrived in. */
export function sortPosts<T extends Sortable>(list: readonly T[], sort: LibrarySort): T[] {
  if (sort === "updated") return [...list];
  const iso = (s: string | null | undefined) => (s ? new Date(s).toISOString() : null);
  const cmp: Record<Exclude<LibrarySort, "updated">, (a: T, b: T) => number> = {
    created: (a, b) => nullsLast(iso(a.createdAt), iso(b.createdAt), -1) || -byId(a, b),
    oldest: (a, b) => nullsLast(iso(a.createdAt), iso(b.createdAt), 1) || byId(a, b),
    upcoming: (a, b) => nullsLast(iso(a.scheduledAt), iso(b.scheduledAt), 1) || byId(a, b),
    published: (a, b) => nullsLast(iso(a.publishedAt), iso(b.publishedAt), -1) || -byId(a, b),
    title: (a, b) => nullsLast(a.title?.toLowerCase() ?? null, b.title?.toLowerCase() ?? null, 1) || byId(a, b),
  };
  return [...list].sort(cmp[sort]);
}

/* ---------- bulk actions ---------- */

export type BulkAction = "drafts" | "archive";
type Bulkable = { id: string; status: string; archivedAt: string | null; lifecycle?: string | null };
/** Why a post is left out of a bulk action, or null when it can take it. */
export function bulkSkip(p: Bulkable, action: BulkAction): string | null {
  if (action === "drafts") return p.status === "scheduled" ? null : "not scheduled";
  if (p.archivedAt || p.lifecycle === "archived") return "already archived";
  if (p.status === "scheduled") return "scheduled (move it to drafts first)";
  if (p.status === "publishing") return "sending right now";
  return null;
}
export function bulkPlan<T extends Bulkable>(ps: readonly T[], action: BulkAction): { go: T[]; skipped: T[] } {
  const go: T[] = [];
  const skipped: T[] = [];
  for (const p of ps) (bulkSkip(p, action) ? skipped : go).push(p);
  return { go, skipped };
}
const posts = (n: number) => `${n} ${n === 1 ? "post" : "posts"}`;
export function bulkConfirmCopy(action: BulkAction, go: number, skipped: number): { title: string; body: string; confirm: string } {
  const skip = skipped ? ` ${posts(skipped)} ${skipped === 1 ? "is" : "are"} skipped: ${action === "drafts" ? (skipped === 1 ? "it isn't scheduled" : "they aren't scheduled") : skipped === 1 ? "it is scheduled, sending or already archived" : "they are scheduled, sending or already archived"}.` : "";
  if (action === "drafts")
    return { title: `Move ${posts(go)} to drafts?`, body: `${go === 1 ? "It comes off" : "They come off"} the schedule and nothing is sent. You can schedule ${go === 1 ? "it" : "them"} again any time.${skip}`, confirm: `Move ${go} to drafts` };
  return { title: `Archive ${posts(go)}?`, body: `${go === 1 ? "It leaves" : "They leave"} your views here. Anything live stays live on the platform and keeps its numbers.${skip}`, confirm: `Archive ${go}` };
}
export function bulkResultLine(action: BulkAction, done: number, failed: number, skipped: number): string {
  const verb = action === "drafts" ? "Moved to drafts" : "Archived";
  const parts = [`${verb}: ${done} of ${done + failed}.`];
  if (failed) parts.push(`${failed} didn't go through.`);
  if (skipped) parts.push(`${skipped} skipped.`);
  return parts.join(" ");
}

/** Runs `fn` over `items`, at most `n` at a time, and keeps each answer or error in order. */
export async function runPool<T, R>(items: readonly T[], n: number, fn: (item: T) => Promise<R>): Promise<({ ok: true; value: R } | { ok: false; error: unknown })[]> {
  const out = new Array<{ ok: true; value: R } | { ok: false; error: unknown }>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { ok: true, value: await fn(items[i]) };
      } catch (error) {
        out[i] = { ok: false, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, lane));
  return out;
}

const FORMAT_LABEL: Record<string, string> = { video: "Video", photo: "Photo", carousel: "Carousel", story: "Story", text: "Text", document: "Document" };
export const formatLabel = (f: string | null | undefined) => FORMAT_LABEL[f ?? "video"] ?? "Video";

/** Landscape or square media is shown whole on a neutral backdrop; only near-vertical media fills the 9:16 frame. */
export const fitsTall = (m: { width: number | null; height: number | null } | null | undefined) => !m?.width || !m?.height || m.width / m.height < 0.7;
