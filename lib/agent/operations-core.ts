/**
 * R1628: what each thing the agent does may touch, and the permission it needs. Pure, one table. The preview is
 * checked against it when its rows are built and again when they are written, so an approved caption change can never
 * reach a date, and a move can never reach a caption, whatever the understanding step got wrong.
 */
import { agentMayUse, type AccountLimits } from "./policy-core";
import type { Action } from "./intent-core";
import type { AgentPermissions } from "./types";

export const OP_PERMS = ["read", "edit_captions", "schedule", "publish", "delete", "reply"] as const;
export type OpPerm = (typeof OP_PERMS)[number];
export const isOpPerm = (s: unknown): s is OpPerm => typeof s === "string" && (OP_PERMS as readonly string[]).includes(s);

export const PERM_LABEL: Record<OpPerm, string> = {
  read: "See posts",
  edit_captions: "Edit captions, titles and hashtags",
  schedule: "Change posting times",
  publish: "Send posts",
  delete: "Delete posts",
  reply: "Reply to comments",
};

type Contract = { perm: OpPerm; fields: readonly string[] };
const WORDS = ["caption", "description"] as const;
const CONTRACTS: Record<Action, Contract> = {
  list: { perm: "read", fields: [] },
  check_schedule: { perm: "read", fields: [] },
  append_caption: { perm: "edit_captions", fields: WORDS },
  prepend_caption: { perm: "edit_captions", fields: WORDS },
  remove_caption: { perm: "edit_captions", fields: WORDS },
  replace_caption: { perm: "edit_captions", fields: WORDS },
  set_caption: { perm: "edit_captions", fields: WORDS },
  // X keeps its hashtags inside the post's words, so there the words are the field.
  add_hashtags: { perm: "edit_captions", fields: ["hashtags", ...WORDS] },
  remove_hashtags: { perm: "edit_captions", fields: ["hashtags", ...WORDS] },
  generate_hashtags: { perm: "edit_captions", fields: ["hashtags"] },
  set_title: { perm: "edit_captions", fields: ["title"] },
  generate_captions: { perm: "edit_captions", fields: [...WORDS, "title", "hashtags"] },
  rewrite_captions: { perm: "edit_captions", fields: WORDS },
  reschedule: { perm: "schedule", fields: ["scheduledAt"] },
  redistribute: { perm: "schedule", fields: ["scheduledAt"] },
  unschedule: { perm: "schedule", fields: ["status"] },
  retry_failed: { perm: "publish", fields: ["publish"] },
  repurpose_best: { perm: "edit_captions", fields: ["draft"] },
};

export const contractOf = (action: string | null | undefined): Contract | null => (action && Object.hasOwn(CONTRACTS, action) ? CONTRACTS[action as Action] : null);
export const permOf = (action: string | null | undefined): OpPerm => contractOf(action)?.perm ?? "read";

/** `withTags`: the creator asked for new hashtags along with the rewrite, so that field is part of what they approve. */
export function mayWrite(action: string, field: string, o: { withTags?: boolean } = {}): boolean {
  const c = contractOf(action);
  return !!c && (c.fields.includes(field) || (!!o.withTags && action === "rewrite_captions" && field === "hashtags"));
}
export const OUTSIDE_CONTRACT = "This is not part of what you approved, so it was left as it is.";

/** A yes for one task only: these accounts, this kind of change. Kept with the task, never in the settings. */
export type OnceGrant = { op: OpPerm; accounts: string[]; flag?: boolean };

/**
 * May the agent do `op` on this account? The member's own scope always comes first. Then the settings' account list
 * (every kind of change, as before), an account allowed for this kind of change only, or this task's one-time yes.
 * Being allowed to change something always includes seeing it.
 */
export function agentMayDo(scope: readonly string[] | null | undefined, permissions: (AccountLimits & Pick<AgentPermissions, "grants">) | null | undefined, a: { id: string | null | undefined; platform: string }, op: OpPerm, once?: OnceGrant | null): boolean {
  if (scope && !(a.id && scope.includes(a.id))) return false;
  if (agentMayUse(scope, permissions, a)) return true;
  if (!a.id) return false;
  const has = (held: readonly OpPerm[]) => held.includes(op) || (op === "read" && held.length > 0);
  if (has(permissions?.grants?.[a.id] ?? [])) return true;
  return !!once && once.accounts.includes(a.id) && has([once.op]);
}
