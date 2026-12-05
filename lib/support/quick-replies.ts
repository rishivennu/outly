import "server-only";
import { db } from "../db";
import type { AdminSession } from "../admin/auth";
import { applyOp, mergeReplies, parseStore, QR_STORE_KEY, QrError, type QrOp, type QrStore, type QuickReply } from "./quick-replies-core";

/**
 * R1380: the team's quick replies live in one Setting row (QR_STORE_KEY), shared by every specialist. Outlly's
 * own templates are in the code and never stored, so they are there even with an empty or broken row.
 *
 * Two specialists can save at the same moment: each change is applied to the row it read and written only if the
 * row is still the one it read (compare and swap), retried a few times, so neither save quietly undoes the other.
 */
async function read(): Promise<{ raw: string | null; store: QrStore }> {
  const row = await db.setting.findUnique({ where: { key: QR_STORE_KEY }, select: { value: true } });
  return { raw: row?.value ?? null, store: parseStore(row?.value ?? null) };
}

export async function quickReplies(): Promise<QuickReply[]> {
  try {
    return mergeReplies((await read()).store);
  } catch (e) {
    console.error("[quick-replies]", e);
    return mergeReplies(parseStore(null));
  }
}

export async function changeQuickReplies(admin: AdminSession, op: QrOp): Promise<{ id: string; replies: QuickReply[] }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { raw, store } = await read();
    const next = applyOp(store, op, admin.name);
    const value = JSON.stringify(next.store);
    let won = false;
    if (raw == null) {
      // Only "someone created the row first" (unique key, P2002) is a lost race; any other failure is a real error.
      won = await db.setting
        .create({ data: { key: QR_STORE_KEY, value } })
        .then(() => true)
        .catch((e: unknown) => {
          if ((e as { code?: string } | null)?.code === "P2002") return false;
          throw e;
        });
    } else {
      won = (await db.setting.updateMany({ where: { key: QR_STORE_KEY, value: raw }, data: { value } })).count === 1;
    }
    if (!won) continue;
    await db.auditLog
      .create({ data: { actor: admin.login.slice(0, 120), actorRole: admin.role, action: `live.reply_${op.op}`, targetType: "live_reply", targetId: next.id, before: null, after: null, note: "" } })
      .catch((e) => console.error("[audit]", e));
    return { id: next.id, replies: mergeReplies(next.store) };
  }
  throw new QrError("Someone else was saving templates at the same time. Try again.", 409);
}
