import "server-only";
import { z } from "zod";
import { db } from "../db";
import { cached, invalidate } from "../cache";
import { HttpError } from "../http";
import { ownerIsSuperAdmin } from "../social/keys";

/**
 * R1562: the Editor tab's switch (Admin > Social platforms, "Studio sections"), Setting "editor:config". Ships OFF while
 * the Editor is built in rounds; a super admin who owns a studio sees the tab anyway, to try each round first.
 */
export const EDITOR_SETTING = "editor:config";
export const EditorSwitch = z.object({ on: z.boolean() }).strict();

export const editorOn = () =>
  cached(EDITOR_SETTING, 30_000, async (): Promise<boolean> => {
    const row = await db.setting.findUnique({ where: { key: EDITOR_SETTING } }).catch(() => null);
    if (!row) return false;
    try {
      return EditorSwitch.parse(JSON.parse(row.value)).on;
    } catch {
      return false;
    }
  });

export async function saveEditorSwitch(on: boolean) {
  const value = JSON.stringify({ on });
  await db.setting.upsert({ where: { key: EDITOR_SETTING }, create: { key: EDITOR_SETTING, value }, update: { value } });
  invalidate(EDITOR_SETTING);
  return on;
}

/** Whether this studio sees the Editor: the switch, or its owner is a super admin trying it. */
export async function editorOpenFor(ownerId: string): Promise<boolean> {
  if (await editorOn().catch(() => false)) return true;
  return ownerIsSuperAdmin(ownerId).catch(() => false);
}

/** For the Editor's API: a closed Editor answers as a page that does not exist. */
export async function assertEditor(ownerId: string) {
  if (!(await editorOpenFor(ownerId))) throw new HttpError(404, "We couldn't find that.", "NOT_FOUND");
}
