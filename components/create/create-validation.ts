import { checksFor, type Draft } from "@/lib/client/checks";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { makeIssue, mergeIssues, type FixArea, type Issue, type Severity } from "@/lib/client/validation-core";
import { enabledPlatforms, type Destination } from "./publish";
import type { Step } from "./types";

type Drafts = Record<Platform, Draft>;
type Media = { duration?: number | null; width?: number | null; height?: number | null } | null;

/**
 * R1571: Create's issues, from exactly the checks that already hold a place on Launch (publish.ts destinations, which
 * use lib/client/checks) plus the time and the server's last answer. Only what is switched on is checked; a place
 * switched off adds nothing. One caption per platform, so a caption issue is listed once however many accounts there
 * share it; an account issue is listed per account.
 */
export interface CreateIssueInput {
  drafts: Drafts;
  dests: readonly Destination[];
  media: Media;
  /** Places with a Pip suggestion waiting. */
  proposed?: readonly Platform[];
  /** Places Pip is writing right now. */
  writing?: readonly Platform[];
  /** Places Pip couldn't write (the last try failed). */
  aiFailed?: readonly Platform[];
  mode: "now" | "schedule";
  /** What stops the time picked, from the Launch panel (local rule or the server's dry run), or null. */
  scheduleIssue?: string | null;
  /** The panel is asking the server about the time right now. */
  scheduleChecking?: boolean;
  /** The authoritative check's answer, kept until the next one (see serverIssues). */
  server?: readonly Issue[];
  postId?: string | null;
}

const STEP_OF: Record<FixArea, Step> = { caption: "everywhere", review: "everywhere", account: "launch", destinations: "launch", schedule: "launch", media: "video", plan: "launch", other: "launch" };
const name = (p: Platform) => PLATFORM_META[p].name;

/** The kind of a failing check, from the field it is about and whether the field is empty. */
function checkKind(p: Platform, field: string | undefined, d: Draft): { kind: string; area: FixArea } {
  if (field === "title") return { kind: d.title.trim() ? "title_long" : "title_missing", area: "caption" };
  if (field === "body") return { kind: p !== "youtube" && !d.caption.trim() ? "caption_missing" : "caption_long", area: "caption" };
  if (field === "hashtags") return { kind: "hashtags", area: "caption" };
  if (field === "firstComment") return { kind: "first_comment_long", area: "caption" };
  if (field === "thread") return { kind: "thread_long", area: "caption" };
  if (field === "media") return { kind: "media", area: "media" };
  if (field === "options") return { kind: "options", area: "caption" };
  return { kind: "check", area: "caption" };
}

export function createIssues(i: CreateIssueInput): Issue[] {
  const out: Issue[] = [];
  const add = (x: Omit<Issue, "id" | "source" | "inline" | "step"> & { inline?: boolean; step?: string }) => out.push(makeIssue({ step: STEP_OF[x.area], postId: i.postId ?? null, ...x }));
  const on = enabledPlatforms(i.drafts);
  if (!on.length) add({ severity: "blocking", kind: "no_destinations", area: "destinations", message: "Pick at least one account to send it to.", inline: false, step: "everywhere" });

  for (const p of on) {
    const d = i.drafts[p];
    if (i.writing?.includes(p)) {
      add({ severity: "pending", kind: "caption_writing", area: "caption", platform: p, message: `Pip is still writing the ${name(p)} caption.` });
      continue;
    }
    if (i.aiFailed?.includes(p) && !(d.caption.trim() || d.description.trim())) add({ severity: "blocking", kind: "caption_ai_failed", area: "caption", platform: p, field: "body", message: `Pip couldn't write the ${name(p)} caption. Write it, or ask Pip again.` });
    for (const c of checksFor(p, d, i.media)) {
      if (c.level === "ok") continue;
      const k = checkKind(p, c.field, d);
      // A failed AI write is already listed with a better reason than "Add a caption".
      if (k.kind === "caption_missing" && out.some((o) => o.kind === "caption_ai_failed" && o.platform === p)) continue;
      add({ severity: c.level === "error" ? "blocking" : "warning", kind: k.kind, area: k.area, platform: p, field: c.field, message: c.text, inline: k.area !== "media", ...(k.area === "media" ? { step: "video" } : {}) });
    }
    const failing = checksFor(p, d, i.media).some((c) => c.level === "error");
    if (!failing && i.proposed?.includes(p)) add({ severity: "approval", kind: "suggestion", area: "review", platform: p, message: `A Pip suggestion for ${name(p)} is waiting. Use it or keep yours.` });
    else if (!failing && !d.reviewed) add({ severity: "approval", kind: "review", area: "review", platform: p, message: `The ${name(p)} caption needs your approval.` });
  }

  // Accounts: one issue per account picked, each checked on its own (publish.ts accountHold).
  for (const d of i.dests) {
    if (d.sending) continue;
    const acc = d.account?.id ?? null;
    const label = d.handle ? `${name(d.platform)} (${d.handle})` : name(d.platform);
    if (d.status === "unavailable") add({ severity: "blocking", kind: "platform_off", area: "destinations", platform: d.platform, accountId: acc, message: d.reason ?? `${name(d.platform)} is switched off right now.` });
    else if (d.fix === "connect") add({ severity: "blocking", kind: "account_missing", area: "account", platform: d.platform, accountId: acc, message: `${name(d.platform)} isn't connected yet.` });
    else if (d.fix === "reconnect") {
      const kind = d.account?.noPublish && d.status !== "expired" ? "account_permission" : "account_expired";
      add({ severity: "blocking", kind, area: "account", platform: d.platform, accountId: acc, message: kind === "account_permission" ? `${label} hasn't given Outlly permission to post.` : `${label} needs reconnecting.` });
    } else if (!d.fix && !d.account) add({ severity: "blocking", kind: "account_gone", area: "account", platform: d.platform, accountId: null, message: d.reason ?? `The ${name(d.platform)} account picked isn't connected any more.` });
  }

  if (i.mode === "schedule") {
    if (i.scheduleChecking) add({ severity: "pending", kind: "schedule_checking", area: "schedule", message: "Checking the time you picked." });
    else if (i.scheduleIssue) add({ severity: "blocking", kind: /future|minute/i.test(i.scheduleIssue) ? "schedule_past" : /date and time/i.test(i.scheduleIssue) ? "schedule_missing" : "schedule_conflict", area: "schedule", message: i.scheduleIssue });
  }
  return withServerIssues(out, i.server ?? []);
}

