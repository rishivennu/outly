/**
 * R1574: the agent explains why content does well or badly from the creator's own numbers (lib/agent/diagnose-core.ts,
 * lib/agent/diagnose.ts), routes those questions to it, keeps the chat in context, says what a run found instead of
 * its plan, refuses to loop on a request that just failed, and offers follow ups that fit the answer.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { DIAGNOSE_DAYS, FREE_LINE, MIN_BASELINE, MISSING_FRAMES, MISSING_WATCH, answers, diagnose, diagnosisSuggestions, diagnosisText, median, missingOf, observedOf, relWords, windowRead, type DiagTarget, type DiagnoseAsk, type Traits } from "../lib/agent/diagnose-core";
import { diagnoseAsk, parseInsightTurn } from "../lib/agent/insight-core";
import { REPEAT_WINDOW_MS, readMessageData, repeatedFailure, runSummary, storeMessageData } from "../lib/agent/engine-core";
import { HISTORY_MESSAGES, buildPlanPrompt, chatHistory } from "../lib/agent/planner-core";
import { messageSuggestions } from "../components/agent/workspace-core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
const planner = { calls: 0 };
mock.module("../lib/agent/planner", () => ({
  planRun: async () => {
    planner.calls++;
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["Which video do you mean?"], source: "keywords" };
  },
}));
const model = { calls: 0 };
mock.module("../lib/agent/ai", () => ({
  agentModel: async () => {
    model.calls++;
    return null;
  },
}));

const H = 3_600_000;
const DAY = 24 * H;
const NOW = new Date("2026-06-15T12:00:00.000Z");
const O = { tz: "UTC", now: NOW };
const WHY: DiagnoseAsk = { platforms: null, format: null, focus: "why", limit: null };

let n = 0;
/** One published destination, read at `readH` hours after it went out and checked again at `checkedH`. */
function tgt(views: number, o: { platform?: string; ageH?: number; readH?: number; checkedH?: number | null; format?: string | null; traits?: Traits | null; likes?: number; rows?: boolean } = {}): DiagTarget {
  const ageH = o.ageH ?? 10 * 24;
  const pub = new Date(NOW.getTime() - ageH * H);
  const readH = o.readH ?? 70;
  const checkedH = o.checkedH === undefined ? ageH : o.checkedH;
  const id = `t${++n}`;
  return {
    targetId: id,
    postId: `p${n}`,
    title: `Clip ${"abcdefghijklmnopqrstuvwxyz"[n % 26]}`,
    platform: o.platform ?? "instagram",
    format: o.format ?? null,
    publishedAt: pub,
    checkedAt: checkedH === null ? null : new Date(pub.getTime() + checkedH * H),
    rows: o.rows === false ? [] : [{ capturedAt: new Date(pub.getTime() + readH * H), views, likes: o.likes ?? 0, comments: 0, shares: 0, saves: 0 }],
    traits: o.traits ?? null,
  };
}
const row = (pub: Date, h: number, views: number) => ({ capturedAt: new Date(pub.getTime() + h * H), views, likes: 0, comments: 0, shares: 0, saves: 0 });
const numbersIn = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((x) => Number(x.replace(/,/g, "")));

