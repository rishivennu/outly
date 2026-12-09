import "server-only";
import { db } from "../db";
import { agentEvent } from "./audit";
import { DEFAULT_SETTINGS, mergeSettings, parseHours, parsePermissions, parseReplyMode, type SettingsPatch } from "./settings-core";
import type { AgentSettingsView } from "./types";
import type { SettingsView } from "./views";

export { withinHours, nextOpening } from "./settings-core";

type Row = NonNullable<Awaited<ReturnType<typeof db.agentSettings.findUnique>>>;

function fromRow(row: Row | null): AgentSettingsView {
  if (!row) return { ...DEFAULT_SETTINGS, permissions: parsePermissions(null) };
  return {
    enabled: row.enabled,
    replyMode: parseReplyMode(row.replyMode),
    permissions: parsePermissions(row.permissions),
    hours: parseHours(row.hours),
    maxActionsDay: row.maxActionsDay,
    maxRepliesDay: row.maxRepliesDay,
    stoppedAt: row.stoppedAt,
    stopReason: row.stopReason,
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
  };
}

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
    next.permissions = { ...next.permissions, accounts: next.permissions.accounts.filter((id) => ok.has(id)) };
  }
  const data = {
    enabled: next.enabled,
    replyMode: next.replyMode,
    permissions: JSON.stringify(next.permissions),
    hours: next.hours ? JSON.stringify(next.hours) : null,
    maxActionsDay: next.maxActionsDay,
    maxRepliesDay: next.maxRepliesDay,
  };
  const row = await db.agentSettings.upsert({ where: { ownerId }, create: { ownerId, ...data }, update: data });
  const changed = Object.keys(patch);
  if (changed.length)
    await agentEvent(ownerId, { actorId, actor: "creator", type: "settings_changed", summary: `Agent settings changed: ${changed.join(", ")}.`, data: { keys: changed, replyMode: next.replyMode } });
  return settingsView(fromRow(row), row.updatedAt);
}

/** The owner's timezone (User.timezone), UTC when unreadable. */
export async function ownerTimezone(ownerId: string): Promise<string> {
  const u = await db.user.findUnique({ where: { id: ownerId }, select: { timezone: true } }).catch(() => null);
  const tz = u?.timezone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}
