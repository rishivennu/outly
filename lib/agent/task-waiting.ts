import "server-only";
import { db } from "../db";

/**
 * R1569: what a new request does to work that is still waiting in the same chat.
 *
 * A request that changes something replaces everything of the asker's own that is waiting for an answer or a yes:
 * one change at a time is on the table, so a later "yes" can only mean the newest one.
 * A question that only reads (show my top posts, how is my export going) leaves a change that is waiting for a yes
 * where it is: captions that are already written, an Editor change that is already worked out. The lookup answers,
 * and the next yes still finds the change. The asker's own question that was waiting for an answer is dropped
 * either way: they have moved on from it.
 *
 * A chat can be shared (the owner reaches every task in it). What another person left waiting is never touched
 * here: it stays theirs to approve or cancel.
 */
type Waiting = { id: string; conversationId: string | null; actorId: string | null; status: string; operationId: string | null };

const CANCELLED = { status: "cancelled", question: null, replies: null } as const;
const WAITING = ["planning", "awaiting_clarification", "awaiting_approval", "needs_permission", "needs_attention"];

/**
 * `open` is the newest open task the asker can reach in the chat (it can be someone else's, and it can be running).
 * `askerId` is the person making the new request; left out, it is taken to be whoever `open` belongs to.
 */
export async function makeRoom(ownerId: string, open: Waiting | null, reads: boolean, askerId?: string | null): Promise<void> {
  if (!open) return;
  const asker = askerId === undefined ? open.actorId : askerId;
  const own = open.actorId === asker && WAITING.includes(open.status);
  if (reads && !(own && open.status === "awaiting_clarification")) return;
  // A lookup that asked "which post?", or someone else's task, can have an older change of the asker's behind it.
  const behind =
    !reads && open.conversationId
      ? await db.agentTask.findMany({ where: { ownerId, conversationId: open.conversationId, actorId: asker, status: { in: WAITING }, NOT: { id: open.id } }, select: { id: true, operationId: true }, take: 20 })
      : [];
  const all = [...(own ? [{ id: open.id, operationId: open.operationId }] : []), ...behind];
  if (!all.length) return;
  const operations = all.map((t) => t.operationId).filter((id): id is string => !!id);
  if (operations.length) await db.agentOperation.updateMany({ where: { id: { in: operations }, ownerId, status: { in: ["preview", "preparing"] } }, data: { status: "superseded", idemKey: null } });
  await db.agentTask.updateMany({ where: { id: { in: all.map((t) => t.id) }, ownerId, actorId: asker, status: { in: WAITING } }, data: { ...CANCELLED, finishedAt: new Date() } });
}
