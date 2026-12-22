import { US } from "./doc-core";

/**
 * R1564: the Editor's monthly export minutes, as numbers only (the admin's pricing screen, the export window and
 * the server all read them from here).
 *
 * Plan.editorMinutes = 0 means the default for that plan below; any other plan gets the fallback. An export costs
 * its own length in whole minutes, rounded up, at least one. Minutes are held when an export is queued and given
 * back when it fails or is cancelled (lib/editor/export.ts).
 */
export const EDITOR_MINUTES_DEFAULT: Record<string, number> = { free: 10, starter: 60, creator: 120, studio: 300, "pro-manager": 600 };
export const EDITOR_MINUTES_FALLBACK = 60;

export function editorMinutesFor(planSlug: string | null | undefined, stored: number | null | undefined): number {
  if (typeof stored === "number" && Number.isFinite(stored) && stored > 0) return Math.floor(stored);
  return EDITOR_MINUTES_DEFAULT[planSlug ?? ""] ?? EDITOR_MINUTES_FALLBACK;
}

/** What one export costs: its length in whole minutes, rounded up, at least one. */
export const exportMinutes = (durationUs: number) => Math.max(1, Math.ceil(durationUs / (60 * US)));
