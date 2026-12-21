import { seedOf } from "./notify-assist";
import { NOTIFY_CONFIG_DEFAULT, type IdleStep, type IdleTier } from "./notify-config-core";
import type { GreetSlot } from "./notify-core";

/**
 * R1550: the warm voice of Outlly's own nudges. Food apps taught everyone what a good nudge sounds like: it
 * asks after you first ("did you eat today?") and only then mentions the thing it wants. This file writes
 * that second line for every greeting, away nudge and goal nudge, from one creator's own week.
 *
 * Two rules keep it honest:
 *   1. Every number in a line comes from NudgeFacts, which the sweep reads from the creator's own posts. A
 *      line never says "your audience grew" or "3 people asked about you"; it can only say what is true.
 *   2. The same creator, day and slot always read the same words (the seed), so a retry never reads
 *      differently, and the next day reads differently on purpose.
 *
 * No database here, so a test can ask what a creator with two drafts reads at night.
 */
export interface NudgeFacts {
  /** Drafts still in the active views. */
  drafts: number;
  /** Posts scheduled to go out in the next 24 hours. */
  dueSoon: number;
  /** Every post scheduled from now on, the next 24 hours included (so "nothing scheduled" is only said when true). */
  scheduled?: number;
  /** Real posts out in the creator's current week, and their weekly goal (0 = no goal). */
  weekDone: number;
  goal: number;
  /** Weeks in a row the goal was met. */
  streak: number;
  /** Whole days since the last real post went live; null when nothing has ever gone out. */
  lastPostDays: number | null;
  /** Whole days since the creator was last here (away nudges only). */
  awayDays?: number;
  /** A creator on Indian time gets the odd Hinglish aside, the way the food apps write to them. */
  india?: boolean;
}

export const NO_FACTS: NudgeFacts = { drafts: 0, dueSoon: 0, weekDone: 0, goal: 0, streak: 0, lastPostDays: null };

const pick = <T,>(arr: readonly T[], seed: string, salt: string) => arr[seedOf(`${seed}:${salt}`) % arr.length];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** "Your draft" or "Your 3 drafts": no "your 1 draft". */
const yourDrafts = (n: number) => (n === 1 ? "your draft" : `your ${n} drafts`);
const isAre = (n: number) => (n === 1 ? "is" : "are");

export const INDIA_ZONES = new Set(["Asia/Kolkata", "Asia/Calcutta"]);

/**
 * `{name}` filled with a first name. With no name the placeholder goes away cleanly ("We miss you." rather
 * than "We miss you, there.").
 */
export function fillName(line: string, name: string) {
  const n = name.trim();
  if (n) return line.replaceAll("{name}", n).trim();
  return cap(line.replace(/^\{name\},?\s*/, "").replace(/,?\s*\{name\}/g, "").replace(/\s+([.?!,])/g, "$1").trim());
}

/** The caring half: asked first, before anything about posts. One per slot, chosen by the seed. */
const CARE: Record<GreetSlot, string[]> = {
  morning: ["Breakfast first, okay?", "Drink some water first.", "Stretch a little first."],
  afternoon: ["Eat first, then the rest.", "Take a proper break first.", "Drink some water, then this."],
  evening: ["Have some tea first.", "Rest a bit first.", "Eat something first."],
  night: ["Eat something before bed.", "Phone down soon, okay?"],
};
const CARE_INDIA: Record<GreetSlot, string[]> = {
  morning: ["Pehle chai, phir kaam."],
  afternoon: ["Pehle khaana khao."],
  evening: ["Chai break toh banta hai."],
  night: ["Khaana kha ke sona, okay?"],
};

const CARE_TOPIC = /\b(eat|eaten|ate|lunch|dinner|breakfast|food|water|tea|chai|coffee|sleep|bed|late|khaana|phone)\b/i;
/** A care line on the same topic as the title ("Did you eat lunch?" then "Eat first") reads like a bot, so it is dropped. */
export const echoes = (title: string, care: string) => CARE_TOPIC.test(title) && CARE_TOPIC.test(care);

