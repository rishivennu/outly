import type { z } from "zod";

/**
 * R1354: a PATCH body parsed against an object schema, keeping only the keys the caller sent.
 *
 * Zod 4's `.partial()` still fills every `.default()` for a key that is missing, so
 * `PlanInput.partial().parse({ quotaPolicy: "both" })` came back with postLimit 0, maxUploadMb 0, burnCaptions true
 * and the rest, and the update wrote all of them (it reset the Free plan's limits on 2 Dec 2026). Every check still
 * runs on the keys that were sent; only the filled-in defaults are dropped.
 */
export function parsePatch<S extends z.ZodObject>(schema: S, input: unknown): Partial<z.output<S>> {
  return sentOnly(schema.partial().parse(input) as Partial<z.output<S>>, input);
}

/** `parsed` without the keys `input` does not have as its own (the defaults Zod filled in). */
export function sentOnly<T extends object>(parsed: T, input: unknown): Partial<T> {
  const sent = input !== null && typeof input === "object" && !Array.isArray(input) ? input : {};
  return Object.fromEntries(Object.entries(parsed).filter(([k]) => Object.prototype.hasOwnProperty.call(sent, k))) as Partial<T>;
}
