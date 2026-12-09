/**
 * R1410: the planner's pure half. The model proposes; this decides. Every step is checked against the registry,
 * the creator's enabled accounts and the files they attached, and every time is worked out here from the
 * creator's own words in their timezone (a model's dates are never used). keywordPlan is the deterministic
 * fallback, so the agent still plans when no model answers.
 */
import { z } from "zod";
import { PLATFORMS, PLATFORM_META, type Platform } from "../domain";
import { zoned } from "../schedule/best-time";
import { safeTz, zonedToday } from "../pip/range";
import { UNTRUSTED_RULE, wrapUntrusted } from "./untrusted";
import type { AgentPlan, AgentToolName, PlannedStep, RunIntent } from "./types";
import type { Capability, CapabilityState } from "./views";

export type PlanTool = { name: AgentToolName; input: z.ZodType; approval: "never" | "always" | "settings"; category: string; sideEffect?: "none" | "internal" | "external" };
export type PlanAccount = { id: string; platform: Platform; practice: boolean; caps: Partial<Record<Capability, { state: CapabilityState; reason?: string }>> };
export type PlanMedia = { id: string; kind: "video" | "image"; name?: string | null };

export type PlanCtx = {
  instruction: string;
  tools: PlanTool[];
  accounts: PlanAccount[];
  media: PlanMedia[];
  tz: string;
  now: Date;
  maxSteps: number;
};

/* ------------------------------------------------------------------ time */

export type When = { mode: "now" } | { mode: "schedule"; at: Date } | { mode: "unclear"; question: string } | null;

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

/** "Now" only as a posting instruction ("post it now", "publish this right away"), never a bare word ("we're live now"). */
const NOW_VERB = "(?:post|publish|send|share|upload|put)(?: (?:it|this|that|them|these|my|the)(?: (?:video|photo|post|reel|clip|one|picture))?)?(?: (?:out|up|live))?(?: (?:on|to) [a-z ]{1,40}?)?";
const NOW_RE = new RegExp(`\\b${NOW_VERB} (?:right now|now|right away|immediately|straight away|asap)\\b|^ (?:right now|now|immediately|right away|straight away|asap) $`);

/**
 * When the creator wants it out, from their words, in their timezone. null = they named no time.
 * Understands now/right away, today/tonight/tomorrow, weekdays, "12 dec"/"dec 12"/"2026-12-12", "in 2 hours",
 * "at 7pm"/"7:30 pm"/"19:00"/noon/midnight/morning/afternoon/evening.
 */