describe("R1574 diagnosis: a post is read at an age only when it was really read then", () => {
  const pub = new Date(NOW.getTime() - 200 * H);
  const base = { publishedAt: pub, checkedAt: null as Date | null };
  test("too young, no numbers, not read", () => {
    expect(windowRead({ publishedAt: new Date(NOW.getTime() - 10 * H), checkedAt: null, rows: [] }, 24, NOW)).toEqual({ measured: false, why: "too_young" });
    expect(windowRead({ ...base, rows: [] }, 24, NOW)).toEqual({ measured: false, why: "no_numbers" });
    expect(windowRead({ ...base, checkedAt: new Date(pub.getTime() + 20 * H), rows: [row(pub, 10, 100)] }, 24, NOW)).toEqual({ measured: false, why: "not_read" });
  });
  test("the total up to an age counts once a later row or the last sync check shows it was read past it", () => {
    const rows = [row(pub, 10, 100), row(pub, 30, 50)];
    expect(windowRead({ ...base, rows }, 24, NOW)).toEqual({ measured: true, totals: { views: 100, likes: 0, comments: 0, shares: 0, saves: 0 } });
    expect(windowRead({ ...base, rows }, 72, NOW)).toEqual({ measured: false, why: "not_read" });
    expect(windowRead({ ...base, checkedAt: new Date(pub.getTime() + 80 * H), rows }, 72, NOW)).toMatchObject({ measured: true, totals: { views: 150 } });
  });
  test("a first read a little after the age counts; one far after it does not", () => {
    expect(windowRead({ ...base, rows: [row(pub, 30, 400)] }, 24, NOW)).toMatchObject({ measured: true, totals: { views: 400 } });
    expect(windowRead({ ...base, rows: [row(pub, 40, 400)] }, 24, NOW)).toEqual({ measured: false, why: "not_read" });
  });
  test("median", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe("R1574 diagnosis: like is compared with like", () => {
  test("each platform has its own usual number, and a post is judged against its own platform", () => {
    const ig = [100, 200, 300, 400].map((v) => tgt(v));
    const yt = [1000, 2000, 3000].map((v) => tgt(v, { platform: "youtube" }));
    const d = diagnose([...ig, ...yt], WHY, { now: NOW, personal: false });
    expect(d.platforms.map((p) => [p.platform, p.window, p.n, p.median])).toEqual([["instagram", "72h", 4, 250], ["youtube", "72h", 3, 2000]]);
    expect(d.worst[0]).toMatchObject({ platform: "instagram", value: 100, median: 250 });
    expect(d.worst.find((s) => s.platform === "youtube")).toMatchObject({ value: 1000, median: 2000, ratio: 0.5 });
    expect(d.best.map((s) => [s.platform, s.value, s.ratio])).toEqual([["instagram", 400, 1.6], ["youtube", 3000, 1.5]]);
  });
  test("format medians need 5 posts of a format and more than one format", () => {
    const reels = [100, 200, 300, 400, 500].map((v) => tgt(v, { format: "reel" }));
    const cards = [1000, 1100, 1200, 1300, 1400].map((v) => tgt(v, { format: "carousel" }));
    const d = diagnose([...reels, ...cards], WHY, { now: NOW, personal: false });
    expect(d.platforms[0]!.formats).toEqual([{ format: "reel", n: 5, median: 300 }, { format: "carousel", n: 5, median: 1200 }]);
    expect(d.worst[0]).toMatchObject({ value: 100, median: 300 });
    const fewer = diagnose([...reels, ...cards.slice(1)], WHY, { now: NOW, personal: false });
    expect(fewer.platforms[0]!.formats.map((f) => f.format)).toEqual(["reel"]);
    const one = diagnose(reels, WHY, { now: NOW, personal: false });
    expect(one.platforms[0]!.formats).toEqual([]);
  });
  test("under the floor there is no usual number, and the answer says how many are needed", () => {
    const d = diagnose([tgt(100), tgt(200)], WHY, { now: NOW, personal: false });
    expect(d.platforms[0]).toMatchObject({ window: null, median: null, n: 2 });
    expect(d.best).toEqual([]);
    expect(d.worst).toEqual([]);
    expect(missingOf(d).some((l) => l.includes(`I need at least ${MIN_BASELINE}`))).toBe(true);
    expect(diagnosisText(d)).toStartWith("I can't compare your posts yet");
  });
  test("too new, unread and unsynced posts are counted and named, never compared", () => {
    const d = diagnose([tgt(100), tgt(200), tgt(300), tgt(50, { ageH: 30, readH: 20, checkedH: 30 }), tgt(0, { rows: false }), tgt(70, { readH: 10, checkedH: 20 })], WHY, { now: NOW, personal: false });
    expect(d).toMatchObject({ looked: 6, unsynced: 1, young: 1, notRead: 1 });
    expect(d.platforms[0]).toMatchObject({ n: 3, median: 200 });
    const missing = missingOf(d);
    expect(missing).toContain("1 published post has no numbers in Outlly yet. Numbers arrive a while after a post goes out.");
    expect(missing).toContain("1 post is too new to compare at the same age as the rest.");
    expect(missing).toContain("1 post was not read at that age, so it is left out of the comparison.");
  });
  test("a platform without views is judged on likes, comments, shares and saves", () => {
    const d = diagnose([10, 20, 30].map((l) => tgt(0, { platform: "linkedin", likes: l })), WHY, { now: NOW, personal: false });
    expect(d.platforms[0]).toMatchObject({ metric: "engagement", median: 20 });
  });
  test("the weakest N, newest trend against the ones before", () => {
    const list = [500, 400, 300, 200, 100, 600].map((v) => tgt(v));
    const worst = diagnose(list, { ...WHY, focus: "worst", limit: 2 }, { now: NOW, personal: false });
    expect(worst.best).toEqual([]);
    expect(worst.worst.map((s) => s.value)).toEqual([100, 200]);
    const trend = [10, 10, 10, 100, 100, 100].map((v, i) => tgt(v, { ageH: 100 + i * 24 }));
    const t = diagnose(trend, WHY, { now: NOW, personal: false }).platforms[0]!.trend;
    expect(t).toEqual({ newest: 3, newestMedian: 10, before: 3, beforeMedian: 100, changePct: -90 });
  });
});

describe("R1574 diagnosis: patterns only from the perk, with enough posts on each side", () => {
  const cta = (v: number, has: boolean) => tgt(v, { traits: { hasCta: has } });
  const list = () => [cta(300, true), cta(320, true), cta(340, true), cta(100, false), cta(110, false), cta(120, false)];
  test("with the perk a clear gap is a pattern; without it there are none and the plan line says why", () => {
    const d = diagnose(list(), WHY, { now: NOW, personal: true });
    expect(d.patterns.map((p) => [p.key, p.nWith, p.nWithout])).toEqual([["cta", 3, 3]]);
    expect(d.patterns[0]!.liftPct).toBeGreaterThan(0);
    expect(diagnosisText(d)).not.toContain(FREE_LINE);
    expect(diagnosisText(d)).toContain("### Possible explanations");
    const free = diagnose(list(), WHY, { now: NOW, personal: false });
    expect(free.patterns).toEqual([]);
    expect(diagnosisText(free)).toContain(FREE_LINE);
    expect(diagnosisText(free)).not.toContain("### Possible explanations");
  });
  test("two posts on one side are not a pattern", () => {
    const d = diagnose(list().slice(1), WHY, { now: NOW, personal: true });
    expect(d.patterns).toEqual([]);
  });
});

describe("R1574 diagnosis: the words", () => {
  test("sections, missing watch time for videos, and no number that is not from the data", () => {
    const list = [120, 480, 900, 1500, 2600].map((v) => tgt(v));
    const d = diagnose(list, { ...WHY, format: "video" }, { now: NOW, personal: false });
    const text = diagnosisText(d);
    for (const h of ["### Observed findings", "### Missing information", "### What to try"]) expect(text).toContain(h);
    expect(text).toContain(MISSING_WATCH);
    expect(text).toContain(MISSING_FRAMES);
    expect(text).not.toMatch(/[\u2013\u2014]/);
    const scored = [...d.best, ...d.worst];
    const allowed = new Set<number>([...list.map((t) => t.rows[0]!.views), 900, 5, 72, 24, 7, DIAGNOSE_DAYS, MIN_BASELINE, ...scored.map((s) => Math.round(Math.abs(s.ratio - 1) * 100)), d.best.length, d.worst.length, 2]);
    for (const x of numbersIn(text)) expect(allowed.has(x), `${x} in: ${text}`).toBe(true);
  });
  test("no posts: says exactly what is missing", () => {
    const d = diagnose([], WHY, { now: NOW, personal: false });
    expect(diagnosisText(d)).toStartWith(`I can't say how your posts are doing yet: I found no published posts from the last ${DIAGNOSE_DAYS} days`);
    expect(answers(observedOf(d), missingOf(d))).toBe(true);
    expect(answers(["no digits here"], [])).toBe(false);
  });
  test("relative words", () => {
    expect(relWords(1)).toBe("at your usual");
    expect(relWords(1.4)).toBe("40% above your usual");
    expect(relWords(0.75)).toBe("25% below your usual");
  });
  test("follow ups fit the answer; 'Same for' only names another measured platform when the question named one", () => {
    const list = [100, 200, 300, 400].map((v) => tgt(v));
    const d = diagnose(list, WHY, { now: NOW, personal: false });
    expect(diagnosisSuggestions(d, ["instagram", "youtube"]).map((s) => s.label)).toEqual(["Show my 3 weakest posts", "Compare with last month", "Plan next week's posts"]);
    const named = diagnose(list, { ...WHY, platforms: ["instagram"] }, { now: NOW, personal: false });
    const s = diagnosisSuggestions(named, ["instagram", "youtube"]);
    expect(s.map((x) => x.label)).toContain("Same for YouTube");
    expect(s.length).toBeLessThanOrEqual(4);
    const worst = diagnose(list, { ...WHY, focus: "worst", limit: 3 }, { now: NOW, personal: false });
    expect(diagnosisSuggestions(worst, ["instagram"])[0]).toEqual({ label: "Why are they weak?", prompt: "Why aren't my posts performing well?" });
    expect(diagnosisSuggestions(diagnose([], WHY, { now: NOW, personal: false }), [])).toEqual([]);
  });
});

describe("R1574 routing: performance questions reach the diagnosis", () => {
  const ask = (s: string) => parseInsightTurn(s, O);
  test("diagnostic phrasings, typos included", () => {
    for (const s of ["Why aren't my videos performing well?", "why are my reels getting low views", "what's wrong with my content", "why is my reach down", "how can I get more views", "why arent my videos performaming", "Why aren\u2019t my posts doing well on Instagram?"]) {
      expect(ask(s)?.action, s).toBe("diagnose");
    }
    expect(ask("Show my 3 weakest videos")).toMatchObject({ action: "diagnose", focus: "worst" });
    expect(diagnoseAsk("Show my 3 weakest videos", "show my 3 weakest videos")).toMatchObject({ focus: "worst", limit: 3, format: "video" });
    expect(diagnoseAsk("Why aren't my YouTube videos performing well?", "why aren't my youtube videos performing well?")).toMatchObject({ focus: "why", platforms: ["youtube"], format: "video" });
  });
  test("questions about the agent's own failures are not a content diagnosis", () => {
    for (const s of ["why did it fail?", "why can't you change them", "why are you unable to do that", "Why aren't my posts syncing?", "Which of my posts did best, and why?"]) {
      expect(ask(s)?.action, s).not.toBe("diagnose");
    }
  });
  test("existing lookups are unchanged", () => {
    expect(ask("Show my top posts this month")).toMatchObject({ action: "top_posts" });
    expect(ask("Which post got the most views?")).toMatchObject({ action: "top_posts", limit: 1 });
    expect(ask("How did my last post do?")).toMatchObject({ action: "post_numbers" });
    expect(ask("What's the best time to post?")).toMatchObject({ action: "best_times" });
  });
});

describe("R1574 chat: what a run found, repeats, follow ups, context", () => {
  const base = { status: "completed" as const, question: null, error: null, practice: false };
  test("the summary says what the steps found and never 'Plan: N steps'", () => {
    const text = runSummary(base, [
      { title: "Read your numbers", status: "done", outcome: null, message: "Your best post had 4,200 views." },
      { title: "Write a caption", status: "done", outcome: null, message: "Done." },
    ]);
    expect(text).toContain("Read your numbers: Your best post had 4,200 views.");
    expect(text).toContain("Also done: Write a caption.");
    expect(text).not.toMatch(/Plan: \d+ steps/);
  });
  test("the same failed request within minutes is answered, not run again", () => {
    const at = new Date(NOW.getTime() - 60_000);
    const last = { instruction: "Publish my video to YouTube", status: "failed", error: null, failedStep: { title: "Publish to YouTube", message: "The account needs reconnecting." }, at };
    const said = repeatedFailure("publish my video to youtube!", last, NOW);
    expect(said).toContain('"Publish to YouTube" failed: The account needs reconnecting');
    expect(said).toContain("I haven't started it");
    expect(repeatedFailure("Publish my video to Instagram", last, NOW)).toBeNull();
    expect(repeatedFailure("Publish my video to YouTube", { ...last, status: "completed" }, NOW)).toBeNull();
    expect(repeatedFailure("Publish my video to YouTube", { ...last, at: new Date(NOW.getTime() - REPEAT_WINDOW_MS - 1) }, NOW)).toBeNull();
    expect(repeatedFailure("Publish my video to YouTube", null, NOW)).toBeNull();
  });
  test("message data is read defensively and capped", () => {
    expect(readMessageData(null)).toBeNull();
    expect(readMessageData("not json")).toBeNull();
    expect(readMessageData('{"suggestions":[{"label":1}]}')).toBeNull();
    const many = { suggestions: Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, prompt: "x".repeat(500) })) };
    const v = readMessageData(JSON.stringify(many))!;
    expect(v.suggestions!.length).toBe(4);
    expect(v.suggestions![0]!.prompt.length).toBe(200);
    expect(storeMessageData(null)).toBeNull();
    expect(JSON.parse(storeMessageData({ suggestions: [{ label: "A", prompt: "B" }] })!)).toEqual({ suggestions: [{ label: "A", prompt: "B" }] });
  });
  test("the newest agent answer's follow ups replace the general chips", () => {
    const agent = { role: "agent" as const, data: { suggestions: [{ label: "Show my 3 weakest videos", prompt: "Show my 3 weakest videos" }] } };
    expect(messageSuggestions([{ role: "user", data: null }, agent])).toEqual([{ id: "follow-0", label: "Show my 3 weakest videos", prompt: "Show my 3 weakest videos" }]);
    expect(messageSuggestions([agent, { role: "user", data: null }])).toBeNull();
    expect(messageSuggestions([{ role: "agent", data: null }])).toBeNull();
    expect(messageSuggestions([])).toBeNull();
    expect(messageSuggestions(null)).toBeNull();
  });
  test("the planner sees the chat so far, minus this message, clipped and marked untrusted", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({ role: i % 2 ? "agent" : "user", text: `Message ${i} ${"word ".repeat(100)}` }));
    rows.push({ role: "system", text: "internal" }, { role: "user", text: "Do the same for YouTube" });
    const h = chatHistory(rows, "Do the same for YouTube", { instruction: "Add hashtags on Instagram", status: "completed", tools: ["bulk_add_hashtags"] })!;
    expect(h.messages.length).toBe(HISTORY_MESSAGES);
    expect(h.messages.every((m) => m.text.length <= 300 && !m.text.startsWith("Do the same"))).toBe(true);
    expect(h.messages[h.messages.length - 1]!.text).toStartWith("Message 8");
    expect(chatHistory([{ role: "user", text: "hi" }], "hi", null)).toBeNull();
    const { prompt } = buildPlanPrompt({ instruction: "Do the same for YouTube", toolsDoc: "- bulk_add_hashtags {}", accounts: [], media: [], tz: "UTC", now: NOW, maxSteps: 10, history: h });
    expect(prompt).toContain("Earlier in this chat");
    expect(prompt).toContain("Previous task in this chat (completed)");
    expect(prompt).toContain("bulk_add_hashtags");
    expect(prompt.indexOf("Earlier in this chat")).toBeLessThan(prompt.lastIndexOf("Do the same for YouTube"));
    expect(buildPlanPrompt({ instruction: "x", toolsDoc: "", accounts: [], media: [], tz: "UTC", now: NOW, maxSteps: 10 }).prompt).not.toContain("Earlier in this chat");
  });
});