/**
 * The page's issues with the server's answer laid over them. The server names an account by the id saved on the
 * post, the page by the account it found (or none when it found none), so one account's problem could arrive twice
 * under two ids. A server account issue on a platform where the page already lists that account (or an account it
 * couldn't name) takes the page's id: it is listed once, and the popup keeps following the same section.
 */
export function withServerIssues(client: readonly Issue[], server: readonly Issue[]): Issue[] {
  const srv = server.map((s) => {
    if (s.area !== "account") return s;
    const c = client.find((x) => x.area === "account" && x.platform === s.platform && (!x.accountId || !s.accountId || x.accountId === s.accountId));
    return c ? { ...s, id: c.id, accountId: c.accountId ?? s.accountId ?? null } : s;
  });
  return mergeIssues(client, srv);
}

/** What the server's readiness check (GET /api/posts/[id]/validate, or a refused launch) answers, one per problem. */
export interface ServerIssue {
  code: string;
  message: string;
  area?: string;
  platform?: string | null;
  accountId?: string | null;
  severity?: "blocking" | "warning";
}

const SERVER_KIND: Record<string, { kind: string; area: FixArea }> = {
  not_connected: { kind: "account_expired", area: "account" },
  token_expired: { kind: "account_expired", area: "account" },
  missing_permission: { kind: "account_permission", area: "account" },
  platform_off: { kind: "platform_off", area: "destinations" },
  schedule_conflict: { kind: "schedule_conflict", area: "schedule" },
  too_soon: { kind: "schedule_past", area: "schedule" },
  same_text: { kind: "same_text", area: "schedule" },
  needs_approval: { kind: "needs_approval", area: "other" },
  no_targets: { kind: "no_destinations", area: "destinations" },
  already_sent: { kind: "already_sent", area: "other" },
  stale_revision: { kind: "stale_revision", area: "other" },
};

/** The server's answer as issues. A copy limit is a caption issue on that platform; a media rule sends you to Step 1. */
export function serverIssues(list: readonly ServerIssue[], postId?: string | null): Issue[] {
  return list.map((s) => {
    const p = (s.platform && s.platform in PLATFORM_META ? s.platform : undefined) as Platform | undefined;
    const known = SERVER_KIND[s.code];
    const area: FixArea = known?.area ?? (s.area === "media" ? "media" : s.area === "copy" ? "caption" : "other");
    const kind = known?.kind ?? (area === "caption" ? "caption_long" : area === "media" ? "media" : s.code);
    const severity: Severity = s.severity === "warning" ? "warning" : "blocking";
    return makeIssue({ severity, kind, area, platform: p, accountId: s.accountId ?? null, postId: postId ?? null, message: s.message, source: "server", inline: area !== "media" && area !== "other", step: STEP_OF[area] });
  });
}

/** What a server answer was about: each place's words and accounts, the places, the time and the video. */
export interface ServerStamp {
  words: Partial<Record<Platform, string>>;
  accounts: Partial<Record<Platform, string>>;
  places: string;
  time: string;
  media: string;
}

export function serverStamp(drafts: Drafts, mode: "now" | "schedule", when: Date, media: string): ServerStamp {
  const words: ServerStamp["words"] = {};
  const accounts: ServerStamp["accounts"] = {};
  const on = enabledPlatforms(drafts);
  for (const p of on) {
    const d = drafts[p];
    words[p] = JSON.stringify([d.title, d.caption, d.description, d.hashtags, d.firstComment, d.thread ?? null]);
    accounts[p] = JSON.stringify([d.accountId ?? null, d.accountIds ?? []]);
  }
  return { words, accounts, places: on.join(","), time: mode === "schedule" ? `at:${when.getTime()}` : "now", media };
}

/**
 * A server issue stands until the next server check, unless what it was about has changed since: that place's words,
 * the accounts picked there, the time, the video. Then the client's own checks speak for it until the server checks
 * again, so a caption fixed in the popup is never held back by the answer about the old one.
 */
export function freshServerIssues(server: readonly Issue[], at: ServerStamp | null, now: ServerStamp): Issue[] {
  if (!at) return [];
  return server.filter((i) => {
    const p = i.platform as Platform | undefined;
    if (i.area === "schedule") return at.time === now.time && at.places === now.places;
    if (i.area === "caption") return !p || (p in now.words && at.words[p] === now.words[p]);
    if (i.area === "account" || i.area === "destinations") return p ? p in now.accounts && at.accounts[p] === now.accounts[p] : at.places === now.places;
    if (i.area === "media") return at.media === now.media;
    return true;
  });
}

export { barView } from "@/lib/client/validation-core";

/** The step row's counts: Everywhere holds captions and approvals, Launch the accounts and the time, Step 1 the video. */
export { stepCounts } from "@/lib/client/validation-core";

/** The page's issues for one bar button: Everywhere's Continue waits on the words, Publish on everything. */
export const issuesFor = (issues: readonly Issue[], step: Step) => (step === "launch" ? [...issues] : issues.filter((i) => i.step === step && i.severity !== "warning"));