export function parseWhen(text: string, tzIn: string, now: Date): When {
  const tz = safeTz(tzIn);
  const t = ` ${text.toLowerCase().replace(/[,!?]/g, " ").replace(/\s+/g, " ")} `;
  if (NOW_RE.test(t)) return { mode: "now" };
  const rel = t.match(/\bin (\d{1,3}|an|a|one|two|three) (minute|min|hour|hr)s?\b/);
  if (rel) {
    const n = /^\d+$/.test(rel[1]) ? Number(rel[1]) : rel[1] === "two" ? 2 : rel[1] === "three" ? 3 : 1;
    const ms = rel[2].startsWith("h") ? n * 3600_000 : n * 60_000;
    return { mode: "schedule", at: new Date(now.getTime() + ms) };
  }
  const today = zonedToday(now, tz);
  let day: { y: number; m: number; d: number } | null = null;
  if (/\btomorrow\b/.test(t)) day = { y: today.y, m: today.m, d: today.d + 1 };
  else if (/\b(today|tonight|this (?:morning|afternoon|evening))\b/.test(t)) day = { y: today.y, m: today.m, d: today.d };
  const iso = t.match(/\b(20\d\d)-(\d\d)-(\d\d)\b/);
  const dm = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${MON}\\b`));
  const md = t.match(new RegExp(`\\b${MON} (\\d{1,2})(?:st|nd|rd|th)?\\b`));
  if (!day && iso) day = { y: Number(iso[1]), m: Number(iso[2]) - 1, d: Number(iso[3]) };
  else if (!day && (dm || md)) {
    const d = Number(dm ? dm[1] : md![2]);
    const m = MONTHS.indexOf((dm ? dm[2] : md![1]).slice(0, 3));
    const past = m < today.m || (m === today.m && d < today.d);
    day = { y: past ? today.y + 1 : today.y, m, d };
  }
  const wd = !day ? t.match(/\b(?:on |next |this )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/) : null;
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[1]);
    let add = (target - today.wd + 7) % 7;
    if (add === 0 || /\bnext (sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.test(t)) add = add || 7;
    day = { y: today.y, m: today.m, d: today.d + add };
  }
  let hour: number | null = null;
  let min = 0;
  // A time may end a sentence or a bracket ("at 6 pm.", "6pm;", "(6 pm)"); "12.25.2026" is still not a time.
  const hm = t.match(/\b(?:at |by |around )?(\d{1,2})(?::|\.)(\d{2}) ?(am|pm|a\.m\.|p\.m\.)?(?=[.;:)\]"']*\s)/);
  const h12 = t.match(/\b(?:at |by |around )?(\d{1,2}) ?(am|pm|a\.m\.|p\.m\.)(?=[.;:)\]"']*\s)/);
  if (hm) {
    hour = Number(hm[1]);
    min = Number(hm[2]);
    if (hm[3]?.startsWith("p") && hour < 12) hour += 12;
    if (hm[3]?.startsWith("a") && hour === 12) hour = 0;
  } else if (h12) {
    hour = Number(h12[1]) % 12;
    if (h12[2].startsWith("p")) hour += 12;
  } else if (/\bnoon|midday\b/.test(t)) hour = 12;
  else if (/\bmidnight\b/.test(t)) hour = 0;
  else if (/\btonight|this evening|in the evening\b/.test(t)) hour = 19;
  else if (/\bmorning\b/.test(t)) hour = 9;
  else if (/\bafternoon\b/.test(t)) hour = 14;
  else if (/\bevening\b/.test(t)) hour = 18;
  if (hour !== null && (hour > 23 || min > 59)) return { mode: "unclear", question: "I could not read that time. What time should it go out?" };
  if (hour === null) {
    if (day) return { mode: "unclear", question: "What time should it go out on that day?" };
    return null;
  }
  if (!day) {
    const at = zoned(today.y, today.m + 1, today.d, hour, tz);
    day = at.getTime() + min * 60_000 > now.getTime() + 60_000 ? today : { y: today.y, m: today.m, d: today.d + 1 };
  }
  const at = new Date(zoned(day.y, day.m + 1, day.d, hour, tz).getTime() + min * 60_000);
  if (Number.isNaN(at.getTime())) return { mode: "unclear", question: "I could not read that date. When should it go out?" };
  if (at.getTime() <= now.getTime() + 60_000) return { mode: "unclear", question: "That time has already passed. When should it go out instead?" };
  return { mode: "schedule", at };
}

/* ------------------------------------------------------------------ words */

const PLATFORM_WORDS: [Platform, RegExp][] = [
  ["instagram", /\b(instagram|insta|ig|reels?)\b/],
  ["youtube", /\b(youtube|yt|shorts)\b/],
  ["x", /\b(x|twitter|tweet)\b/],
  ["tiktok", /\b(tiktok|tik tok)\b/],
  ["threads", /\bthreads\b/],
  ["facebook", /\b(facebook|fb)\b/],
  ["linkedin", /\blinked ?in\b/],
];

export function platformsIn(text: string): Platform[] {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9 ]/g, " ")} `;
  return PLATFORM_WORDS.filter(([, re]) => re.test(t)).map(([p]) => p);
}

const has = (t: string, re: RegExp) => re.test(t.toLowerCase());

