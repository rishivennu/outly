/**
 * R1195 Watchdog: pure helpers (no database, no network), so the decisions can be tested on their own.
 * Redaction, scheduling, incident grouping / recovery rules and the alert wording live here.
 */
import { LEVEL_LABEL, type Criticality, type Level, type MonitoredService } from "./registry";

/** What one probe found. `metrics` are plain numbers for the Performance section (ms, counts, rates). */
export type CheckResult = { level: Level; detail: string; latencyMs?: number; metrics?: Record<string, number>; affected?: number; cause?: string };

export type Severity = "critical" | "warning" | "info";

/**
 * Secrets and personal data never reach an incident row or a notification. Bearer tokens, keys that look like
 * keys, connection-string passwords, emails, long hex / base64 blobs, and anything after "password" go.
 */
export function redact(input: unknown, max = 300): string {
  let s = input instanceof Error ? `${input.name}: ${input.message}` : typeof input === "string" ? input : (() => { try { return JSON.stringify(input); } catch { return String(input); } })();
  s = s
    .replace(/[a-z][a-z0-9+.-]*:\/\/([^\s/:@]+):([^\s@/]+)@/gi, (_, u) => `${_.split("://")[0]}://${u}:***@`)
    .replace(/\b(bearer|token|key|secret|password|passwd|pwd|authorization|api[-_]?key|cookie|set-cookie)\b(\s*[:=]\s*|\s+)("?)[^\s"',;]{4,}/gi, (_, k, sep, q) => `${k}${sep}${q}***`)
    .replace(/\b(sk|rk|pk|whsec|AKIA|AIza|ghp|xox[abp])[-_a-z0-9]{8,}/gi, "***")
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]{10,})?/g, "***jwt***")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>")
    .replace(/\b[a-f0-9]{32,}\b/gi, "<hex>")
    .replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, "<ip>")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** Due when never checked, or when the last check is at least one interval old (with 5 s of slack for a pinger that runs a touch early). */
/**
 * R1297: the health cycle runs on even minutes of the sweep (lib/queue/plan.ts), so one missed sweep leaves a 4 minute
 * gap. "Stalled" / critical only past 5 minutes: two consecutive missed cycles, never a single slow sweep.
 */
export const CYCLE_STALE_MS = 5 * 60_000;
export const CYCLE_STALE_SEC = CYCLE_STALE_MS / 1000;
export const isDue = (svc: MonitoredService, lastAt: number | null, now: number, intervalSec = svc.intervalSec) => lastAt === null || now - lastAt >= intervalSec * 1000 - 5_000;

/** Severity of a fresh incident for a level, by how important the service is: a warning on a critical service stays a warning; critical is critical. */
export function severityFor(level: Level, svc: MonitoredService): Severity | null {
  if (level === "critical") return svc.criticality === "normal" ? "warning" : "critical";
  if (level === "warning") return "warning";
  return null;
}

const HOUR = 3_600_000;
/** Recovery needs this many passing checks in a row, so one lucky probe does not close a flapping incident (and reopen it a minute later). */
export const RECOVERY_OK_STREAK = 2;
/** A warning this old with no recovery becomes critical. */
export const WARNING_PERSIST_MS = 30 * 60_000;
/** Or this many repeats. */
export const WARNING_REPEATS_TO_CRITICAL = 10;
/** The first reminder about an open critical. The ones after it come further and further apart (reminderGap). */
export const REMINDER_MS = 30 * 60_000;
/** The same service cannot open a new alert for the same severity within this window after one was sent. */
export const COOLDOWN_MS = 10 * 60_000;
/** R1626: a warning that comes and goes speaks once in this window; every incident is still on the System Health page. */
export const WARNING_COOLDOWN_MS = 2 * HOUR;
/** Checks and resolved incidents older than this are pruned. */
export const RETENTION_DAYS = 30;

/**
 * Should a persisting / repeating warning escalate? Pure, so the tests can pin the rule. R1626: only for the services
 * Outlly cannot run without. Anywhere else time alone changes nothing: one slow spare model used to become "AI text
 * models has failed" after half an hour.
 */
export const shouldEscalate = (inc: { severity: string; firstDetectedAt: Date; occurrences: number; status: string }, now: number, criticality: Criticality = "critical") =>
  criticality === "critical" && inc.severity === "warning" && inc.status !== "resolved" && (now - inc.firstDetectedAt.getTime() >= WARNING_PERSIST_MS || inc.occurrences >= WARNING_REPEATS_TO_CRITICAL);

