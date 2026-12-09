/**
 * R1410 Outlly Agent, admin side: the pure parts of Admin > Agent (window parsing, grouping failure reasons,
 * reading a platform from a step input, merging a config change). No DB, no server imports.
 * The admin view carries counts, statuses, ids, masked emails, error codes and cost only: never message text,
 * reply bodies, comment text, captions or prompts.
 */
import type { AgentConfig } from "./config";

export const AGENT_WINDOWS = ["24h", "7d", "30d"] as const;
export type AgentWindow = (typeof AGENT_WINDOWS)[number];
export const WINDOW_LABEL: Record<AgentWindow, string> = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days" };
const WINDOW_MS: Record<AgentWindow, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };

export const parseWindow = (raw: string | null | undefined): AgentWindow => ((AGENT_WINDOWS as readonly string[]).includes(raw ?? "") ? (raw as AgentWindow) : "7d");
export const windowStart = (w: AgentWindow, now: Date) => new Date(now.getTime() - WINDOW_MS[w]);

export const REASON_MAX = 120;

/**
 * A step error as an admin may see it: one line, at most 120 characters, with anything that could carry a person's
 * details or content swapped for a placeholder (links, emails, @handles, quoted text, long numbers and ids).
 */
export function clipReason(raw: string | null | undefined): string {
  if (!raw) return "No reason recorded";
  const s = raw
    .replace(/\s+/g, " ")
    .replace(/https?:\/\/\S+/gi, "<link>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/@[\w.]{2,}/g, "<handle>")
    .replace(/"[^"]*"|“[^”]*”|'[^'\s][^']{2,}'/g, "<text>")
    .replace(/\b[a-z0-9]{20,}\b/gi, "<id>")
    .replace(/\d{4,}/g, "<n>")
    .trim();
  if (!s) return "No reason recorded";
  return s.length > REASON_MAX ? `${s.slice(0, REASON_MAX - 1).trimEnd()}…` : s;
}

export type ReasonRow = { reason: string; count: number };

/** Groups raw (error, count) pairs after clipping, so two errors that differ only by an id count together. */
export function groupReasons(rows: readonly { error: string | null; count: number }[], take = 10): ReasonRow[] {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = clipReason(r.error);
    m.set(k, (m.get(k) ?? 0) + r.count);
  }
  return [...m].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, take);
}

const PLATFORM_RE = /^[a-z]{1,20}$/;

/** The platforms a step input names ({platform} or {platforms: []}). Only short lowercase words survive. */
export function platformsOfInput(input: string | null | undefined): string[] {
  if (!input) return [];
  let v: unknown;
  try {
    v = JSON.parse(input);
  } catch {
    return [];
  }
  if (!v || typeof v !== "object") return [];
  const o = v as { platform?: unknown; platforms?: unknown };
  const out = new Set<string>();
  if (typeof o.platform === "string" && PLATFORM_RE.test(o.platform)) out.add(o.platform);
  if (Array.isArray(o.platforms)) for (const p of o.platforms) if (typeof p === "string" && PLATFORM_RE.test(p)) out.add(p);
  return [...out];
}

export type CountRow = { key: string; count: number };

/** Adds counts per key and sorts the biggest first. */
export function tally(rows: Iterable<{ key: string | null | undefined; count: number }>): CountRow[] {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = r.key || "unknown";
    m.set(k, (m.get(k) ?? 0) + r.count);
  }
  return [...m].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/** A partial config change applied over the current config. Only known keys are taken. */
export function mergeConfig(current: AgentConfig, patch: Partial<AgentConfig>): AgentConfig {
  const next = { ...current };
  for (const k of Object.keys(current) as (keyof AgentConfig)[]) if (patch[k] !== undefined) (next as Record<string, unknown>)[k] = patch[k];
  return next;
}

/** What changed, for the admin audit log and the bell: key names and values of the switches, never the note text. */
export function configChanges(before: AgentConfig, after: AgentConfig): string[] {
  const out: string[] = [];
  if (before.enabled !== after.enabled) out.push(after.enabled ? "agent turned on" : "agent turned off");
  if (before.autopilot !== after.autopilot) out.push(after.autopilot ? "automatic replies on" : "automatic replies off");
  if (before.maxRunsPerTick !== after.maxRunsPerTick) out.push(`runs per sweep ${before.maxRunsPerTick} -> ${after.maxRunsPerTick}`);
  if (before.sweepBudgetMs !== after.sweepBudgetMs) out.push(`sweep budget ${before.sweepBudgetMs} ms -> ${after.sweepBudgetMs} ms`);
  if (before.maxStepsPerRun !== after.maxStepsPerRun) out.push(`steps per run ${before.maxStepsPerRun} -> ${after.maxStepsPerRun}`);
  if (before.note !== after.note) out.push("note changed");
  return out;
}

export type AgentAdminView = {
  window: AgentWindow;
  from: string;
  to: string;
  runs: { total: number; byStatus: CountRow[]; active: number };
  steps: { total: number; byOutcome: CountRow[]; byStatus: CountRow[] };
  failures: ReasonRow[];
  approvals: { pending: number; decided: number; expired: number; byKind: CountRow[] };
  stops: { stoppedNow: number; stoppedInWindow: number; stopEvents: number };
  replies: { automatic: number; replied: number; escalations: number; failed: number };
  platformErrors: CountRow[];
  ai: { calls: number; costInrMinor: number; costEvents: number; byProvider: { provider: string; inrMinor: number; events: number }[] };
  owners: { enabled: number; withSettings: number; active: number };
  topOwners: { id: string; email: string; runs: number; failed: number }[];
};