/** What is true about this creator's posts right now, as one line. The most useful truth wins. */
export function factLine(slot: GreetSlot, f: NudgeFacts, seed: string) {
  const night = slot === "night";
  const left = Math.max(0, f.goal - f.weekDone);
  if (f.dueSoon > 0) {
    const n = f.dueSoon;
    return pick(
      night
        ? [`${plural(n, "post")} ${isAre(n)} going out in the next day, so sleep easy. We have it.`, `${plural(n, "post")} ${isAre(n)} lined up for the next day. Nothing for you to do tonight.`]
        : [`${plural(n, "post")} ${isAre(n)} going out in the next day. All set, nothing for you to do.`, `${plural(n, "post")} ${isAre(n)} lined up for the next day. We have it from here.`],
      seed,
      "due",
    );
  }
  if (f.goal > 0 && f.weekDone >= f.goal) {
    const run = f.streak >= 2 ? ` That is ${f.streak} weeks in a row.` : "";
    return pick([`${plural(f.weekDone, "post")} out this week and your goal of ${f.goal} is done. Proud of you.${run}`, `Weekly goal done: ${f.weekDone} out, ${f.goal} planned. Rest is allowed too.${run}`], seed, "met");
  }
  if (f.drafts > 0) {
    const d = f.drafts;
    return pick(
      night
        ? [`${cap(yourDrafts(d))} will still be here tomorrow. Sleep first.`, `${cap(yourDrafts(d))} ${isAre(d)} saved and safe. Pick ${d === 1 ? "it" : "one"} up tomorrow, fresh.`]
        : [`${cap(yourDrafts(d))} ${isAre(d)} waiting for you. Pick ${d === 1 ? "it" : "one"} up when you have a minute.`, `${cap(yourDrafts(d))} ${d === 1 ? "misses" : "miss"} you a little. Five minutes and ${d === 1 ? "it" : "one"} is out.`],
      seed,
      "drafts",
    );
  }
  if (f.goal > 0)
    return f.weekDone > 0
      ? pick([`${f.weekDone} of ${f.goal} posts out this week. Just ${left} more and the week is yours.`, `You are ${plural(left, "post")} away from your goal this week. Totally doable.`], seed, "goal")
      : pick([`Nothing out yet this week, and that is fine. One small post starts your goal of ${f.goal}.`, `Your goal this week is ${plural(f.goal, "post")}. The first one can be tiny.`], seed, "goal0");
  // Something already scheduled further out is the truth that matters (a first post on its way, a break that is planned).
  const later = Math.max(0, (f.scheduled ?? 0) - f.dueSoon);
  if (later > 0)
    return pick([`${plural(later, "post")} ${isAre(later)} scheduled for later on. Nothing needs you today.`, `Your next ${later === 1 ? "post is" : `${later} posts are`} already scheduled. Today is a free day.`], seed, "later");
  if (f.lastPostDays !== null && f.lastPostDays >= 3)
    return pick([`It has been ${f.lastPostDays} days since your last post. Your people would love to hear from you.`, `Your last post went out ${f.lastPostDays} days ago. One small one is plenty.`], seed, "last");
  if (f.lastPostDays === null)
    return pick(["Your first post is one upload away. Whenever you are ready.", "Nothing posted yet, and that is okay. Your first one can be small."], seed, "first");
  return night
    ? pick(["Nothing is scheduled for tomorrow yet. Sleep on an idea and plan it in the morning.", "Your calendar is clear for tomorrow. Rest up, plan later."], seed, "clear")
    : pick(["Nothing is scheduled yet. A few minutes now sets up the day.", "Your calendar is clear. Line up one post and it is off your mind."], seed, "clear");
}

/**
 * The line under a greeting: a caring aside most days (two in three), then the truth about their posts.
 * `title` is the greeting already picked, so the aside never repeats its question.
 */
export function greetingBody(slot: GreetSlot, f: NudgeFacts, seed: string, title = "") {
  const fact = factLine(slot, f, seed);
  if (seedOf(`${seed}:care?`) % 3 === 0) return fact;
  const pool = f.india ? [...CARE[slot], ...CARE_INDIA[slot]] : CARE[slot];
  const care = pick(pool, seed, "care");
  return echoes(title, care) ? fact : `${care} ${fact}`;
}

/**
 * The body a nudge falls back to when it reaches the creator late (a retry after an outage, an admin resend): the
 * facts it was written with may no longer be true, so it says nothing about their posts.
 */
export function laterBody(seed: string) {
  return pick(["Your posts are right where you left them.", "Outlly is here whenever you are.", "Come say hi when you have a minute."], seed, "later");
}

