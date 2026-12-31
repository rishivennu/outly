/**
 * R1410 Outlly Agent: parsing and checking AgentSettings. Pure, so the API, the engine and the tests share one
 * reading of the stored JSON. A broken stored value falls back to the defaults; it never grants more.
 */
import { z } from "zod";
import { PLATFORMS } from "../domain";
import { zoneParts } from "../retention/core";
import { CAPTION_LANGUAGES } from "../ai/adapt-core";
import { OP_PERMS } from "./operations-core";
import { CAPTION_ACTIONS } from "./task-core";
import { AUTONOMY, DEFAULT_PERMISSIONS, MESSAGE_CATEGORIES, REPLY_MODES, type AgentHours, type AgentPermissions, type AgentPrefs, type AgentSettingsView, type Autonomy } from "./types";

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
  editCaptions: z.boolean(),
  manageSchedules: z.boolean(),
  grants: z.record(z.string().min(1).max(64), z.array(z.enum(OP_PERMS)).min(1).max(OP_PERMS.length)).refine((g) => Object.keys(g).length <= 100, "Too many accounts.").optional(),
});

export const HoursInput = z
  .object({ days: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one day.").max(7), start: HHMM, end: HHMM })
  .refine((h) => h.start !== h.end, "Start and end can't be the same time.");

/** R1568: the most posts an auto-run change may touch, as the settings offer it. */
export const AUTO_MAX_POSTS = { min: 1, max: 50, default: 10 } as const;
export const AUTONOMY_LABEL: Record<Autonomy, string> = { ask: "Ask before every change", auto_reversible: "Auto-run reversible edits" };

/** R1568: what the agent remembers for the creator. Every key is optional in a patch; a key that is sent replaces the saved one. */
export const PrefsInput = z.object({
  cta: z.string().trim().max(500).nullable(),
  hashtags: z.array(z.string().trim().min(1).max(80)).max(30),
  times: z.array(HHMM).max(6),
  accounts: z.array(z.string().min(1).max(64)).max(20),
  captionLanguage: z.enum(CAPTION_LANGUAGES),
});
export const EMPTY_PREFS: AgentPrefs = { cta: null, hashtags: [], times: [], accounts: [] };

export const SettingsInput = z.object({
  enabled: z.boolean(),
  replyMode: z.enum(REPLY_MODES),
  permissions: PermissionsInput.partial(),
  hours: HoursInput.nullable(),
  maxActionsDay: z.number().int().min(0).max(200),
  maxRepliesDay: z.number().int().min(0).max(500),
  autonomy: z.enum(AUTONOMY),
  autoMaxPosts: z.number().int().min(AUTO_MAX_POSTS.min).max(AUTO_MAX_POSTS.max),
  preferences: PrefsInput.partial(),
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
  autonomy: "ask",
  autoMaxPosts: AUTO_MAX_POSTS.default,
  preferences: EMPTY_PREFS,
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
    if (r.success && r.data !== undefined) (out as Record<string, unknown>)[k] = r.data;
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

/** R1568: anything unreadable is "ask", so a broken value never lets the agent act on its own. */
export function parseAutonomy(raw: string | null | undefined): Autonomy {
  return (AUTONOMY as readonly string[]).includes(raw ?? "") ? (raw as Autonomy) : "ask";
}

export const clampAutoMax = (n: number | null | undefined): number =>
  Number.isFinite(n) ? Math.min(AUTO_MAX_POSTS.max, Math.max(AUTO_MAX_POSTS.min, Math.round(n as number))) : AUTO_MAX_POSTS.default;

const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

/** R1568: stored preferences, key by key: a bad key is empty, unknown keys are dropped. */
export function parsePrefs(raw: string | null | undefined): AgentPrefs {
  const o = json(raw);
  const out: AgentPrefs = { cta: null, hashtags: [], times: [], accounts: [] };
  if (!o || typeof o !== "object" || Array.isArray(o)) return out;
  const v = o as Record<string, unknown>;
  const cta = PrefsInput.shape.cta.safeParse(v.cta);
  if (cta.success) out.cta = cta.data || null;
  const tags = PrefsInput.shape.hashtags.safeParse(v.hashtags);
  if (tags.success) out.hashtags = uniq(tags.data);
  const times = PrefsInput.shape.times.safeParse(v.times);
  if (times.success) out.times = uniq(times.data).sort();
  const accounts = PrefsInput.shape.accounts.safeParse(v.accounts);
  if (accounts.success) out.accounts = uniq(accounts.data);
  const language = PrefsInput.shape.captionLanguage.safeParse(v.captionLanguage);
  if (language.success && language.data !== "video") out.captionLanguage = language.data;
  return out;
}

/** R1568: a patch over the saved preferences. Only the keys that were sent change. */
export function mergePrefs(cur: AgentPrefs, patch: Partial<AgentPrefs> | undefined): AgentPrefs {
  if (!patch) return cur;
  const language = patch.captionLanguage !== undefined ? patch.captionLanguage : cur.captionLanguage;
  return {
    ...(language && language !== "video" ? { captionLanguage: language } : {}),
    cta: patch.cta !== undefined ? patch.cta?.trim() || null : cur.cta,
    hashtags: patch.hashtags !== undefined ? uniq(patch.hashtags).slice(0, 30) : cur.hashtags,
    times: patch.times !== undefined ? uniq(patch.times).sort().slice(0, 6) : cur.times,
    accounts: patch.accounts !== undefined ? uniq(patch.accounts).slice(0, 20) : cur.accounts,
  };
}

/** R1568: the changes "Auto-run reversible edits" covers: words on a post (caption, hashtags, title) and its time. R1588: and a spread over days (undoable). */
export const AUTO_ACTIONS: readonly string[] = [...CAPTION_ACTIONS, "reschedule", "redistribute"];

/**
 * R1568: may this previewed change be applied without a yes? Only when the creator turned the level on, the change
 * is one of AUTO_ACTIONS, it is not high risk, it touches no more posts than they allowed, and none of those posts
 * has a teammate's approval that the change would reset. Everything else asks:
 * a retry, taking posts off the schedule, AI-written captions, a new draft, and any change that is too big.
 */
export function mayAutoRun(s: Pick<AgentSettingsView, "autonomy" | "autoMaxPosts">, o: { action: string | null; risk: string; posts: number; reapprove?: number }): boolean {
  if (s.autonomy !== "auto_reversible") return false;
  // Posts a teammate approved would need approving again: that is never done without a yes.
  if ((o.reapprove ?? 0) > 0) return false;
  if (!o.action || !AUTO_ACTIONS.includes(o.action)) return false;
  if (o.risk !== "reversible") return false;
  return o.posts > 0 && o.posts <= clampAutoMax(s.autoMaxPosts);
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
    ...(patch.autonomy !== undefined ? { autonomy: patch.autonomy } : {}),
    ...(patch.autoMaxPosts !== undefined ? { autoMaxPosts: clampAutoMax(patch.autoMaxPosts) } : {}),
    permissions: { ...cur.permissions, ...(patch.permissions ?? {}) },
    preferences: mergePrefs(cur.preferences, patch.preferences),
  };
}
