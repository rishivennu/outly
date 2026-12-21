import "server-only";
import type { Prisma } from "@prisma/client";
import { searchWhere } from "@/lib/posts/library";
import type { CalFilters } from "./filters";

/** R1558: a destination with words to post (an empty string counts as none, like a null). */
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
  if (f.account) out.push({ targets: { some: { socialAccountId: f.account } } });
  if (f.batch) out.push({ batchId: f.batch });
  if (f.status) out.push(f.status === "attention" ? ATTENTION_WHERE : { status: f.status });
  return out;
}