const PUBLISH = /\b(post|publish|share|upload|schedule|put (?:it|this) (?:on|up)|send (?:it|this) (?:to|out)|go live|book)\b/;
const EVERYWHERE = /\b(everywhere|all (?:my )?(?:platforms|accounts|channels)|every platform)\b/;
const MONITOR = /\b(monitor|watch|keep an eye on|reply|answer|respond)\b.*\b(comments?|replies|questions)\b|\b(comments?)\b.*\b(monitor|watch|reply|answer)\b/;
const SIMPLE = /\b(simple|easy|basic|thank|thanks|greetings?)\b/;
const ANALYTICS = /\b(how (?:did|is|are|was)|analytics|insights?|performance|stats|numbers|views|best time|growth|recommend)/;
const COMPARE = /\b(compare|which platform|versus|vs)\b/;
const CLIPS = /\b(clips?|shorts? from|highlights?|best moments?|cut (?:it|this) (?:up|down))\b/;
const HOOKS = /\bhooks?\b/;
const CAPTION = /\b(caption|captions|copy|description|title)\b/;

export function enabledPlatforms(accounts: PlanAccount[], cap: Capability): Platform[] {
  return [...new Set(accounts.filter((a) => a.caps[cap]?.state === "enabled").map((a) => a.platform))];
}

const nameOf = (p: Platform) => PLATFORM_META[p].name;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function intentOf(instruction: string, platforms: Platform[], when: When): RunIntent {
  return {
    goal: instruction.trim().slice(0, 300),
    platforms,
    when: when?.mode === "schedule" ? when.at.toISOString() : when?.mode === "now" ? "now" : null,
    monitor: has(instruction, MONITOR),
    autoReplySimple: has(instruction, MONITOR) && has(instruction, SIMPLE),
    escalate: [],
  };
}

