/*
 * R1623: what an admin is told about, and how loudly. Pure and client-safe, so the settings page shows exactly what the
 * server enforces and every rule is unit-tested.
 *
 * Every AdminEvent lands in the bell for the roles that may open its area. This file decides the rest: which kinds also
 * go to an admin's phone or computer, which repeats fold into one row, and what an admin may switch off.
 */
import { can, type AdminArea, type AdminRole } from "./perms";
import { zoneParts } from "../retention/core";

export const ADMIN_CATEGORIES = ["members", "money", "support", "partners", "operations", "security", "content", "team"] as const;
export type AdminCategory = (typeof ADMIN_CATEGORIES)[number];

export const ADMIN_CATEGORY_INFO: Record<AdminCategory, { title: string; hint: string; push: boolean }> = {
  members: { title: "New creators", hint: "Someone registered, joined the waitlist or used a beta code.", push: true },
  money: { title: "Payments and plans", hint: "New subscriptions, sales, failed payments, cancellations and refunds.", push: true },
  support: { title: "Support and feedback", hint: "New tickets and feedback from creators. Live chat requests always reach the live team.", push: true },
  partners: { title: "Partner program", hint: "Applications, answers and deliverables.", push: true },
  operations: { title: "Operations", hint: "Failure spikes, rate limits, app crashes, AI outages and storage. Critical Watchdog incidents always reach super admins.", push: true },
  security: { title: "Security", hint: "Two-step sign-in changes and locked sign-ins on admin accounts.", push: true },
  content: { title: "Blog", hint: "Drafts ready for review, articles that went live or failed.", push: false },
  team: { title: "Team activity", hint: "Settings and records changed by an admin.", push: false },
};

export type AdminLevel = "info" | "warning" | "critical";
type Rule = {
  area: AdminArea;
  cat: AdminCategory;
  /** true: also a push. "own": the caller sends its own push (Watchdog, Live Support), so this queue must not. */
  push: boolean | "own";
  level?: AdminLevel;
  /** Minutes in which the same problem again only raises the count on the row that is already there. */
  group?: number;
};

const team = (area: AdminArea): Rule => ({ area, cat: "team", push: false });
const RULES: Record<string, Rule> = {
  // Members
  signup: { area: "users", cat: "members", push: true },
  waitlist: { area: "site", cat: "members", push: true },
  beta: { area: "site", cat: "members", push: false },
  founding: { area: "site", cat: "members", push: false },
  // Money
  subscription_new: { area: "payments", cat: "money", push: true },
  subscription_renewed: { area: "payments", cat: "money", push: true },
  subscription_canceled: { area: "payments", cat: "money", push: true, level: "warning" },
  topup: { area: "payments", cat: "money", push: true },
  store_sale: { area: "store", cat: "money", push: true },
  store_refund: { area: "store", cat: "money", push: true, level: "warning" },
  store_alert: { area: "store", cat: "money", push: true, level: "warning", group: 60 },
  payment_failed: { area: "payments", cat: "money", push: true, level: "warning" },
  payment_review: { area: "payments", cat: "money", push: true, level: "critical" },
  refund: { area: "payments", cat: "money", push: true, level: "warning" },
  subscriptions: { area: "payments", cat: "team", push: false },
  // Support
  ticket_new: { area: "tickets", cat: "support", push: true },
  ticket_urgent: { area: "tickets", cat: "support", push: true, level: "critical" },
  feedback_new: { area: "tickets", cat: "support", push: true },
  live_request: { area: "live", cat: "support", push: "own" },
  live_urgent: { area: "live", cat: "support", push: "own", level: "critical" },
  // Partners
  partner: { area: "partners", cat: "partners", push: true },
  partner_application: { area: "partners", cat: "partners", push: true },
  // Operations
  ops_publish_failures: { area: "health", cat: "operations", push: true, level: "critical", group: 180 },
  ops_rate_limit: { area: "health", cat: "operations", push: true, level: "warning", group: 360 },
  ops_oauth: { area: "health", cat: "operations", push: true, level: "critical", group: 360 },
  ops_storage: { area: "health", cat: "operations", push: true, level: "warning", group: 1440 },
  ai_outage: { area: "health", cat: "operations", push: true, level: "warning", group: 60 },
  app_crash: { area: "appAnalytics", cat: "operations", push: true, level: "warning", group: 60 },
  storage: { area: "health", cat: "operations", push: true, level: "warning", group: 1440 },
  fair_use: { area: "users", cat: "operations", push: false },
  // Security
  security: { area: "team", cat: "security", push: true, level: "critical" },
  // Things an admin did themselves: bell only
  plan_changed: team("pricing"),
  campaign: team("pricing"),
  grant: team("plans"),
  referral: team("referrals"),
  integration: team("integrations"),
  agent_config: team("agent"),
  account: team("users"),
  retention: team("retention"),
  growth: team("growth"),
  site: team("site"),
  maintenance: team("site"),
  updates: team("site"),
  notify_pause: team("site"),
  notify_test: team("site"),
  notify_retry: team("site"),
  intelligence: team("intelligence"),
  costs: team("costs"),
  workshop: team("workshops"),
  behavior_analysis: team("insights"),
};
const LOUD_BLOG = new Set(["blog.ready", "blog.failed", "blog.publish_failed"]);

