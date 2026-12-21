/**
 * R1541 + R1542 (12-21): captions came back "generic" even when the models answered. Two checks now sit inside the
 * model race for every caption writer: a cliche guard (the AI phrases nobody types, plus the ones this creator
 * turned down) and a grounding check (no invented numbers, and something from this post in it). Both are soft: the
 * next model is asked, and when every model misses the first answer is still used, never cached.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { env } from "@/lib/env";
import { AVOID_PREFIX, CLICHES, CLICHE_RULE, avoidFrom, avoidLine, clicheHits } from "@/lib/ai/cliche-core";
import { contentWords, factsBlock, factsOf, groundingProblem, numbersOf, stem } from "@/lib/ai/grounding-core";
import { copyProblem, guardVerdict } from "@/lib/ai/caption-guard-core";
import { verdictOf } from "@/lib/ai/llm-core";
import { llmText, resetModelStats } from "@/lib/ai/llm";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("R1541 cliche guard", () => {
  test("the phrases every model reaches for are caught, each once, by label", () => {
    expect(clicheHits("Ready to level up your content game? This is a total game-changer!")).toEqual(expect.arrayContaining(["Ready to ...?", "level up", "game-changer"]));
    expect(clicheHits("Unlock your potential. Unlock it again.").filter((h) => h === "unlock")).toHaveLength(1);
    expect(clicheHits("In today's fast-paced world, let's dive in.")).toEqual(expect.arrayContaining(["in today's fast-paced world", "let's dive in"]));
  });

  test("plain, specific copy is left alone", () => {
    expect(clicheHits("Nani's rule: the chai has to rise three times.\nGinger crushed, cardamom first, milk last.")).toEqual([]);
    expect(clicheHits("I post at 7pm on Sundays. Here is the app I use.")).toEqual([]);
  });

  test("a phrase in the creator's own words for this post is theirs, never a cliche", () => {
    const own = ["This one tool was a game changer for my Sunday nights"];
    expect(clicheHits("A game changer for Sunday nights.", [], own)).toEqual([]);
    expect(clicheHits("A game changer for Sunday nights.")).toContain("game-changer");
  });

  test("the creator's never-say phrases are caught too, as whole words only", () => {
    expect(clicheHits("Save this for later, friends", ["save this for later"])).toContain("save this for later");
    expect(clicheHits("I love my vibe", ["vibe"])).toContain("vibe");
    expect(clicheHits("Vibes only", ["vibe"])).toEqual([]);
  });

  test("the never-say line round-trips through the voice note, commas and quotes intact", () => {
    const line = avoidLine(["save this for later", 'say "hi"', "one, two", "x", "save this for later"]);
    expect(line.startsWith(AVOID_PREFIX)).toBe(true);
    expect(avoidFrom(`Some voice.\n\n${line}\n\nMore.`)).toEqual(["save this for later", "say 'hi'", "one, two"]);
    expect(avoidLine([])).toBe("");
    expect(avoidFrom("no such line here")).toEqual([]);
  });

  test("every writer's system prompt carries the rule", () => {
    expect(CLICHE_RULE).toContain("Never write generic AI copy");
    expect(CLICHES.length).toBeGreaterThanOrEqual(24);
    for (const f of ["lib/ai/creative.ts", "lib/ai/video-caption.ts", "lib/ai/photo-caption.ts", "lib/ai/adapt.ts"]) expect(src(f)).toContain("CLICHE_RULE");
  });
});

describe("R1542 grounding", () => {
  test("words and numbers are read the way a person would", () => {
    expect(stem("posting")).toBe(stem("posts"));
    expect(contentWords("The and of hai nahi chai cardamom")).toEqual(expect.arrayContaining(["chai", "cardamom"]));
    expect(contentWords("the and of hai nahi")).toEqual([]);
    expect(numbersOf("Start at 5:15, out by 7pm, 73% less")).toEqual(expect.arrayContaining(["73"]));
    expect(numbersOf("three times", true)).toContain("3");
  });

  test("a number the post never said is invented", () => {
    const source = "I switched my phone to grayscale for a week and finished the book I had been stuck on.";
    expect(groundingProblem(["I cut my screen time by 73% in 7 days."], [source])).toBe("invented number 73");
    expect(groundingProblem(["A week of grayscale and I finished the book."], [source])).toBeNull();
  });

  test("a number the post said, in words or digits, is fine", () => {
    expect(groundingProblem(["It has to rise 3 times."], ["Let the chai rise three times before you pour it into the cups."])).toBeNull();
    // Spoken amounts and short forms are the same number: two thousand is ₹2,000, 2000 is 2k, 1.5k is 1500.
    expect(groundingProblem(["Three days in Hampi on a ₹2,000 budget."], ["Three days in Hampi, two thousand rupees."])).toBeNull();
    expect(groundingProblem(["2k views on day one in Hampi"], ["My Hampi reel got 2000 views on the first day."])).toBeNull();
    expect(groundingProblem(["1,500 likes from Hampi"], ["The Hampi reel crossed 1.5k likes."])).toBeNull();
    expect(groundingProblem(["₹2,500 on food in Hampi"], ["two thousand five hundred rupees on food in Hampi"])).toBeNull();
    expect(groundingProblem(["5000 views on day one in Hampi"], ["My Hampi reel got 2000 views on the first day."])).toBe("invented number 5000");
    expect(numbersOf("twenty five reels", true)).toContain("25");
    // Hindi amounts count when an amount follows them; the same words in English are words.
    expect(groundingProblem(["\u20b92,000 ki thali"], ["do hazaar rupaye ki thali, Hampi mein"])).toBeNull();
    const english = "So what do you do when your teen cousin visits? Pasta night with char-grilled veggies and garlic bread.";
    expect(factsOf([english]).numbers).toEqual([]);
    expect(groundingProblem(["2 easy pasta tricks for your cousin"], [english])).toBe("invented number 2");
    // A short form is its full value: 10k is not the post's 10 plates.
    expect(groundingProblem(["10k people loved this pasta"], ["10 plates of pasta for the family dinner tonight"])).toBe("invented number 10000");
    expect(groundingProblem(["10 plates of pasta, gone"], ["The 10k pasta reel: 10 plates for the family dinner tonight"])).toBeNull();
    // The prompt lists them the way the post said them, spoken amounts included, never a lone one.
    expect(factsOf(["One trip: three days in Hampi, two thousand rupees, 10k steps a day."]).numbers).toEqual(["10k", "3", "2000"]);
  });

  test("copy with nothing from a post that says enough is off topic; a post that says little is not judged", () => {
    const source = "Masala chai the way my nani makes it: crush the ginger, boil cardamom first, then tea leaves, then milk.";
    expect(groundingProblem(["Mornings are better with the right mindset."], [source])).toBe("nothing from this post in it");
    expect(groundingProblem(["Mornings are better with the right mindset."], ["new reel"])).toBeNull();
    expect(groundingProblem(["anything"], [])).toBeNull();
  });

  test("the facts block names the post's own specifics for the prompt", () => {
    const f = factsOf(["Hampi at sunrise from Matanga Hill. Start the climb at 5:15 and carry a torch."]);
    expect(f.terms.length).toBeGreaterThan(3);
    const block = factsBlock(f);
    expect(block).toContain("Matanga");
    expect(factsBlock(factsOf([]))).toBe("");
  });
});

describe("R1541 the guard as a race verdict", () => {
  test("generic or off-topic copy is turned down softly and kept as the last resort", () => {
    const ctx = { sources: ["Masala chai the way my nani makes it: crush the ginger, boil cardamom first."] };
    expect(copyProblem(["Elevate your mornings with this effortless chai!"], ctx)).toStartWith("cliche:");
    expect(guardVerdict(["Elevate your mornings with this effortless chai!"], ctx)).toMatchObject({ soft: true, keep: true });
    expect(guardVerdict(["Nani crushes the ginger first, then the cardamom."], ctx)).toBeNull();
    expect(verdictOf({ why: "x", soft: true, keep: true })).toEqual({ why: "x", soft: true, keep: true });
  });

  test("photos are judged on cliches only, and the voice note's never-say list is read back", () => {
    expect(copyProblem(["Sunset over the lake."], { sources: ["kitchen counter recipe card notes"], ground: false })).toBeNull();
    expect(copyProblem(["Sunset vibe over the lake."], { voice: avoidLine(["vibe"]) })).toBe("cliche: vibe");
    expect(copyProblem([null, "", undefined])).toBeNull();
  });

  test("a video is grounded in what the creator said, never in the model's own notes", async () => {
    const { videoVerdict } = await import("@/lib/ai/video-caption");
    const said = "Three days in Hampi with two thousand rupees, sleeping in a guest house near the river.";
    const caption = "Three days in Hampi on 5000 rupees, and the guest house by the river was the best part.";
    // The model wrote 5000 into its own seen and point too: that is not the creator saying it.
    const v = videoVerdict(said)({ caption, seen: "A man counting 5000 rupees.", point: "Hampi on 5000" });
    expect(v).toEqual({ why: "invented number 5000", soft: true, keep: true });
    expect(videoVerdict(said)({ caption: "Three days in Hampi on ₹2,000, and the guest house by the river was the best part." })).toBeNull();
    expect(src("lib/ai/photo-caption.ts")).not.toContain("sources: Array.isArray(a.alts)");
  });

  test("every writer runs it: hooks, platform copy, the video and photo captions, adapt and rewrite", () => {
    expect(src("lib/ai/creative.ts")).toContain("guardedCopy");
    expect(src("lib/ai/video-caption.ts")).toContain("videoVerdict");
    expect(src("lib/ai/photo-caption.ts")).toContain("ground: false");
    const adapt = src("lib/ai/adapt.ts");
    expect(adapt.match(/(guardedCopy|guardVerdict)\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });
});

type Env = { GEMINI_API_KEY: string; KIMI_API_KEY: string; NVIDIA_API_KEY: string; GROQ_API_KEY: string };
const e = env as unknown as Env;
const saved = { ...e };
const realFetch = globalThis.fetch;
const realWarn = console.warn;
let asked: string[] = [];
let warned: string[] = [];

function fake(text: (model: string) => string) {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage")) return realFetch(url, init);
    const model = decodeURIComponent(u.split("/models/")[1].split(":")[0]);
    asked.push(model);
    const ev = { candidates: [{ content: { parts: [{ text: text(model) }] } }] };
    return new Response(`data: ${JSON.stringify(ev)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

describe("R1541 the last resort in the race", () => {
  beforeEach(() => {
    asked = [];
    warned = [];
    resetModelStats();
    Object.assign(e, { GEMINI_API_KEY: "g-test", KIMI_API_KEY: "", NVIDIA_API_KEY: "", GROQ_API_KEY: "" });
    console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(" "));
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    console.warn = realWarn;
    Object.assign(e, saved);
    resetModelStats();
  });

  test("every model writes generic copy: the first one is still used, and it is never cached", async () => {
    fake((m) => `{"caption":"Level up with ${m}"}`);
    const check = (t: string) => guardVerdict([JSON.parse(t).caption]);
    const opts = { models: ["gm-k1", "gm-k2"], timeoutMs: 5_000, check };
    const r = await llmText("s", "p-1541-keep", opts);
    expect(r).toEqual({ text: '{"caption":"Level up with gm-k1"}', model: "gm-k1" });
    expect(warned.some((w) => w.includes("[llm] gm-k1 used after all") || (w.includes("used after all") && w.includes("gm-k1")))).toBe(true);
    const before = asked.length;
    await llmText("s", "p-1541-keep", opts);
    expect(asked.length).toBeGreaterThan(before);
  }, 15_000);

  test("a later model that writes it well wins over the kept answer", async () => {
    fake((m) => (m === "gm-g1" ? '{"caption":"Unlock your potential"}' : '{"caption":"Nani crushes the ginger first"}'));
    const check = (t: string) => guardVerdict([JSON.parse(t).caption]);
    const r = await llmText("s", "p-1541-better", { models: ["gm-g1", "gm-g2"], timeoutMs: 5_000, check });
    expect(r?.model).toBe("gm-g2");
  }, 15_000);
});