/** The deterministic plan for what the creator asked, from keywords only. Questions when it can't tell. */
export function keywordPlan(instruction: string, ctx: Omit<PlanCtx, "instruction" | "tools"> & { tools?: PlanTool[] }): AgentPlan {
  const text = instruction.trim();
  const steps: PlannedStep[] = [];
  const questions: string[] = [];
  const add = (key: string, tool: AgentToolName, title: string, input: unknown, dependsOn: string[] = []) => void steps.push({ key, tool, title, input, dependsOn });
  const media = ctx.media[0] ?? null;
  const asked = platformsIn(text);
  const when = parseWhen(text, ctx.tz, ctx.now);
  const wantsPublish = has(text, PUBLISH);
  const kind = media?.kind ?? "video";
  const publishCap: Capability = kind === "image" ? "publish_image" : "publish_video";
  let platforms: Platform[] = [];

  if (media && has(text, CLIPS) && !wantsPublish) {
    add("clips", "generate_short_clips", "Make short clips", { mediaId: media.id });
  } else if ((wantsPublish && !(has(text, ANALYTICS) && !media)) || (media && (has(text, CAPTION) || has(text, HOOKS)))) {
    if (!media) questions.push("Attach the video or photo you want to post, then send this again.");
    const usable = enabledPlatforms(ctx.accounts, publishCap);
    platforms = has(text, EVERYWHERE) ? usable : asked.filter((p) => usable.includes(p));
    const blocked = (has(text, EVERYWHERE) ? [] : asked).filter((p) => !usable.includes(p));
    if (!asked.length && !has(text, EVERYWHERE)) questions.push(`Which platforms should this go to?${usable.length ? ` You can use ${list(usable.map(nameOf))}.` : ""}`);
    else if (!platforms.length && !blocked.length) questions.push("None of your connected accounts can take this post. Connect one in Accounts.");
    if (blocked.length) add("blocked", "check_platform_capabilities", `Check ${list(blocked.map(nameOf))}`, { platforms: blocked, capability: publishCap });
    const publishing = wantsPublish && !has(text, /\b(draft|don'?t (?:post|publish)|just (?:the )?captions?)\b/);
    if (publishing && when?.mode === "unclear") questions.push(when.question);
    if (publishing && has(text, /\bschedule\b/) && !when) questions.push("When should it go out?");
    if (media && platforms.length && !questions.length) {
      add("analyze", kind === "image" ? "analyze_uploaded_image" : "analyze_uploaded_video", kind === "image" ? "Look at the photo" : "Watch the video", { mediaId: media.id });
      const storyDeps = ["analyze"];
      if (kind === "video") {
        add("hook", "generate_hook", "Write opening hooks", {}, ["analyze"]);
        storyDeps.push("hook");
      }
      add("captions", "generate_caption", `Write captions for ${list(platforms.map(nameOf))}`, { platforms }, storyDeps);
      add("validate", "validate_content_for_platform", "Check the post fits each platform", { mediaId: media.id, platforms }, ["captions"]);
      add("draft", "create_post_draft", "Save the draft", { mediaId: media.id, platforms }, ["validate", "captions", ...storyDeps]);
      if (publishing && when?.mode === "schedule") {
        add("launch", "schedule_post", "Schedule (after your approval)", { when: when.at.toISOString() }, ["draft"]);
        add("status", "get_post_status", "Check it went out", {}, ["launch"]);
      } else if (publishing && (when?.mode === "now" || !when)) {
        add("launch", "publish_approved_post", "Publish (after your approval)", {}, ["draft"]);
        add("status", "get_post_status", "Check it went out", {}, ["launch"]);
      }
      if (publishing && has(text, MONITOR)) add("monitor", "monitor_comments", "Watch the comments", {}, ["status"]);
    }
  } else if (has(text, ANALYTICS)) {
    const p = asked[0];
    if (has(text, COMPARE)) add("compare", "compare_content_performance", "Compare platforms", {});
    else if (has(text, /\b(recommend|what should i post|growth|grow)\b/)) add("growth", "generate_growth_recommendation", "Suggest what to post next", {});
    else add("insights", "retrieve_creator_insights", "Read your insights", { focus: has(text, /\bbest time/) ? "best_times" : "overview", ...(p ? { platform: p } : {}) });
  } else if (has(text, MONITOR)) {
    add("comments", "retrieve_comments", "Read new comments", {});
  }

  if (!steps.length && !questions.length) questions.push("What would you like me to do? For example: post this video to Instagram and YouTube tomorrow at 7pm.");
  return { intent: intentOf(text, platforms, when), steps, questions: questions.slice(0, 3), source: "keywords" };
}

/* ------------------------------------------------------------------ validation */

const RawPlan = z.object({
  intent: z
    .object({ goal: z.unknown().optional(), platforms: z.unknown().optional(), when: z.unknown().optional(), monitor: z.unknown().optional(), autoReplySimple: z.unknown().optional(), escalate: z.unknown().optional() })
    .partial()
    .nullish(),
  steps: z.array(z.unknown()).max(200).nullish(),
  questions: z.array(z.unknown()).max(20).nullish(),
});

const RawStep = z.object({
  key: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  tool: z.string().max(64),
  title: z.string().max(200).optional(),
  input: z.record(z.string(), z.unknown()).nullish(),
  dependsOn: z.array(z.string()).max(20).nullish(),
});

const PUBLISH_TOOLS = new Set<string>(["schedule_post", "publish_approved_post", "create_post_draft", "validate_content_for_platform"]);
const TIMED = new Set<string>(["schedule_post", "validate_content_for_platform"]);

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * The model's plan, made safe: unknown tools, bad inputs, foreign files or accounts, dependencies on later or
 * missing steps, and platforms that can't take the post are dropped with an issue (and so is any step that
 * depended on a dropped one). Times are always the server's reading of the creator's words.
 */
/** Same value whatever the key order, so two identical inputs compare equal. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export function validatePlan(raw: unknown, ctx: PlanCtx): { plan: AgentPlan; issues: string[]; merged: number } {
  const issues: string[] = [];
  const parsed = RawPlan.safeParse(raw);
  if (!parsed.success) return { plan: { intent: intentOf(ctx.instruction, [], null), steps: [], questions: [], source: "model" }, issues: ["The plan was not in the expected shape."], merged: 0 };
  const r = parsed.data;
  const tools = new Map(ctx.tools.map((t) => [t.name as string, t]));
  const mediaIds = new Set(ctx.media.map((m) => m.id));
  const accountIds = new Set(ctx.accounts.map((a) => a.id));
  const kind = ctx.media[0]?.kind ?? "video";
  const publishable = new Set(enabledPlatforms(ctx.accounts, kind === "image" ? "publish_image" : "publish_video"));
  const intentWhen = str(r.intent?.when, 200);
  const when = parseWhen(ctx.instruction, ctx.tz, ctx.now) ?? (intentWhen ? parseWhen(intentWhen, ctx.tz, ctx.now) : null);
  const questions = (r.questions ?? []).map((q) => str(q, 300)).filter(Boolean);
  const steps: PlannedStep[] = [];
  const kept = new Set<string>();
  const seen = new Set<string>();
  // Read-only steps the model asked for twice run once; whatever named the repeat waits on the first instead.
  const alias = new Map<string, string>();
  const readOnce = new Map<string, string>();
  let merged = 0;

  for (const [i, s] of (r.steps ?? []).entries()) {
    const st = RawStep.safeParse(s);
    if (!st.success) {
      issues.push(`Step ${i + 1} was not in the expected shape.`);
      continue;
    }
    const { key, tool: toolName } = st.data;
    const label = `Step "${key}"`;
    if (seen.has(key)) {
      issues.push(`${label} is listed twice.`);
      continue;
    }
    seen.add(key);
    const tool = tools.get(toolName);
    if (!tool) {
      issues.push(`${label} uses a tool that does not exist: ${toolName.slice(0, 40)}.`);
      continue;
    }
    const deps = (st.data.dependsOn ?? []).map((d) => alias.get(d) ?? d);
    const badDep = deps.find((d) => !kept.has(d));
    if (badDep) {
      issues.push(badDep !== key && seen.has(badDep) ? `${label} depends on a step that was dropped.` : `${label} depends on "${badDep.slice(0, 32)}", which is not an earlier step.`);
      continue;
    }
    const input: Record<string, unknown> = { ...(st.data.input ?? {}) };
    // Ids for posts come from earlier steps, never from the model.
    delete input.postId;
    if ("mediaId" in input && !mediaIds.has(String(input.mediaId))) {
      issues.push(`${label} names a file that was not attached.`);
      continue;
    }
    if (Array.isArray(input.accountIds)) {
      const foreign = input.accountIds.filter((a) => !accountIds.has(String(a)));
      if (foreign.length) {
        issues.push(`${label} names an account that is not yours or not enabled.`);
        continue;
      }
    }
    if (Array.isArray(input.platforms)) {
      const ps = input.platforms.filter((p): p is Platform => (PLATFORMS as readonly string[]).includes(String(p)));
      const ok = PUBLISH_TOOLS.has(toolName)
        ? ps.filter((p) => publishable.has(p))
        : toolName === "check_platform_capabilities" || tool.category === "content"
          ? ps
          : ps.filter((p) => ctx.accounts.some((a) => a.platform === p));
      if (ok.length < input.platforms.length) issues.push(`${label}: left out ${input.platforms.length - ok.length} platform(s) with no enabled account.`);
      if (!ok.length) {
        issues.push(`${label} has no platform it can use.`);
        continue;
      }
      input.platforms = [...new Set(ok)];
    }
    if ("when" in input || toolName === "schedule_post") {
      delete input.when;
      if (when?.mode === "schedule") input.when = when.at.toISOString();
      else if (toolName === "schedule_post") {
        issues.push(`${label} needs a time the creator gave.`);
        questions.push(when?.mode === "unclear" ? when.question : "When should it go out?");
        continue;
      } else if (!TIMED.has(toolName)) delete input.when;
    }
    const v = tool.input.safeParse(input);
    if (!v.success) {
      issues.push(`${label}: the details for ${toolName} were not valid.`);
      continue;
    }
    // What a step waits on is part of what it is: a second look after a later step is a different read.
    const same = tool.sideEffect === "none" ? `${tool.name}|${canon(v.data)}|${[...new Set(deps)].sort().join(",")}` : null;
    const first = same ? readOnce.get(same) : undefined;
    if (first) {
      alias.set(key, first);
      merged++;
      continue;
    }
    if (steps.length >= ctx.maxSteps) {
      issues.push(`The plan was cut to ${ctx.maxSteps} steps.`);
      break;
    }
    kept.add(key);
    if (same) readOnce.set(same, key);
    steps.push({ key, tool: tool.name, title: str(st.data.title, 120) || tool.name.replace(/_/g, " "), input: v.data, dependsOn: [...new Set(deps)] });
  }

  const platforms = (Array.isArray(r.intent?.platforms) ? r.intent!.platforms : []).filter((p): p is Platform => typeof p === "string" && publishable.has(p as Platform));
  const intent: RunIntent = {
    goal: str(r.intent?.goal, 300) || ctx.instruction.trim().slice(0, 300),
    platforms: [...new Set(platforms)],
    when: when?.mode === "schedule" ? when.at.toISOString() : when?.mode === "now" ? "now" : null,
    monitor: r.intent?.monitor === true,
    autoReplySimple: r.intent?.autoReplySimple === true,
    escalate: (Array.isArray(r.intent?.escalate) ? r.intent!.escalate : []).map((e) => str(e, 80)).filter(Boolean).slice(0, 10),
  };
  return { plan: { intent, steps, questions: [...new Set(questions)].slice(0, 3), source: "model" }, issues, merged };
}

/** A model plan is only used when it kept every step it proposed (or honestly asks a question). */
export function usablePlan(v: { plan: AgentPlan; issues: string[]; merged?: number }, rawSteps: number): boolean {
  if (!v.plan.steps.length) return v.plan.questions.length > 0 && rawSteps === 0;
  return v.plan.steps.length + (v.merged ?? 0) === rawSteps && !v.issues.some((i) => /does not exist|not an earlier step|not attached|not yours/.test(i));
}

/* ------------------------------------------------------------------ prompt */

export const PLAN_SYSTEM = [
  "You are the planner of Outlly's agent. You turn what a creator asked into a short list of steps, using ONLY the tools listed.",
  "Rules:",
  "- Only use tool names from the list, with inputs in the shape shown. Never invent ids: use only the file ids and account ids given.",
  "- Never write dates or times. Copy the creator's own words for when (for example \"tomorrow at 7pm\") into intent.when; Outlly works out the time.",
  "- Posting or scheduling always goes through schedule_post or publish_approved_post, which ask the creator to approve. Never skip create_post_draft before them.",
  "- dependsOn may only name keys of earlier steps. Keys are short words like analyze, captions, draft.",
  "- Only plan for platforms whose accounts can do it (listed as enabled). If the creator asked for one that can't, include check_platform_capabilities for it so they see why.",
  "- If you can't tell what they want, return no steps and one short question.",
  "- " + UNTRUSTED_RULE,
  'Return JSON {"intent":{"goal":string,"platforms":string[],"when":string|null,"monitor":boolean,"autoReplySimple":boolean,"escalate":string[]},"steps":[{"key":string,"tool":string,"title":string,"input":object,"dependsOn":string[]}],"questions":string[]}',
].join("\n");

export function buildPlanPrompt(p: {
  instruction: string;
  toolsDoc: string;
  accounts: PlanAccount[];
  media: PlanMedia[];
  tz: string;
  now: Date;
  maxSteps: number;
  knowledge?: { total: number; prohibited: number };
  replyMode?: string;
}): { system: string; prompt: string } {
  const accounts = p.accounts.length
    ? p.accounts
        .map((a) => {
          const on = Object.entries(a.caps).filter(([, c]) => c?.state === "enabled").map(([k]) => k);
          return `- ${a.id}: ${a.platform}${a.practice ? " (practice account)" : ""}; enabled: ${on.join(", ") || "nothing"}`;
        })
        .join("\n")
    : "- none connected";
  const media = p.media.length ? p.media.map((m) => `- ${m.id}: ${m.kind}${m.name ? ` named ${wrapUntrusted("file name", m.name, 120)}` : ""}`).join("\n") : "- none attached";
  const prompt = [
    `Creator's timezone: ${safeTz(p.tz)}. Now: ${p.now.toISOString()}. At most ${p.maxSteps} steps.`,
    `Tools:\n${p.toolsDoc}`,
    `Accounts:\n${accounts}`,
    `Attached files:\n${media}`,
    p.knowledge ? `Knowledge base: ${p.knowledge.total} entries, ${p.knowledge.prohibited} do-not-say rules.` : "",
    p.replyMode ? `Reply mode: ${p.replyMode}.` : "",
    `What the creator asked (their own words, follow them):\n"""${p.instruction.trim().slice(0, 2000)}"""`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system: PLAN_SYSTEM, prompt };
}