/** R1520 rule kept: a kind nobody mapped goes to super admins only (the team area), and is never pushed. */
export function ruleOf(kind: string): Rule {
  const r = RULES[kind];
  if (r) return r;
  if (kind.startsWith("blog.")) return { area: "content", cat: "content", push: LOUD_BLOG.has(kind), level: /failed/.test(kind) ? "warning" : "info", group: /failed/.test(kind) ? 180 : undefined };
  // Its key is one incident, so the row is found however long that incident stays open.
  if (kind.startsWith("watchdog_")) return { area: "health", cat: "operations", push: "own", level: kind === "watchdog_recovery" ? "info" : kind === "watchdog_warning" ? "warning" : "critical", group: Infinity };
  return { area: "team", cat: "team", push: false };
}
export const areaOf = (kind: string): AdminArea => ruleOf(kind).area;
export const levelOf = (kind: string): AdminLevel => ruleOf(kind).level ?? "info";

/** The key two events share when they are the same problem, or null when each one stands alone (a payment, a signup). */
export function groupKeyOf(kind: string, title: string, given?: string) {
  if (!ruleOf(kind).group) return null;
  // R1626: one Watchdog incident is one row from its first alert to its recovery, whatever each message is called.
  if (kind.startsWith("watchdog_")) return given ? `watchdog:${given}` : null;
  // Counts and ids in a title change from one repeat to the next; the problem does not.
  return `${kind}:${given ?? title.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim()}`.slice(0, 180);
}
/** A folded problem speaks up again when it has clearly grown, not on every repeat. */
export const speaksAgain = (count: number) => count === 10 || count === 50 || (count >= 100 && count % 100 === 0);

export interface AdminPrefs {
  push: Record<AdminCategory, boolean>;
  quiet: { on: boolean; start: string; end: string };
  /** The admin's own time zone, sent by their browser. */
  tz: string;
}
export const adminPrefDefaults = (): AdminPrefs => ({
  push: Object.fromEntries(ADMIN_CATEGORIES.map((c) => [c, ADMIN_CATEGORY_INFO[c].push])) as Record<AdminCategory, boolean>,
  quiet: { on: false, start: "22:00", end: "07:00" },
  tz: "Asia/Kolkata",
});
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const zone = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export type AdminPrefsPatch = { push?: Partial<Record<AdminCategory, boolean>>; quiet?: Partial<AdminPrefs["quiet"]>; tz?: string };
export function patchAdminPrefs(p: AdminPrefs, patch: unknown): AdminPrefs {
  const n = structuredClone(p);
  if (!patch || typeof patch !== "object") return n;
  const o = patch as Record<string, any>;
  if (o.push && typeof o.push === "object") for (const c of ADMIN_CATEGORIES) if (typeof o.push[c] === "boolean") n.push[c] = o.push[c];
  if (o.quiet && typeof o.quiet === "object") {
    if (typeof o.quiet.on === "boolean") n.quiet.on = o.quiet.on;
    if (HHMM.test(o.quiet.start)) n.quiet.start = o.quiet.start;
    if (HHMM.test(o.quiet.end)) n.quiet.end = o.quiet.end;
  }
  if (zone(o.tz)) n.tz = o.tz;
  return n;
}
export function parseAdminPrefs(raw: string | null | undefined): AdminPrefs {
  if (!raw) return adminPrefDefaults();
  try {
    return patchAdminPrefs(adminPrefDefaults(), JSON.parse(raw));
  } catch {
    return adminPrefDefaults();
  }
}

const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
export function adminQuiet(p: AdminPrefs, now: Date) {
  if (!p.quiet.on || p.quiet.start === p.quiet.end) return false;
  const { hour, minute } = zoneParts(now, p.tz);
  const m = hour * 60 + minute;
  const s = mins(p.quiet.start);
  const e = mins(p.quiet.end);
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/** Beyond this many alerts to one admin inside the window, ordinary ones stay in the bell. Critical ones always go. */
export const BURST = { max: 10, minutes: 10 };

export type AdminDecision = { push: boolean; why: "ok" | "role" | "bell_only" | "own" | "off" | "quiet" | "burst" };
export function decideAdmin(kind: string, role: AdminRole, p: AdminPrefs, now: Date, sentInBurst = 0): AdminDecision {
  const r = ruleOf(kind);
  if (!can(role, r.area)) return { push: false, why: "role" };
  if (r.push === "own") return { push: false, why: "own" };
  if (!r.push) return { push: false, why: "bell_only" };
  if (!p.push[r.cat]) return { push: false, why: "off" };
  const critical = r.level === "critical";
  if (!critical && adminQuiet(p, now)) return { push: false, why: "quiet" };
  if (!critical && sentInBurst >= BURST.max) return { push: false, why: "burst" };
  return { push: true, why: "ok" };
}

/** The categories a role can hear from at all, so nobody is offered a switch that does nothing. */
export const categoriesFor = (role: AdminRole): AdminCategory[] =>
  ADMIN_CATEGORIES.filter((c) => c !== "team" && (c === "content" ? can(role, "content") : Object.values(RULES).some((r) => r.cat === c && r.push === true && can(role, r.area))));

/** What the diagnostics page says about one device, from its own record. */
export type DeviceHealth = "good" | "unproven" | "trouble" | "muted" | "stale";
export function deviceHealth(d: { muted: boolean; failures: number; lastPushAt: Date | string | null; lastErrorAt: Date | string | null; lastSeenAt: Date | string }, now = Date.now()): DeviceHealth {
  const t = (x: Date | string | null) => (x ? new Date(x).getTime() : 0);
  if (d.muted) return "muted";
  if (d.failures > 0 || (t(d.lastErrorAt) > 0 && t(d.lastErrorAt) > t(d.lastPushAt))) return "trouble";
  if (!d.lastPushAt) return "unproven";
  if (now - t(d.lastSeenAt) > 60 * 864e5) return "stale";
  return "good";
}