/** R1626: 30 minutes after the first alert, then 2 hours, then 6, then once a day (it was every 30 minutes, all day long). */
export function reminderGap(notifiedAt: Date, lastReminderAt: Date | null) {
  if (!lastReminderAt) return REMINDER_MS;
  const told = lastReminderAt.getTime() - notifiedAt.getTime();
  return told < HOUR ? 2 * HOUR : told < 4 * HOUR ? 6 * HOUR : 24 * HOUR;
}

/** An open critical nobody has picked up. Acknowledging or investigating it stops the reminders; only a pass resolves it. */
export const reminderDue = (inc: { severity: string; status: string; notifiedAt: Date | null; lastReminderAt: Date | null }, now: number) =>
  inc.severity === "critical" && inc.status === "open" && !!inc.notifiedAt && now - (inc.lastReminderAt ?? inc.notifiedAt).getTime() >= reminderGap(inc.notifiedAt, inc.lastReminderAt);

const fmtTime = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
const fmtDur = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
export { fmtDur, fmtTime };

export type AlertKind = "critical" | "warning" | "escalation" | "reminder" | "recovery" | "watchdog";

/** "12 min", "2 h", "2 h 20 min", "3 days": how a person says it. */
export function lasted(ms: number) {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
  const days = Math.round(min / 1440);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** "3:24 pm" today, "28 Dec, 3:24 pm" on any other day, on the reader's own clock. */
export function clockTime(d: Date, tz: string, now: number) {
  const part = (x: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, ...o }).format(x).replace(/[\u202f\u00a0]/g, " ");
  const day = (x: Date) => part(x, { day: "numeric", month: "short" });
  const time = part(d, { hour: "numeric", minute: "2-digit", hour12: true });
  return day(d) === day(new Date(now)) ? time : `${day(d)}, ${time}`;
}

const stop = (s: string) => `${s.replace(/[\s.]+$/, "")}.`;

/**
 * The words of one alert. R1626: a phone shows the title and about two lines, and every alert used to start with the
 * same "Outlly Watchdog, Warning", in UTC. The title now names the service, the body says what was found and since when
 * on the reader's clock, and a recovery says that it works again. `short` is the bell's line, which has its own clock.
 * `email` keeps the first shape: headline, affected service, time, what was found, action.
 */
export function alertText(kind: AlertKind, inc: { id: string; service: string; severity: string; title: string; description: string; firstDetectedAt: Date; occurrences: number; resolvedAt?: Date | null }, serviceName: string, o: { tz?: string; now?: number } = {}) {
  const now = o.now ?? Date.now();
  const word = kind === "recovery" ? "Recovered" : kind === "reminder" ? "Still critical" : kind === "escalation" ? "Now critical" : kind === "watchdog" || inc.severity === "critical" ? "Critical" : "Warning";
  const found = stop(inc.description || inc.title);
  const since = clockTime(inc.firstDetectedAt, o.tz ?? "UTC", now);
  const open = lasted(now - inc.firstDetectedAt.getTime());
  const back = inc.resolvedAt ? `Working again after ${lasted(inc.resolvedAt.getTime() - inc.firstDetectedAt.getTime())}` : "Working again";
  const body = kind === "recovery" ? `${back}.\nIt was: ${found}` : kind === "reminder" ? `${found}\nNot fixed for ${open}, since ${since}.` : `${found}\nSince ${since}.`;
  const short = kind === "recovery" ? `${back}.` : kind === "reminder" ? `Not fixed for ${open}. ${found}` : found;
  const lines = [
    inc.title,
    `Affected service: ${serviceName}`,
    `Detected: ${fmtTime(inc.firstDetectedAt)}${inc.occurrences > 1 ? ` (${inc.occurrences} failed checks grouped)` : ""}`,
    inc.description ? inc.description : "",
    "Action: Open System Health",
  ].filter(Boolean);
  return {
    title: `${word}: ${serviceName}`,
    body,
    short,
    href: `/admin/health?incident=${inc.id}`,
    tag: `watchdog:${inc.id}`,
    email: { title: `Outlly Watchdog, ${word}`, subject: `Outlly Watchdog, ${word}: ${inc.title}`, body: lines.join("\n") },
  };
}

/** The headline level of a service from its latest check (none = unknown). */
export const levelLabel = (l: Level) => LEVEL_LABEL[l];

/** One-line status summary for the top of the page. */
export function summarize(levels: Level[], openCritical: number, openWarnings: number) {
  const n = { ok: 0, warning: 0, critical: 0, unknown: 0 };
  for (const l of levels) n[l]++;
  const overall: Level = n.critical ? "critical" : n.warning ? "warning" : n.ok ? "ok" : "unknown";
  return { overall, counts: n, openCritical, openWarnings };
}