/** How long the facts in a nudge stay true enough to send: past this, laterBody() goes out instead. */
export const FACTS_FRESH_MS = 2 * 3600_000;

/** Titles the away nudges rotate through while the admin keeps the default one. Facts never go in a title. */
export const IDLE_TITLES: Record<IdleTier, string[]> = {
  m30: ["Left something behind, {name}?", "That was quick, {name}.", "Come back soon, {name}?"],
  h24: ["Did you eat today, {name}?", "Hey {name}, how was your day?", "Had some water today, {name}?"],
  d3: ["Hey {name}, everything okay?", "Just checking on you, {name}.", "{name}, where did you go?"],
  d7: ["We miss you, {name}.", "Long time no see, {name}.", "{name}, come back to us?"],
};

function idleBody(tier: IdleTier, f: NudgeFacts, seed: string) {
  const d = f.drafts;
  const away = Math.max(0, Math.floor(f.awayDays ?? 0));
  if (tier === "m30")
    return d > 0
      ? pick([`${cap(yourDrafts(d))} ${isAre(d)} saved right where you left ${d === 1 ? "it" : "them"}.`, `${cap(yourDrafts(d))} ${isAre(d)} waiting. Finish while the idea is fresh.`], seed, "m30d")
      : pick(["Your next post is one tap away. Come finish while the idea is fresh.", "The idea is still warm. Come back and catch it."], seed, "m30");
  if (tier === "h24") {
    if (f.dueSoon > 0) return `${plural(f.dueSoon, "post")} ${isAre(f.dueSoon)} going out in the next day, all on track. Just checking on you.`;
    if (d > 0) return pick([`Eat first. Then ${yourDrafts(d)} ${isAre(d)} ready when you are.`, `Take care of you first. ${cap(yourDrafts(d))} can wait a little.`], seed, "h24d");
    return pick(["Eat something, drink some water. Then five minutes for tomorrow's post?", "Take care of you first. Tomorrow's post takes five minutes when you are ready."], seed, "h24");
  }
  const since = away >= 2 ? `${tier === "d3" ? "Haven't seen you in" : "It has been"} ${away} days.` : "";
  let rest: string;
  if (d > 0) rest = `${cap(yourDrafts(d))} ${isAre(d)} safe with us.`;
  else if (f.goal > 0 && f.weekDone < f.goal) rest = f.weekDone > 0 ? `${f.weekDone} of ${f.goal} out this week, still time.` : `Your goal is ${plural(f.goal, "post")} a week, and one small post is a start.`;
  else if (tier === "d7" && f.lastPostDays !== null && f.lastPostDays >= 7) rest = `Your last post went out ${f.lastPostDays} days ago.`;
  else rest = "";
  const close = tier === "d3" ? pick(["One small post is plenty when you are back.", "No rush. We are here when you are."], seed, "d3") : pick(["No guilt. One small post when you are ready.", "No pressure. Pick up wherever you like."], seed, "d7");
  return [since, rest, close].filter(Boolean).join(" ");
}

/**
 * An away nudge. Whatever the admin typed is sent as typed; only the built-in title and body are replaced
 * by the rotating, personal ones.
 */
export function idleCopy(tier: IdleTier, step: Pick<IdleStep, "title" | "body">, f: NudgeFacts, seed: string, name: string) {
  const def = NOTIFY_CONFIG_DEFAULT.idle[tier];
  const title = fillName(step.title === def.title ? pick(IDLE_TITLES[tier], seed, "title") : step.title, name);
  const body = step.body === def.body ? idleBody(tier, f, seed) : fillName(step.body, name);
  return { title, body };
}

/** The Friday "behind on your goal" nudge, in the same voice. done < goal always (the sweep checks). */
export function goalNudgeCopy(name: string, g: { done: number; goal: number; streak: number }, seed: string) {
  const left = Math.max(1, g.goal - g.done);
  const more = plural(left, "more post", "more posts");
  const title = fillName(pick([`Psst, {name}. Just ${more} this week?`, `{name}, you are ${more.replace("more ", "")} away`, `So close, {name}. ${cap(more)} to go.`], seed, "goal"), name);
  const done = g.done > 0 ? `${g.done} of ${g.goal} out this week.` : "Nothing out yet this week, and that is fine.";
  const run = g.streak >= 1 ? ` Keep your ${g.streak}-week run going.` : "";
  return { title, body: `${done} The weekend is still yours.${run}` };
}
