import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { SessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/http";
import { appReviewDecision, appReviewInput, MAX_PUBLIC_REVIEWS } from "./app-review-core";
import { confirmedPublish, SAMPLE_EMAIL_SUFFIX } from "./publish-proof";

const fields = { quote: true, byline: true, status: true } as const;
const customer = { suspendedAt: null, NOT: { email: { endsWith: SAMPLE_EMAIL_SUFFIX } } } as const;
type Reviewer = Pick<SessionUser, "actor" | "viewAs" | "id">;

export const ownsReview = (user: Reviewer) => !user.actor && !user.viewAs;
export const ownAppReview = (userId: string) => db.appReview.findUnique({ where: { userId }, select: fields });

export async function reviewEligibility(user: Reviewer): Promise<string | null> {
  if (!ownsReview(user)) return "This account can’t submit a review.";
  const account = await db.user.findUnique({
    where: { id: user.id },
    select: { email: true, emailVerifiedFor: true, emailVerifiedAt: true, suspendedAt: true },
  });
  if (!account || account.suspendedAt || account.email.toLowerCase().endsWith(SAMPLE_EMAIL_SUFFIX)) return "This account can’t submit a review.";
  if (!account.emailVerifiedAt || account.emailVerifiedFor !== account.email) return "Verify your email before leaving a review.";
  const published = await db.postTarget.findFirst({
    where: { ...reviewPublish(), post: { userId: user.id } },
    select: { id: true },
  });
  return published ? null : "You can leave a review after your first real publish through Outlly.";
}

export async function submitAppReview(user: Reviewer, raw: unknown) {
  const { quote, byline } = appReviewInput.parse(raw);
  const blocked = await reviewEligibility(user);
  if (blocked) throw new HttpError(403, blocked, "REVIEW_NOT_ELIGIBLE");
  const data = { quote, byline, revision: randomUUID(), consentAt: new Date(), status: "pending", reviewedAt: null, reviewedBy: null };
  // Editing immediately removes the old version. The new text and byline must be approved as a unit.
  try {
    return await db.appReview.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data, select: fields });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new HttpError(409, "This review just changed. Refresh and check the saved version.", "REVIEW_CHANGED");
    }
    throw error;
  }
}

export async function withdrawAppReview(user: Reviewer) {
  if (!ownsReview(user)) throw new HttpError(403, "Switch to your own workspace to withdraw your review.", "REVIEW_OWNER");
  await db.appReview.deleteMany({ where: { userId: user.id } });
}

function reviewPublish() {
  return { ...confirmedPublish, publishedAt: { lte: new Date() } } satisfies Prisma.PostTargetWhereInput;
}

function eligiblePublicAuthor() {
  return {
    ...customer,
    emailVerifiedAt: { not: null },
    emailVerifiedFor: { equals: db.user.fields.email },
    posts: { some: { targets: { some: reviewPublish() } } },
  } satisfies Prisma.UserWhereInput;
}

export async function moderateAppReview(userId: string, adminId: string, raw: unknown) {
  const { action, revision } = appReviewDecision.parse(raw);
  const result = await db.appReview.updateMany({
    where: {
      userId, revision,
      ...(action === "publish" ? { status: "pending", user: eligiblePublicAuthor() } : { status: { in: ["pending", "published"] } }),
    },
    data: { status: action === "publish" ? "published" : "hidden", revision: randomUUID(), reviewedAt: new Date(), reviewedBy: adminId },
  });
  if (!result.count) throw new HttpError(409, "This review changed or the account is no longer eligible. Refresh before trying again.", "REVIEW_CHANGED");
}

export async function appReviewQueue() {
  const select = { ...fields, userId: true, revision: true, user: { select: { name: true, email: true } } } as const;
  const [pending, published] = await Promise.all([
    db.appReview.findMany({ where: { status: "pending" }, orderBy: { updatedAt: "asc" }, take: 50, select }),
    db.appReview.findMany({ where: { status: "published" }, orderBy: { reviewedAt: "desc" }, take: 50, select }),
  ]);
  return [...pending, ...published];
}

/** Only the text and name the author agreed to publish leave the server. No public collection API or stale cache. */
export function publicAppReviews() {
  return db.appReview.findMany({
    where: { status: "published", reviewedAt: { not: null }, user: eligiblePublicAuthor() },
    orderBy: [{ reviewedAt: "desc" }, { userId: "asc" }],
    take: MAX_PUBLIC_REVIEWS,
    select: { quote: true, byline: true },
  });
}
