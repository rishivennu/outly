import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { cached } from "@/lib/cache";

const roundDown = (n: number) => {
  const step = n >= 10_000 ? 1000 : n >= 1000 ? 100 : 10;
  return Math.floor(n / step) * step;
};

export const SAMPLE_EMAIL_SUFFIX = "@sample.outly.test";
export const confirmedPublish = {
  platformStatus: "published",
  practice: false,
  publishedAt: { not: null },
  platformPostId: { not: null, notIn: [""] },
  NOT: { platformPostId: { startsWith: "practice_" } },
} satisfies Prisma.PostTargetWhereInput;

/** Rolling totals, not an event stream. Round down and hide both counts until there's a cohort. */
export function publishProof() {
  return cached("landing-publish-proof", 10 * 60_000, async () => {
    const now = Date.now();
    const targets = { ...confirmedPublish, publishedAt: { gte: new Date(now - 30 * 86_400_000), lte: new Date(now) } };
    const real = { suspendedAt: null, NOT: { email: { endsWith: SAMPLE_EMAIL_SUFFIX } } };
    const [publishers, deliveries] = await Promise.all([
      db.user.count({ where: { ...real, posts: { some: { targets: { some: targets } } } } }),
      db.postTarget.count({ where: { ...targets, post: { user: real } } }),
    ]);
    if (publishers < 10 || deliveries < 10) return null;
    return { publishers: roundDown(publishers), deliveries: roundDown(deliveries) };
  });
}
