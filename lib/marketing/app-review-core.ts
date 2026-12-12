import { z } from "zod";

const text = (min: number, max: number) => z.string().trim().min(min).max(max)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value.replace(/\r?\n|[\u200c\u200d]/gu, "")), "Remove hidden or control characters.");

export const appReviewInput = z.object({
  quote: text(20, 420).transform((value) => value.replace(/\s+/gu, " ")).pipe(z.string().min(20)),
  byline: text(1, 60).refine((value) => !/[\r\n]/.test(value), "Use one line for your display name."),
  consent: z.literal(true, { error: "Permission is required to submit a public review." }),
}).strict();

export const appReviewDecision = z.object({
  revision: z.uuid(),
  action: z.enum(["publish", "hide"]),
}).strict();

export type PublicAppReview = { quote: string; byline: string };
export type OwnAppReview = PublicAppReview & { status: string };
export const MAX_PUBLIC_REVIEWS = 12;
