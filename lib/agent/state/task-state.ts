import "server-only";
import { db } from "../../db";
import type { TaskState } from "../contract";
import { parseTaskState, serializeState } from "./task-state-core";

/** R1595: the chat's task state, owner-scoped. Unreadable or missing = null (a fresh chat). */
export async function loadTaskState(ownerId: string, conversationId: string | null): Promise<TaskState | null> {
  if (!conversationId) return null;
  const c = await db.agentConversation.findFirst({ where: { id: conversationId, ownerId }, select: { taskState: true } });
  return parseTaskState(c?.taskState);
}

export async function saveTaskState(ownerId: string, conversationId: string | null, s: TaskState): Promise<void> {
  if (!conversationId) return;
  await db.agentConversation.updateMany({ where: { id: conversationId, ownerId }, data: { taskState: serializeState(s) } });
}
