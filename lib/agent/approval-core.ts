/**
 * R1410 Outlly Agent: approvals bind to ONE exact action. The hash covers the kind, the account, the platform and
 * the full payload (per-target caption/title/hashtags + media ids + time for a post; comment id + text for a
 * reply). Approving re-computes the hash from the current state and refuses when anything moved.
 * Pure apart from node:crypto, so it runs in tests and on the server, never in the browser.
 */
import { createHash } from "node:crypto";
import type { WorkspaceRole } from "../team/roles";
import type { ApprovalKind, ApprovalStatus } from "./types";

/** JSON with sorted keys and no undefined values, so the same action always hashes the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalise(value));
}

function normalise(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : normalise(x)));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x === undefined) continue;
      out[k] = normalise(x);
    }
    return out;
  }
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") throw new Error("Not serialisable");
  return v;
}

export type ActionShape = { kind: ApprovalKind; accountId?: string | null; platform?: string | null; payload: unknown };

export function actionHash(a: ActionShape): string {
  const body = canonicalJson({ kind: a.kind, accountId: a.accountId ?? null, platform: a.platform ?? null, payload: a.payload });
  return createHash("sha256").update(body).digest("hex");
}

const HOUR = 3_600_000;
/** How long an approval request stays open when nothing else ends it sooner. */
export const APPROVAL_TTL_MS: Record<ApprovalKind, number> = {
  publish: 7 * 24 * HOUR,
  schedule: 7 * 24 * HOUR,
  caption: 7 * 24 * HOUR,
  clip: 7 * 24 * HOUR,
  comment_reply: 72 * HOUR,
  // DMs: the platform's 24 h window usually ends it first (windowEndsAt).
  dm_reply: 24 * HOUR,
  escalation: 14 * 24 * HOUR,
  decision: 7 * 24 * HOUR,
};

/**
 * Ends at the earliest of the kind's TTL, a DM window end, or (for a schedule) the time the post was meant to go
 * out: approving a schedule for a moment that already passed would publish at the wrong time.
 */
export function approvalExpiresAt(kind: ApprovalKind, now: Date, opts: { windowEndsAt?: Date | null; when?: Date | null } = {}): Date {
  let end = now.getTime() + APPROVAL_TTL_MS[kind];
  if (opts.windowEndsAt) end = Math.min(end, opts.windowEndsAt.getTime());
  if (kind === "schedule" && opts.when) end = Math.min(end, opts.when.getTime());
  return new Date(Math.max(end, now.getTime()));
}

/** Editors prepare; the owner and managers decide (same split as posts and replies, lib/team/roles.ts). */
export const canDecide = (role: WorkspaceRole) => role === "owner" || role === "manager";

export type DecisionCheck =
  | { ok: true }
  | { ok: false; code: "forbidden" | "not_pending" | "expired" | "changed"; message: string };

export function checkDecision(input: {
  approval: { status: ApprovalStatus | string; actionHash: string; expiresAt: Date | null };
  /** The action as it stands NOW (re-loaded from the DB), or null when the thing it points at is gone. */
  current: ActionShape | null;
  role: WorkspaceRole;
  now: Date;
  /** Approve executes; reject and request-changes only need the role and a pending request. */
  decision: "approve" | "reject" | "request_changes";
}): DecisionCheck {
  const { approval, current, role, now, decision } = input;
  if (!canDecide(role)) return { ok: false, code: "forbidden", message: "Only the owner or a manager can decide this." };
  if (approval.status !== "pending") return { ok: false, code: "not_pending", message: "This request was already decided." };
  if (approval.expiresAt && approval.expiresAt.getTime() <= now.getTime())
    return { ok: false, code: "expired", message: "This request expired. Ask the agent to prepare it again." };
  if (decision !== "approve") return { ok: true };
  if (!current) return { ok: false, code: "changed", message: "What this request pointed at is gone, so nothing was sent." };
  if (actionHash(current) !== approval.actionHash)
    return { ok: false, code: "changed", message: "This changed after the request was made. Review the new version first." };
  return { ok: true };
}
