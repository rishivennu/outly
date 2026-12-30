import "server-only";
import { db } from "./db";
import { parseUiPrefs, serializeUiPrefs, type UiPrefs } from "./nav-config";

/** R1291: the person's own UI preferences (User.uiPrefs). Always the real person, whichever workspace they are in. */
export async function readUiPrefs(userId: string): Promise<UiPrefs> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { uiPrefs: true } });
  return parseUiPrefs(u?.uiPrefs);
}

/**
 * Read, change, write. R1624: the write only lands on what was read, so two changes at once (two quick taps, two tabs)
 * are both kept; the last try writes anyway, a preference is never worth an error.
 */
export async function patchUiPrefs(userId: string, change: (p: UiPrefs) => UiPrefs): Promise<UiPrefs> {
  for (let i = 0; i < 4; i++) {
    const was = (await db.user.findUnique({ where: { id: userId }, select: { uiPrefs: true } }))?.uiPrefs ?? null;
    const next = change(parseUiPrefs(was));
    if ((await db.user.updateMany({ where: { id: userId, uiPrefs: was }, data: { uiPrefs: serializeUiPrefs(next) } })).count) return next;
  }
  const next = change(await readUiPrefs(userId));
  await db.user.update({ where: { id: userId }, data: { uiPrefs: serializeUiPrefs(next) } });
  return next;
}
