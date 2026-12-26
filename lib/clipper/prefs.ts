import "server-only";
import { db } from "../db";
import { DEFAULT_PREFS, prefsOf, type ClipPrefs } from "./modes-core";

/**
 * R1590: the Clipper choices a person keeps for their next video (mode, the AI switches per mode, the split, the
 * output frame, branding and music). Per person, not per workspace: a teammate's habits never change yours.
 */
const key = (userId: string) => `clipprefs:${userId}`;

export async function readClipPrefs(userId: string): Promise<ClipPrefs> {
  const row = await db.setting.findUnique({ where: { key: key(userId) } }).catch(() => null);
  if (!row) return prefsOf(DEFAULT_PREFS);
  try {
    return prefsOf(JSON.parse(row.value));
  } catch {
    return prefsOf(DEFAULT_PREFS);
  }
}

/** The whole set is sent and cleaned (prefsOf): a missing or bad field takes its default. */
export async function saveClipPrefs(userId: string, input: unknown): Promise<ClipPrefs> {
  const next = prefsOf(input);
  const value = JSON.stringify(next);
  await db.setting.upsert({ where: { key: key(userId) }, create: { key: key(userId), value }, update: { value } });
  return next;
}
