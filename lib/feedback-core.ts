import { z } from "zod";
import type { UiPrefs } from "./nav-config";

/**
 * R1475: the day-1 feedback card. Private: read by staff in Admin > Feedback only, never shown on the site or quoted
 * (docs/feature-inventory.md has no ratings or testimonials). Client-safe: no server imports.
 */
export const FEEDBACK_KIND = "day1";
export const FEEDBACK_AFTER_MS = 24 * 60 * 60 * 1000;
export const FEEDBACK_COMMENT_MAX = 500;
export const FEEDBACK_TAG_MAX = 6;

export const FEEDBACK_RATINGS = [
  { value: 1, label: "Very poor" },
  { value: 2, label: "Poor" },
  { value: 3, label: "Okay" },
  { value: 4, label: "Good" },
  { value: 5, label: "Great" },
] as const;

export const FEEDBACK_TAGS = [
  { id: "easier-scheduling", label: "Easier scheduling" },
  { id: "more-platforms", label: "More platforms" },
  { id: "faster-uploads", label: "Faster uploads" },
  { id: "better-ai-captions", label: "Better AI captions" },
  { id: "clearer-pricing", label: "Clearer pricing" },
  { id: "something-broke", label: "Something broke" },
] as const;
export type FeedbackTag = (typeof FEEDBACK_TAGS)[number]["id"];
const TAG_IDS = FEEDBACK_TAGS.map((t) => t.id) as [FeedbackTag, ...FeedbackTag[]];

export const tagLabel = (id: string) => FEEDBACK_TAGS.find((t) => t.id === id)?.label ?? id;
export const ratingLabel = (n: number) => FEEDBACK_RATINGS.find((r) => r.value === n)?.label ?? String(n);

export type FeedbackState = "done" | "dismissed";

/**
 * Whether to ask this person: their own account (not an admin viewing as them, not a team member working in someone
 * else's workspace), at least a day old, and they have never answered or closed the card.
 */
export function shouldAsk(o: { joinedAt: Date | string | null | undefined; now?: number; prefs: UiPrefs; viewing?: unknown; actor?: unknown }): boolean {
  if (o.viewing || o.actor) return false;
  if (o.prefs.feedback) return false;
  const joined = o.joinedAt ? new Date(o.joinedAt).getTime() : NaN;
  if (!Number.isFinite(joined)) return false;
  return (o.now ?? Date.now()) - joined >= FEEDBACK_AFTER_MS;
}

export const FeedbackBody = z
  .object({
    rating: z.number().int().min(1, "Pick a rating from 1 to 5.").max(5, "Pick a rating from 1 to 5."),
    tags: z.array(z.enum(TAG_IDS)).max(FEEDBACK_TAG_MAX, `Pick up to ${FEEDBACK_TAG_MAX} topics.`).default([]),
    comment: z.string().trim().max(FEEDBACK_COMMENT_MAX, `Keep the comment to ${FEEDBACK_COMMENT_MAX} characters.`).default(""),
    source: z.enum(["web", "app"]).default("web"),
  })
  .strict();
export type FeedbackInput = z.infer<typeof FeedbackBody>;

/** Stored tags (JSON) back to known ids; anything unknown or malformed is dropped. */
export function parseTags(raw: string | null | undefined): FeedbackTag[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((t): t is FeedbackTag => (TAG_IDS as string[]).includes(t)) : [];
  } catch {
    return [];
  }
}
