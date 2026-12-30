import { z } from "zod";
import { CATEGORIES, EVENTS, FREQS, GREET_SLOTS, LEADS, MUTE_FOREVER, VIEW_PICKS, validTime } from "./notify-core";
import { MILESTONE_MODES } from "./milestones/core";

const bool = z.boolean().optional();
const CATEGORY = z.enum(CATEGORIES.map((c) => c.id) as [string, ...string[]]);
const YEAR = 366 * 864e5;
/**
 * What Settings > Notifications may send: one change at a time, so every key is optional. R1623: a record keyed by an
 * enum wants EVERY key in Zod 4, which turned each single switch into a 400; a partial record takes just the one.
 */
export const NotifyPatchInput = z.object({
  all: bool,
  category: z.object({ id: CATEGORY, on: z.boolean() }).optional(),
  ev: z.partialRecord(z.enum(EVENTS as unknown as [string, ...string[]]), z.boolean()).optional(),
  lead: z.number().refine((n) => (LEADS as readonly number[]).includes(n), "Pick one of the options").optional(),
  ch: z.object({ push: bool, inApp: bool, email: bool }).optional(),
  quiet: z.object({ on: bool, urgent: bool, start: z.string().refine(validTime, "Use HH:MM").optional(), end: z.string().refine(validTime, "Use HH:MM").optional() }).optional(),
  // 1141: the assistant's own nudges (greetings per slot, inactivity, growth tips, summaries).
  assist: z.object({ greet: z.partialRecord(z.enum(GREET_SLOTS as unknown as [string, ...string[]]), z.boolean()).optional(), inactivity: bool, growth: bool, summary: bool }).optional(),
  // R1623: how often a group speaks, which view counts, which platform or account, and the mute.
  freq: z.object({ id: CATEGORY, every: z.enum(FREQS) }).optional(),
  ms: z.object({ mode: z.enum(MILESTONE_MODES).optional(), views: z.array(z.number().refine((n) => VIEW_PICKS.includes(n), "Pick one of the options")).max(VIEW_PICKS.length).optional() }).optional(),
  source: z.object({ platform: z.string().min(1).max(30).optional(), account: z.string().min(1).max(40).optional(), on: z.boolean() }).optional(),
  mute: z.union([z.null(), z.literal(MUTE_FOREVER), z.iso.datetime().refine((s) => Date.parse(s) > Date.now() && Date.parse(s) < Date.now() + YEAR, "Pick a time ahead")]).optional(),
});
