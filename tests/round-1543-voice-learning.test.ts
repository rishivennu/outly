/**
 * R1543-R1549 (12-21): Outlly learns how each creator writes. Their voice in numbers and the captions closest to the
 * post (R1543), the habits their edits show (R1544), why they turned captions down (R1545), what worked on their own
 * posts (R1548), and their brand kit and per-platform voice (R1549), all composed into one note for the writer.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as realCache from "next/cache";
import { closestSamples, platformNote, profileNote, profileOf, bodyOf } from "@/lib/ai/voice-profile-core";
import { HALF_LIFE_DAYS, editRatio, editTraits, launchKind, learn, parseLearned, type CaptionSignalIn } from "@/lib/ai/learn-core";
import { brandNote, composeVoice, perfNote } from "@/lib/ai/voice-note-core";
import { addPlatformSamples, parseVoice, PLATFORM_SAMPLES } from "@/lib/ai/voice-core";
import { REDO_IDS, REDO_REASONS, isRedoReason, redoPrompt } from "@/lib/ai/redo-core";
import { avoidFrom } from "@/lib/ai/cliche-core";

mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-21T10:00:00Z");

const lower = ["morning chai then straight to the edit desk", "three things i learned editing reels this month", "my desk setup after a year of editing"];
const food = ["Nani's chai rule: it rises three times.\nWhat's yours?", "Ginger first, cardamom second, milk last.\nTry it?"];

describe("R1543 the voice in numbers", () => {
  test("one caption is not a voice; two are", () => {
    expect(profileOf(["just one caption here"])).toBeNull();
    const p = profileOf(lower)!;
    expect(p.n).toBe(3);
    expect(p.lowercase).toBe(1);
    expect(p.emojiShare).toBe(0);
    expect(profileNote(p)).toContain("All lowercase");
    expect(profileNote(p)).toContain("No emoji.");
  });

  test("questions, openers and Hinglish are noticed", () => {
    const q = profileOf(food)!;
    expect(q.question).toBe(1);
    expect(profileNote(q)).toContain("end on a question");
    const h = profileOf(["Yaar kya scene hai aaj, bas chai aur edit", "Bhai sach mein, kuch nahi badla toh kya", "Accha suno, aaj ka reel thoda alag hai"])!;
    expect(h.hinglish).toBe(true);
    expect(profileNote(h)).toContain("Hinglish");
  });

  test("hashtag lines are not part of the voice", () => {
    expect(bodyOf("Chai at six.\nHashtags: #chai #morning")).toBe("Chai at six.");
    expect(bodyOf("Chai at six. #chai #morning")).toBe("Chai at six.");
  });

  test("the captions shown are the ones closest to this post, newest first on a tie", () => {
    const samples = ["deadlift form check today", "chai recipe from my nani", "gym leg day again", "editing desk tour", "ginger chai on a rainy day"];
    expect(closestSamples(samples, "my chai recipe with ginger", 2)).toEqual(["chai recipe from my nani", "ginger chai on a rainy day"]);
    expect(closestSamples(samples, null, 2)).toEqual(samples.slice(0, 2));
    expect(closestSamples(samples.slice(0, 2), "chai", 4)).toEqual(samples.slice(0, 2));
  });

  test("R1549 a platform is described only where it differs from the voice overall", () => {
    const all = profileOf(lower)!;
    const linkedin = profileOf([
      "Three lessons from a year of editing reels for small brands.\n\nFirst, the hook is the whole video. Second, captions carry the story when the sound is off. Third, consistency beats polish every single week.",
      "What I tell every new editor on my team.\n\nCut the first two seconds. Put the payoff on screen early. Write the caption last, once you know what the video says. It is slower, and it works.",
    ]);
    expect(platformNote("LinkedIn", linkedin, all)).toContain("On LinkedIn");
    expect(platformNote("Instagram", profileOf(lower), all)).toBe("");
    expect(platformNote("X", null, all)).toBe("");
  });
});

describe("R1544 learning from edits", () => {
  test("edit ratio and what a launch says", () => {
    expect(editRatio("one two three", "one two three")).toBe(0);
    expect(editRatio("one two three four", "one two three five")).toBe(0.25);
    expect(editRatio("", "")).toBe(0);
    expect(launchKind("Nani's chai rule: it rises three times.", "Nani's chai rule: it rises three times.")).toBe("published");
    expect(launchKind("Nani's chai rule: it rises three times.", "Nani's chai rule: it rises three times!! Try it.")).toBe("edited");
    expect(launchKind("Nani's chai rule: it rises three times.", "Completely different words about my gym today")).toBe("replaced");
  });

  test("the traits of one edit", () => {
    const t = editTraits("Ready to elevate your chai? ☕ Save this for later!\n#chai #tea", "nani's chai rises three times");
    expect(t.droppedEmoji).toBe(true);
    expect(t.droppedTags).toBe(true);
    expect(t.lowercased).toBe(true);
    expect(t.removed).toContain("save this");
  });

  const edit = (ai: string, fin: string, daysAgo = 1): CaptionSignalIn => ({ kind: "edited", aiText: ai, finalText: fin, reason: null, at: NOW - daysAgo * DAY });

  test("a habit seen again and again becomes a rule; once is not a habit", () => {
    const ai = "Here is a long caption about my chai morning with ginger and cardamom ✨ Save this for later, friends!";
    const fin = "chai morning with ginger";
    expect(learn([edit(ai, fin)], NOW).rules).toEqual([]);
    const l = learn([edit(ai, fin), edit(ai.replace("chai", "tea"), "tea morning"), edit(ai.replace("chai", "coffee"), "coffee morning")], NOW);
    expect(l.rules).toEqual(expect.arrayContaining([expect.stringContaining("shorter"), expect.stringContaining("emoji out"), expect.stringContaining("lowercase")]));
    expect(l.avoid.some((p) => p.includes("save this for later"))).toBe(true);
    expect(l.from).toBe(3);
  });

  test("old habits fade: signals from months ago count for less than one fresh one", () => {
    const ai = "A long caption about chai and ginger with plenty of words in it ✨";
    const old = [edit(ai, "chai", HALF_LIFE_DAYS * 4), edit(ai, "chai", HALF_LIFE_DAYS * 4), edit(ai, "chai", HALF_LIFE_DAYS * 4)];
    expect(learn(old, NOW).rules).toEqual([]);
  });

  test("R1545 why they turned captions down becomes a rule when it repeats", () => {
    const redo = (reason: string): CaptionSignalIn => ({ kind: "regenerated", aiText: "x", finalText: null, reason, at: NOW - DAY });
    expect(learn([redo("long")], NOW).rules).toEqual([]);
    expect(learn([redo("long"), redo("long")], NOW).rules.join(" ")).toContain("too long");
    expect(learn([redo("nonsense"), redo("nonsense")], NOW).rules).toEqual([]);
  });

  test("what is saved is read back safely", () => {
    expect(parseLearned(JSON.stringify({ rules: ["a", 3, ""], avoid: ["b"], from: 2.7 }))).toEqual({ rules: ["a"], avoid: ["b"], from: 2 });
    expect(parseLearned("{broken")).toEqual({ rules: [], avoid: [], from: 0 });
    expect(parseLearned(null)).toEqual({ rules: [], avoid: [], from: 0 });
  });
});

describe("R1545 redo reasons", () => {
  test("five reasons, each with a rule, and the prompt carries the turned-down caption", () => {
    expect(REDO_IDS).toEqual(["generic", "wrong", "long", "salesy", "tone"]);
    expect(REDO_REASONS.every((r) => r.label && r.rule)).toBe(true);
    expect(isRedoReason("long")).toBe(true);
    expect(isRedoReason("nope")).toBe(false);
    const p = redoPrompt({ previous: 'Too """long""" caption', reason: "long" });
    expect(p).toContain("turned this caption down");
    expect(p).toContain("half as much");
    expect(p).not.toContain('"""long"""');
    expect(redoPrompt({ previous: "  " })).toBe("");
    expect(redoPrompt({ previous: "x" })).toContain("They want a different one.");
  });

  test("the composer asks what should change, and the route takes the reason", () => {
    const composer = src("components/create/StoryComposer.tsx");
    expect(composer).toContain("What should change?");
    expect(composer).toContain("aria-expanded");
    expect(src("app/api/ai/video-caption/route.ts")).toContain("REDO_IDS");
  });
});

describe("R1548 + R1549 brand kit, results and the note", () => {
  test("only copy lifts from a personal profile are used", () => {
    const lifts = [
      { trait: "hasQuestion", label: "a question", metric: "engagementRate", liftPct: 34.4 },
      { trait: "coverFace", label: "a face on the cover", metric: "views", liftPct: 80 },
      { trait: "manyTags", label: "many hashtags", metric: "views", liftPct: -20 },
    ];
    expect(perfNote(lifts, "baseline")).toBe("");
    const n = perfNote(lifts, "personal");
    expect(n).toContain("a question got 34% more engagement");
    expect(n).toContain("many hashtags got 20% fewer views");
    expect(n).not.toContain("cover");
  });

  test("the brand kit in one line", () => {
    expect(brandNote(null)).toBe("");
    const b = brandNote({ name: "Chai Club", tone: "warm, funny", audience: "students", pillars: ["chai", "study"] });
    expect(b).toContain("Brand: Chai Club.");
    expect(b).toContain("Brand tone: warm, funny.");
    expect(b).toContain("What they post about: chai, study.");
  });

  test("the note: samples, numbers, platform, learned rules, brand, results and never-say, in one", () => {
    const note = composeVoice({
      style: true,
      samples: [...lower, ...food],
      byPlatform: { linkedin: ["A long and careful post about editing for brands, with lessons in it, written in full sentences for other professionals who edit.", "Another long post about what I tell new editors: cut early, put the payoff on screen and write the caption last, once the video is clear."] },
      learned: { rules: ["They cut Outlly's captions shorter: write about two thirds of what you would."], avoid: ["save this for later"], from: 4 },
      brand: { name: "Chai Club", avoid: ["hustle"] },
      lifts: [{ trait: "hasQuestion", label: "a question", metric: "views", liftPct: 25 }],
      level: "blended",
      about: "nani chai recipe",
      platforms: [{ id: "linkedin", name: "LinkedIn" }],
    });
    expect(note).toContain("Nani's chai rule");
    expect(note).toContain("Their voice in numbers");
    expect(note).toContain("On LinkedIn");
    expect(note).toContain("two thirds");
    expect(note).toContain("Brand: Chai Club.");
    expect(note).toContain("a question got 25% more views");
    expect(avoidFrom(note)).toEqual(["save this for later", "hustle"]);
  });

  test("without voice memory only the brand kit, results and never-say count; with nothing it is empty", () => {
    const note = composeVoice({ style: false, samples: lower, learned: { rules: ["secret rule"], avoid: ["x phrase"], from: 1 }, brand: { tone: "calm" } });
    expect(note).toContain("Brand tone: calm.");
    expect(note).not.toContain("secret rule");
    expect(note).not.toContain("morning chai");
    expect(composeVoice({ style: false, samples: lower })).toBe("");
    expect(composeVoice({ style: true, samples: [] })).toBe("");
  });

  test("per-platform samples are kept, newest first, a few each, and survive a round trip", () => {
    const by = addPlatformSamples(undefined, [
      { platform: "linkedin", text: "first linkedin post that is long enough" },
      { platform: "instagram", text: "an instagram caption long enough" },
    ]);
    expect(Object.keys(by).sort()).toEqual(["instagram", "linkedin"]);
    let many = by;
    for (let i = 0; i < 8; i++) many = addPlatformSamples(many, [{ platform: "linkedin", text: `linkedin post number ${i} that is long enough` }]);
    expect(many.linkedin.length).toBe(PLATFORM_SAMPLES);
    expect(many.linkedin[0]).toContain("number 7");
    const back = parseVoice(JSON.stringify({ on: true, samples: ["a caption long enough"], byPlatform: { ...many, junk: "nope" } }));
    expect(back.byPlatform?.linkedin).toEqual(many.linkedin);
    expect(parseVoice(JSON.stringify({ on: true, samples: [] })).byPlatform).toBeUndefined();
  });
});

// ------------------------------------------------------------------ database

let db: typeof import("../lib/db").db;
let voice: typeof import("../lib/ai/voice");
let signals: typeof import("../lib/ai/signals");
let perkPlan: { id: string };
let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;

async function creator(withPerk = true) {
  const u = await db.user.create({ data: { name: `L ${tag()}`, email: `l1543-${tag()}@test.dev`, passwordHash: "x" } });
  if (withPerk) await db.subscription.create({ data: { userId: u.id, planId: perkPlan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 20 * DAY), autoRenew: false } });
  return u;
}
async function post(userId: string, story: string, original: string, mode = "generate") {
  return db.post.create({ data: { userId, status: "draft", format: "video", story, storyMeta: JSON.stringify({ mode, original }) } });
}

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  voice = await import("../lib/ai/voice");
  signals = await import("../lib/ai/signals");
  await (await import("../lib/billing/plans")).ensurePlans();
  perkPlan = await db.plan.create({ data: { slug: `t1543-open-${tag()}`, name: "Test Open", priceMinor: 100, state: "hidden" } });
});

describe("R1544 signals in the database", () => {
  test("a redo with a reason writes both rows; two redos for being too long teach a rule", async () => {
    const u = await creator();
    await voice.pasteVoice(u.id, ["Morning chai, then straight to the edit desk.", "Three things I learned editing reels this month."]);
    await signals.recordGenerated(u.id, { surface: "video", model: "gm-a", text: "Second caption", redo: { previous: "A very long first caption", reason: "long" } });
    const rows = await db.captionSignal.findMany({ where: { userId: u.id }, orderBy: { kind: "asc" } });
    expect(rows.map((r) => r.kind).sort()).toEqual(["generated", "regenerated"]);
    expect(rows.find((r) => r.kind === "regenerated")?.reason).toBe("long");
    expect(rows.find((r) => r.kind === "generated")?.model).toBe("gm-a");
    await signals.recordGenerated(u.id, { surface: "video", text: "Third caption", redo: { previous: "Another long one", reason: "long" } });
    expect((await voice.getLearned(u.id)).rules.join(" ")).toContain("too long");
    expect(await voice.voiceFor(u.id, { about: "chai" })).toContain("too long");
  });

  test("a launch is compared with Outlly's caption, once per post, and the model is carried over", async () => {
    const u = await creator();
    const ai = "Nani's chai rule: it rises three times before you pour.";
    await signals.recordGenerated(u.id, { surface: "video", model: "gm-b", text: ai });
    const p = await post(u.id, "Nani's chai rule: it rises three times before you pour. Try it!", ai);
    await signals.recordLaunch(u.id, p);
    await signals.recordLaunch(u.id, p);
    const launches = await db.captionSignal.findMany({ where: { userId: u.id, kind: { in: ["published", "edited", "replaced"] } } });
    expect(launches).toHaveLength(1);
    expect(launches[0].kind).toBe("edited");
    expect(launches[0].model).toBe("gm-b");
    expect(launches[0].editRatio).toBeGreaterThan(0);
    // Edited again and relaunched: one more; then back to words that already went out: a resend, nothing new.
    const again = { ...p, story: "Nani's chai rule: three rises, then pour." };
    await signals.recordLaunch(u.id, again);
    await signals.recordLaunch(u.id, p);
    await signals.recordLaunch(u.id, again);
    expect(await db.captionSignal.count({ where: { postId: p.id, kind: { in: ["published", "edited", "replaced"] } } })).toBe(2);
    const own = await post(u.id, "My own words entirely", ai, "own");
    await signals.recordLaunch(u.id, own);
    expect((await db.captionSignal.findFirstOrThrow({ where: { postId: own.id } })).kind).toBe("replaced");
    const none = await post(u.id, "Words", "");
    await signals.recordLaunch(u.id, none);
    expect(await db.captionSignal.count({ where: { postId: none.id } })).toBe(0);
  });

  test("voice memory switched off: nothing is learned, and what was learned is forgotten", async () => {
    const u = await creator();
    await voice.pasteVoice(u.id, ["Morning chai, then straight to the edit desk.", "Three things I learned editing reels this month."]);
    await signals.recordGenerated(u.id, { surface: "video", text: "b", redo: { previous: "a", reason: "salesy" } });
    await signals.recordGenerated(u.id, { surface: "video", text: "c", redo: { previous: "b", reason: "salesy" } });
    expect((await voice.getLearned(u.id)).rules.length).toBeGreaterThan(0);
    await voice.setVoiceOn(u.id, false);
    expect((await voice.getLearned(u.id)).rules).toEqual([]);
    await signals.relearn(u.id);
    expect(await db.setting.count({ where: { key: voice.learnedKey(u.id) } })).toBe(0);
    expect((await voice.voiceStatus(u.id)).learned.rules).toEqual([]);
  });

  test("the brand kit reaches the writer on every plan; a reply gets samples only", async () => {
    const u = await creator(false);
    expect(await voice.voiceFor(u.id)).toBe("");
    await db.brandProfile.create({ data: { ownerId: u.id, scopeKey: "", objective: "engagement", name: "Chai Club", tone: "warm", avoid: JSON.stringify(["hustle"]) } });
    const note = await voice.voiceFor(u.id, { about: "chai" });
    expect(note).toContain("Brand: Chai Club.");
    expect(avoidFrom(note)).toEqual(["hustle"]);
    expect(await voice.voiceFor(u.id, { kind: "reply" })).toBe("");
  });

  test("launches keep each platform's words for its own voice", async () => {
    const u = await creator();
    await voice.pasteVoice(u.id, ["Morning chai, then straight to the edit desk.", "Three things I learned editing reels this month."]);
    await voice.recordVoice(u.id, [{ platform: "linkedin", caption: "A careful LinkedIn post about editing for brands." }, { platform: "youtube", caption: "", description: "The YouTube description of the edit." }]);
    const v = await voice.getVoice(u.id);
    expect(v.byPlatform?.linkedin?.[0]).toContain("LinkedIn post");
    expect(v.byPlatform?.youtube?.[0]).toContain("YouTube description");
    expect(src("lib/services.ts")).toContain("recordLaunch(userId, post)");
  });
});
