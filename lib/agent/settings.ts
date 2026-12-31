import "server-only";
import { db } from "../db";
import { agentEvent } from "./audit";
import { DEFAULT_SETTINGS, clampAutoMax, mergeSettings, parseAutonomy, parseHours, parsePermissions, parsePrefs, parseReplyMode, type SettingsPatch } from "./settings-core";
import { NO_ACCOUNT } from "./policy-core";
import { liveScope, parseScope } from "./scope-core";
import type { AgentPrefs, AgentSettingsView } from "./types";
import type { SettingsView } from "./views";

export { withinHours, nextOpening } from "./settings-core";

type Row = NonNullable<Awaited<ReturnType<typeof db.agentSettings.findUnique>>>;

function fromRow(row: Row | null): AgentSettingsView {
  if (!row) return { ...DEFAULT_SETTINGS, permissions: parsePermissions(null), preferences: parsePrefs(null) };
  return {
    enabled: row.enabled,
    replyMode: parseReplyMode(row.replyMode),
    permissions: parsePermissions(row.permissions),
    hours: parseHours(row.hours),
    maxActionsDay: row.maxActionsDay,
    maxRepliesDay: row.maxRepliesDay,
    stoppedAt: row.stoppedAt,
    stopReason: row.stopReason,
    autonomy: parseAutonomy(row.autonomy),
    autoMaxPosts: clampAutoMax(row.autoMaxPosts),
    preferences: parsePrefs(row.preferences),
  };
}

/** The owner's settings, or the defaults when they never saved any. Never writes. */
export async function getAgentSettings(ownerId: string): Promise<AgentSettingsView> {
  const row = await db.agentSettings.findUnique({ where: { ownerId } });
  return fromRow(row);
}

export async function settingsUpdatedAt(ownerId: string): Promise<Date | null> {
  const row = await db.agentSettings.findUnique({ where: { ownerId }, select: { updatedAt: true } });
  return row?.updatedAt ?? null;
}

export function settingsView(view: AgentSettingsView, updatedAt: Date | null): SettingsView {
  return {
    enabled: view.enabled,
    replyMode: view.replyMode,
    permissions: view.permissions,
    hours: view.hours,
    maxActionsDay: view.maxActionsDay,
    maxRepliesDay: view.maxRepliesDay,
    stoppedAt: view.stoppedAt ? view.stoppedAt.toISOString() : null,
    stopReason: view.stopReason,
    updatedAt: updatedAt ? updatedAt.toISOString() : null,
    autonomy: view.autonomy,
    autoMaxPosts: view.autoMaxPosts,
    preferences: view.preferences,
  };
}

const hasPrefs = (p: AgentPrefs) => !!(p.cta || p.hashtags.length || p.times.length || p.accounts.length || p.captionLanguage);

/**
 * Saves a validated patch (SettingsInput via parsePatch). Account ids are re-checked against the owner's own
 * accounts, so a forged id is dropped, never stored. The stop fields are not editable here (emergency stop/reactivate).
 */
export async function saveAgentSettings(ownerId: string, actorId: string, patch: SettingsPatch): Promise<SettingsView> {
  const cur = await getAgentSettings(ownerId);
  const next = mergeSettings(cur, patch);
  if (patch.permissions?.accounts) {
    const owned = await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: next.permissions.accounts } }, select: { id: true } });
    const ok = new Set(owned.map((a) => a.id));
    const kept = next.permissions.accounts.filter((id) => ok.has(id));
    // R1574: a list of only unknown ids would read as "every account" once emptied: it keeps the id no account has.
    next.permissions = { ...next.permissions, accounts: kept.length || !patch.permissions.accounts.length ? kept : [NO_ACCOUNT] };
  }
  if (patch.permissions?.grants) {
    const ids = Object.keys(patch.permissions.grants);
    const owned = new Set((await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: ids } }, select: { id: true } })).map((a) => a.id));
    next.permissions = { ...next.permissions, grants: Object.fromEntries(Object.entries(patch.permissions.grants).filter(([id]) => owned.has(id)).map(([id, ops]) => [id, [...new Set(ops)]])) };
  }
  if (patch.preferences?.accounts) {
    // R1568: a preferred account has to be one of the owner's own, like the permissions list above.
    const owned = await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: next.preferences.accounts } }, select: { id: true } });
    const ok = new Set(owned.map((a) => a.id));
    next.preferences = { ...next.preferences, accounts: next.preferences.accounts.filter((id) => ok.has(id)) };
  }
  const data = {
    enabled: next.enabled,
    replyMode: next.replyMode,
    permissions: JSON.stringify(next.permissions),
    hours: next.hours ? JSON.stringify(next.hours) : null,
    maxActionsDay: next.maxActionsDay,
    maxRepliesDay: next.maxRepliesDay,
    autonomy: next.autonomy,
    autoMaxPosts: next.autoMaxPosts,
    preferences: hasPrefs(next.preferences) ? JSON.stringify(next.preferences) : null,
  };
  const row = await db.agentSettings.upsert({ where: { ownerId }, create: { ownerId, ...data }, update: data });
  const changed = Object.keys(patch);
  // Which keys changed, never what was saved: a CTA or a hashtag list stays out of the event log.
  if (changed.length)
    await agentEvent(ownerId, { actorId, actor: "creator", type: "settings_changed", summary: `Agent settings changed: ${changed.join(", ")}.`, data: { keys: changed, replyMode: next.replyMode, autonomy: next.autonomy, ...(patch.preferences ? { preferences: Object.keys(patch.preferences) } : {}) } });
  return settingsView(fromRow(row), row.updatedAt);
}

/**
 * R1568: saves what the creator asked the agent to remember ("remember this CTA: ..."), and only that. Used by the
 * chat (lib/agent/task.ts); the settings form goes through saveAgentSettings. Returns the preferences as saved.
 */
export async function savePreferences(ownerId: string, actorId: string, patch: Partial<AgentPrefs>): Promise<AgentPrefs> {
  const view = await saveAgentSettings(ownerId, actorId, { preferences: patch });
  return view.preferences;
}

/** The owner's timezone (User.timezone), UTC when it is not a valid zone. R1619: a failed read throws, never a silent UTC. */
export async function ownerTimezone(ownerId: string): Promise<string> {
  const u = await db.user.findUnique({ where: { id: ownerId }, select: { timezone: true } });
  const tz = u?.timezone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/**
 * R1574: the accounts one chat works on (AgentConversation.accountIds), or null for every account the agent may use.
 * Kept to the owner's accounts that still exist (and the teammate's scope when given); a chat whose picked accounts
 * are all gone gets [NO_ACCOUNT], never null. Use it with narrowToPick: it narrows the settings, never grants.
 */
export async function conversationScope(ownerId: string, conversationId: string, scope: readonly string[] | null = null): Promise<string[] | null> {
  const c = await db.agentConversation.findFirst({ where: { id: conversationId, ownerId }, select: { accountIds: true } });
  const stored = parseScope(c?.accountIds);
  if (!stored) return null;
  const owned = await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: stored } }, select: { id: true } });
  return liveScope(stored, new Set(owned.map((a) => a.id).filter((id) => !scope || scope.includes(id))));
}
