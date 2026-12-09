/**
 * R1410 Outlly Agent: parsing and checking AgentSettings. Pure, so the API, the engine and the tests share one
 * reading of the stored JSON. A broken stored value falls back to the defaults; it never grants more.
 */
import { z } from "zod";
import { PLATFORMS } from "../domain";
import { zoneParts } from "../retention/core";
import { DEFAULT_PERMISSIONS, MESSAGE_CATEGORIES, REPLY_MODES, type AgentHours, type AgentPermissions, type AgentSettingsView } from "./types";

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");

export const PermissionsInput = z.object({
  accounts: z.array(z.string().min(1).max(64)).max(100),
  platforms: z.array(z.enum(PLATFORMS)).max(PLATFORMS.length),
  drafts: z.boolean(),
  publishing: z.boolean(),
  commentReplies: z.boolean(),
  dmReplies: z.boolean(),
  dmAutopilot: z.boolean(),
  replyCategories: z.array(z.enum(MESSAGE_CATEGORIES)).max(MESSAGE_CATEGORIES.length),
});

export const HoursInput = z
  .object({ days: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one day.").max(7), start: HHMM, end: HHMM })
  .refine((h) => h.start !== h.end, "Start and end can't be the same time.");

export const SettingsInput = z.object({
  enabled: z.boolean(),
  replyMode: z.enum(REPLY_MODES),
  permissions: PermissionsInput.partial(),
  hours: HoursInput.nullable(),
  maxActionsDay: z.number().int().min(0).max(200),
  maxRepliesDay: z.number().int().min(0).max(500),
});
export type SettingsPatch = Partial<z.output<typeof SettingsInput>>;

export const DEFAULT_SETTINGS: AgentSettingsView = {
  enabled: true,
  replyMode: "suggest",
  permissions: DEFAULT_PERMISSIONS,
  hours: null,
  maxActionsDay: 20,
  maxRepliesDay: 20,
  stoppedAt: null,
  stopReason: null,
};

function json(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Stored permissions over the defaults, key by key: a bad key keeps its default, unknown keys are dropped. */
export function parsePermissions(raw: string | null | undefined): AgentPermissions {
  const o = json(raw);
  const out: AgentPermissions = { ...DEFAULT_PERMISSIONS, accounts: [...DEFAULT_PERMISSIONS.accounts], platforms: [...DEFAULT_PERMISSIONS.platforms], replyCategories: [...DEFAULT_PERMISSIONS.replyCategories] };
  if (!o || typeof o !== "object" || Array.isArray(o)) return out;
  const shape = PermissionsInput.shape;
  for (const k of Object.keys(shape) as (keyof AgentPermissions)[]) {
    const r = shape[k].safeParse((o as Record<string, unknown>)[k]);
    if (r.success) (out as Record<string, unknown>)[k] = r.data;
  }
  return out;
}

export function parseHours(raw: string | null | undefined): AgentHours {
  const r = HoursInput.safeParse(json(raw));
  return r.success ? { days: [...new Set(r.data.days)].sort(), start: r.data.start, end: r.data.end } : null;
}

export function parseReplyMode(raw: string | null | undefined): AgentSettingsView["replyMode"] {
  return (REPLY_MODES as readonly string[]).includes(raw ?? "") ? (raw as AgentSettingsView["replyMode"]) : "suggest";
}

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Inside the creator's operating hours (their timezone)? null hours = any time. A window that ends before it starts
 * runs overnight and belongs to the day it started on (Fri 22:00-02:00 covers Saturday 01:00).
 */
export function withinHours(settings: Pick<AgentSettingsView, "hours">, tz: string, now: Date): boolean {
  const h = settings.hours;
  if (!h) return true;
  const { day, hour, minute } = zoneParts(now, tz);
  const t = hour * 60 + minute;
  const s = mins(h.start);
  const e = mins(h.end);
  if (s < e) return h.days.includes(day) && t >= s && t < e;
  if (t >= s) return h.days.includes(day);
  return t < e && h.days.includes((day + 6) % 7);
}

/** When the window next opens (checked minute by minute over a week, in 15-minute steps). null = no window at all. */
export function nextOpening(settings: Pick<AgentSettingsView, "hours">, tz: string, now: Date): Date | null {
  if (!settings.hours) return now;
  const step = 15 * 60_000;
  const start = Math.ceil(now.getTime() / step) * step;
  for (let t = start; t < start + 8 * 864e5; t += step) if (withinHours(settings, tz, new Date(t))) return new Date(t);
  return null;
}

/** Merge a validated patch into the current settings (permissions merge key by key). */
export function mergeSettings(cur: AgentSettingsView, patch: SettingsPatch): AgentSettingsView {
  return {
    ...cur,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.replyMode !== undefined ? { replyMode: patch.replyMode } : {}),
    ...(patch.hours !== undefined ? { hours: patch.hours ? { days: [...new Set(patch.hours.days)].sort(), start: patch.hours.start, end: patch.hours.end } : null } : {}),
    ...(patch.maxActionsDay !== undefined ? { maxActionsDay: patch.maxActionsDay } : {}),
    ...(patch.maxRepliesDay !== undefined ? { maxRepliesDay: patch.maxRepliesDay } : {}),
    permissions: { ...cur.permissions, ...(patch.permissions ?? {}) },
  };
}
