import "server-only";
import type { Prisma } from "@prisma/client";
import { searchWhere } from "@/lib/posts/library";
import { captionState } from "@/lib/agent/captions/caption-state-core";
import { isPlatform } from "@/lib/domain";
import { accountIdsOf, type CalFilters } from "./filters";

/**
 * R1558: a destination with words to post (an empty string counts as none, like a null).
 * R1595: this is only the SQL prefilter. Text can still be a placeholder ("Part 1 of 10", "IMG_2041.mp4", the title),
 * which SQL can't tell: anything that decides "has a real caption" reads the rows and runs needsCaption below.
 */
export const HAS_CAPTION: Prisma.PostTargetWhereInput = {
  OR: [{ AND: [{ caption: { not: null } }, { NOT: { caption: "" } }] }, { AND: [{ description: { not: null } }, { NOT: { description: "" } }] }],
};
/** R1558: "Needs attention" as the summary counts it and the filter finds it: failed, partly published, or booked with no caption. */
export const ATTENTION_WHERE: Prisma.PostWhereInput = { OR: [{ status: { in: ["failed", "partial"] } }, { status: "scheduled", targets: { none: HAS_CAPTION } }] };

/** R1558: the Calendar's filters as clauses for an AND list (the profile filter owns the top-level `targets` key). */
export function filterWhere(f?: CalFilters | null): Prisma.PostWhereInput[] {
  if (!f) return [];
  const out: Prisma.PostWhereInput[] = [...searchWhere(f.q)];
  if (f.platform) out.push({ targets: { some: { platform: f.platform } } });
  if (f.account) {
    // R1603: one id or several (the quick bar's profiles): a post on any of them.
    const ids = accountIdsOf(f.account);
    out.push({ targets: { some: ids.length > 1 ? { socialAccountId: { in: ids } } : { socialAccountId: ids[0] ?? f.account } } });
  }
  if (f.batch) out.push({ batchId: f.batch });
  if (f.status) out.push(f.status === "attention" ? ATTENTION_WHERE : { status: f.status });
  return out;
}

type CaptionRow = { platform: string; caption: string | null; description: string | null; title: string | null };

/** R1595: the JS half of the caption check (lib/agent/captions/caption-state-core.ts): true unless the destination holds real words. */
export function needsCaption(t: CaptionRow, ctx: { filename?: string | null; postTitle?: string | null; hook?: string | null; userEdited?: boolean } = {}): boolean {
  if (!isPlatform(t.platform)) return !(t.caption?.trim() || t.description?.trim());
  return captionState({ platform: t.platform, caption: t.caption, description: t.description, title: t.title }, ctx).state !== "ok";
}
