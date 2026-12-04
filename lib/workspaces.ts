import "server-only";
import { db } from "./db";
import { parseScope, type Scope } from "./profiles-core";
import { hasPerk } from "./billing/plan-rules";
import { entitlements } from "./billing/entitlements";
import { isWorkspaceKey, sortWorkspaces, visibleWorkspaces, type WorkspaceRow, type WorkspaceView } from "./workspaces-core";

/**
 * R1373: the server side of workspaces (rules in ./workspaces-core.ts). Rows are the owner's client brand profiles
 * (R1246): scopeKey is the workspace key, accountIds the accounts it covers. Every read filters by ownerId, so one
 * studio never sees another's workspaces.
 */

const WORKSPACES_MAX = 50;
const row = (r: { scopeKey: string; name: string | null; accountIds: string | null }): WorkspaceRow => ({ key: r.scopeKey, name: r.name?.trim() || r.scopeKey, accountIds: parseScope(r.accountIds) ?? [] });
const SELECT = { scopeKey: true, name: true, accountIds: true } as const;

/** Every workspace this owner has made, by name. */
export async function listWorkspaces(ownerId: string): Promise<WorkspaceRow[]> {
  const rows = await db.brandProfile.findMany({ where: { ownerId, NOT: { scopeKey: "" } }, select: SELECT, take: WORKSPACES_MAX });
  return sortWorkspaces(rows.map(row));
}

/* The plan check. getCurrentUser asks it on every request made inside a workspace, so the answer is kept for a
   minute per instance instead of reading the plan (several queries) each time. A switch or the settings card reads
   the plan itself and writes the fresh answer here, so an upgrade works at once and a downgrade within the minute. */
const GATE_MS = 60_000;
const GATE_MAX = 2000;
const g = globalThis as unknown as { __outllyWspGate?: Map<string, { at: number; ok: boolean }> };
const gate = (g.__outllyWspGate ??= new Map());

/** Fresh from the plan: does it include switching the studio into a workspace? Also refreshes the kept answer. */
export async function workspacesOnPlan(ownerId: string): Promise<{ ok: boolean; planName: string }> {
  const e = await entitlements(ownerId);
  const ok = hasPerk(e, "workspaces");
  gate.delete(ownerId);
  gate.set(ownerId, { at: Date.now(), ok });
  if (gate.size > GATE_MAX) gate.delete(gate.keys().next().value as string);
  return { ok, planName: e.planName };
}

/** The same answer, at most a minute old. */
export async function canUseWorkspaces(ownerId: string): Promise<boolean> {
  const kept = gate.get(ownerId);
  if (kept && Date.now() - kept.at < GATE_MS) return kept.ok;
  return (await workspacesOnPlan(ownerId)).ok;
}

/** Test hook: forget every kept plan answer. */
export const forgetWorkspaceGate = () => gate.clear();

/**
 * The workspace a cookie names, when it is this owner's and their plan includes workspaces. Null otherwise, and the
 * request then sees the whole studio exactly as it does with no cookie: a stale, forged or lapsed pick is ignored.
 */
export async function resolveWorkspace(ownerId: string, key: string | null | undefined): Promise<WorkspaceRow | null> {
  if (!isWorkspaceKey(key)) return null;
  const [found, ok] = await Promise.all([db.brandProfile.findUnique({ where: { ownerId_scopeKey: { ownerId, scopeKey: key } }, select: SELECT }), canUseWorkspaces(ownerId)]);
  return found && found.scopeKey !== "" && ok ? row(found) : null;
}

const view = (w: WorkspaceRow, base: Scope): WorkspaceView => ({ key: w.key, name: w.name, accounts: base === null ? w.accountIds.length : w.accountIds.filter((id) => base.includes(id)).length });

/**
 * What the bar at the top of the studio needs: the workspaces this person can switch into and whether the plan lets
 * them. One small query for an owner with no workspaces (most people); the plan is only looked at when there are some.
 */
export async function studioWorkspaces(user: { id: string; scope: Scope; baseScope?: Scope }): Promise<{ list: WorkspaceView[]; canSwitch: boolean }> {
  const base = user.baseScope === undefined ? user.scope : user.baseScope;
  const mine = visibleWorkspaces(await listWorkspaces(user.id), base);
  if (!mine.length) return { list: [], canSwitch: false };
  return { list: mine.map((w) => view(w, base)), canSwitch: await canUseWorkspaces(user.id) };
}

/** The workspace list with the plan read fresh (the settings card and the switch route). */
export async function workspacesFor(user: { id: string; scope: Scope; baseScope?: Scope }) {
  const base = user.baseScope === undefined ? user.scope : user.baseScope;
  const [all, plan] = await Promise.all([listWorkspaces(user.id), workspacesOnPlan(user.id)]);
  const mine = visibleWorkspaces(all, base);
  return { rows: mine, list: mine.map((w) => view(w, base)), canSwitch: plan.ok, planName: plan.planName };
}