/* ------------------------------------------------------------------ the database */

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let tasks: typeof import("../lib/agent/task");
let engine: typeof import("../lib/agent/engine");
let diag: typeof import("../lib/agent/diagnose");
let encrypt: (s: string) => string;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  tasks = await import("../lib/agent/task");
  engine = await import("../lib/agent/engine");
  diag = await import("../lib/agent/diagnose");
}, 60_000);
afterAll(async () => {
  await db?.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `D${t}`, email: `r1574-intel-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1574-intel-${t}`, name: "Agent intel", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;
let seq = 0;
/** A video published `days` ago on Instagram, read at 70 hours and checked again just now. */
async function published(c: Creator, days: number, views: number | null, title = `Video ${++seq}`) {
  const at = new Date(Date.now() - days * DAY);
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `v-${seq}.mp4`, storageKey: `r1574-intel/${c.t}-${seq}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status: "published", title, scheduledAt: at, publishedAt: at } });
  const target = await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `About ${title}.`, platformStatus: "published", publishedAt: at, metricsCheckedAt: new Date() } });
  if (views !== null) await db.targetMetric.create({ data: { targetId: target.id, views, capturedAt: new Date(at.getTime() + 70 * H) } });
  return { post: p, target };
}

describe("R1574 diagnosis against the database", () => {
  test("only this creator's published posts, compared at the same age, with the plan line and nothing changed", async () => {
    const c = await creator();
    const other = await creator();
    for (const v of [100, 200, 300, 1000]) await published(c, 10, v);
    await published(c, 10, null);
    await published(other, 10, 999_999, "Not yours");
    diag.forgetDiagnoses();
    const before = await db.postTarget.findMany({ where: { post: { userId: c.user.id } }, orderBy: { id: "asc" }, select: { id: true, platformStatus: true, caption: true } });
    const out = await diag.diagnoseFor(await tasks.whoOf(c.session), { platforms: null, format: "video", focus: "why", limit: null });
    expect(out.looked).toBe(5);
    expect(out.compared).toBe(4);
    expect(out.text).toContain("Instagram: your usual is 250 views at 72 hours (the median of 4 videos).");
    expect(out.text).toContain("1 published video has no numbers in Outlly yet.");
    expect(out.text).toContain(FREE_LINE);
    expect(out.text).not.toContain("999,999");
    expect(out.text).not.toContain("Not yours");
    expect(out.lines.length).toBe(4);
    expect(out.suggestions.map((s) => s.label)).toContain("Show my 3 weakest videos");
    expect(await db.postTarget.findMany({ where: { post: { userId: c.user.id } }, orderBy: { id: "asc" }, select: { id: true, platformStatus: true, caption: true } })).toEqual(before);
  }, 60_000);

  test("a creator with nothing published is told what is missing", async () => {
    const c = await creator();
    diag.forgetDiagnoses();
    const out = await diag.diagnoseFor(await tasks.whoOf(c.session), WHY);
    expect(out).toMatchObject({ looked: 0, compared: 0, suggestions: [] });
    expect(out.text).toStartWith("I can't say how your posts are doing yet");
  }, 60_000);

  test("asked in chat: answered without a plan or a model call, and the follow ups are stored with the answer", async () => {
    const c = await creator();
    for (const v of [100, 200, 300, 1000]) await published(c, 10, v);
    diag.forgetDiagnoses();
    const plans = planner.calls;
    const r = await engine.sendMessage(c.session, null, { text: "Why aren't my videos performing well?", clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
    expect(planner.calls).toBe(plans);
    expect(r.reply?.text).toContain("### Observed findings");
    expect(r.reply?.data?.suggestions?.map((s) => s.label)).toContain("Show my 3 weakest videos");
    const stored = await db.agentMessage.findUniqueOrThrow({ where: { id: r.reply!.id } });
    expect(readMessageData(stored.data)?.suggestions?.[0]?.label).toBe("Show my 3 weakest videos");
  }, 60_000);
});
