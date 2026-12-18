/**
 * R1510: the caption writer on Create works on the creator's own words. A rewrite of a caption they wrote or changed
 * rephrases those words (never the video's caption or the message in one line), and captions come with hashtags:
 * the video's caption, a rephrase on Your caption, a platform's "Rewrite this one" and every platform that allows them.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { env } from "../lib/env";
import { hasHashtags, splitStory } from "../lib/ai/adapt-core";
import { ASK_KEYS, CAPTION_ASK_RULE, PIP_ASK_RULE } from "../lib/ai/pip-asks";
import { videoPrompt } from "../lib/ai/video-caption";
import { DEFAULT_RULES } from "../lib/ai/caption-engine";
import type { PlatformCopy } from "../lib/ai/creative";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("R1510 pure", () => {
  test("hasHashtags sees a labelled line or a #tag, nothing else", () => {
    expect(hasHashtags("My morning, fixed.\nHashtags: #morning #routine")).toBe(true);
    expect(hasHashtags("My morning, fixed.\nKeywords: morning, routine")).toBe(true);
    expect(hasHashtags("Five a.m. club #morning")).toBe(true);
    expect(hasHashtags("My morning, fixed.\nCTA: follow for more")).toBe(false);
    expect(hasHashtags("Plain words only")).toBe(false);
  });
  test("a rephrase may change the hashtags, and is told to suggest them", () => {
    expect(ASK_KEYS.rephrase).toContain("hashtags");
    expect(PIP_ASK_RULE.rephrase).toMatch(/hashtags/i);
    expect(CAPTION_ASK_RULE.rephrase).toBe(PIP_ASK_RULE.rephrase);
  });
  test("the video caption writer asks for hashtags in their own field", () => {
    const p = videoPrompt(3, "We sold out by noon.", 20);
    expect(p).toContain('"hashtags": string');
    expect(p).toMatch(/hashtags: 3 to 6 hashtags/);
  });
  test("a Hashtags line is read as keywords for every platform", () => {
    expect(splitStory("Sold out by noon.\nHashtags: #bakery #smallbusiness").keywords).toEqual(["bakery", "smallbusiness"]);
  });
  test("fillTags: a place that allows hashtags and got none takes the others'; a no-hashtag place stays empty", async () => {
    const { fillTags } = await import("../lib/ai/adapt");
    const rules = DEFAULT_RULES;
    const items: PlatformCopy[] = [
      { platform: "instagram", caption: "a", hashtags: "#bakery #bread", note: "" },
      { platform: "linkedin", caption: "b", hashtags: "", note: "" },
      { platform: "x", caption: "c", hashtags: "", note: "" },
    ];
    const out = fillTags(items, rules);
    expect(out[0].hashtags).toBe("#bakery #bread");
    expect(out[1].hashtags).toBe("#bakery #bread");
    expect(out[2].hashtags).toBe("");
    const yt: PlatformCopy[] = [
      { platform: "youtube", caption: "", title: "t", description: "d", hashtags: "#bakery #Shorts", note: "" },
      { platform: "tiktok", caption: "a", hashtags: "", note: "" },
    ];
    expect(fillTags(yt, rules)[1].hashtags).toBe("#bakery");
    const none = items.map((c) => ({ ...c, hashtags: "" }));
    expect(fillTags(none, rules)).toEqual(none);
  });
});

describe("R1510 wiring", () => {
  const w = src("components/create/CreateWorkspace.tsx");
  const c = src("components/create/StoryComposer.tsx");
  test('"Rewrite this one" rephrases the place\'s own words; it no longer builds on the one-line message', () => {
    const body = w.slice(w.indexOf("const rewrite = async (p: Platform) => {"), w.indexOf("const askPip = async"));
    expect(body).toContain('await askPip(p, "rephrase");');
    expect(body).toContain("await adapt([p], { fresh: true, direct: true");
    expect(body).not.toContain("hook");
    expect(w).not.toContain("const fetchCopy");
  });
  test("a rephrase or a refine of words the creator changed is not steered by what the video showed", () => {
    expect(w).toContain('const seenNow = m0.mode === "generate" && ask !== "rephrase" && (text === m0.original.trim() || text === m0.accepted.trim()) ? m0.seen : "";');
  });
  test("a place that streamed in without hashtags takes the filled ones while it is still Pip's", () => {
    expect(w).toContain("R1510: a place that streamed in without hashtags");
    expect(w).toContain("if (keep && !draftsRef.current[c.platform].hashtags.trim())");
  });
  test("a platform rephrase keeps tags the place already has", () => {
    expect(src("lib/ai/creative.ts")).toContain('!(ask === "rephrase" && current.hashtags.trim())');
  });
  test("Generate mode: once the creator changed the words, the rewrite button rephrases them instead of watching the video again", () => {
    expect(c).toContain('const mine = gen && has && !!p.original.trim() && p.story.trim() !== p.original.trim() && p.story.trim() !== (p.accepted ?? "").trim();');
    expect(w).toContain("accepted={storyMeta.accepted}");
    expect(c).toContain('onClick={() => p.onAsk("rephrase")} data-testid="rewrite-mine"');
    expect(c).toContain('"Rewrite my caption"');
    expect(c).toContain('"Regenerate caption"');
  });
  test("adapt asks for hashtags wherever the rules allow them, and fills a place that got none", () => {
    const a = src("lib/ai/adapt.ts");
    expect(a).toContain('Give every platform whose rules allow hashtags its own "hashtags"');
    expect(a).toContain('return { core, items: fillTags(items, rules, tidy), source: "ai" };');
  });
});

/* ---------------- The model's answer ---------------- */
const realFetch = globalThis.fetch;
const saved = { g: env.GEMINI_API_KEY, k: env.KIMI_API_KEY };
let sent: string[] = [];
function gem(text: string) {
  const data = { candidates: [{ content: { parts: [{ text }] } }] };
  return new Response(`data: ${JSON.stringify(data)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}
function stub(answer: string) {
  sent = [];
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = "";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage") && !u.includes("moonshot") && !u.includes("openrouter") && !u.includes("nvidia")) return realFetch(url, init);
    sent.push(String(init?.body ?? ""));
    if (!u.includes("generativelanguage")) return new Response("nope", { status: 500 });
    return gem(answer);
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.g;
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = saved.k;
});

describe("R1510 answers", () => {
  test("a rephrase of the creator's own words comes back with a Hashtags line from those words", async () => {
    const { askSourceCaption } = await import("../lib/ai/adapt");
    stub(JSON.stringify({ caption: "Three weeks in, my 5 AM alarm finally stopped hurting.\nHere is what changed.", hashtags: "#morningroutine #5amclub", why: "Sharper hook." }));
    const out = await askSourceCaption("I wake at 5 AM now and it stopped hurting after three weeks.", "rephrase", { timeoutMs: 5000 });
    expect(out?.text).toBe("Three weeks in, my 5 AM alarm finally stopped hurting.\nHere is what changed.\nHashtags: #morningroutine #5amclub");
    expect(sent.join("\n")).toContain("I wake at 5 AM now and it stopped hurting after three weeks.");
  });
  test("the creator's own Hashtags line is kept, never replaced", async () => {
    const { askSourceCaption } = await import("../lib/ai/adapt");
    stub(JSON.stringify({ caption: "Three weeks in, 5 AM stopped hurting.\nHashtags: #mine", hashtags: "#other", why: "Sharper hook." }));
    const out = await askSourceCaption("I wake at 5 AM now.\nHashtags: #mine", "rephrase", { timeoutMs: 5000 });
    expect(out?.text).toBe("Three weeks in, 5 AM stopped hurting.\nHashtags: #mine");
  });
  test("when the model drops the creator's own Keywords line, it is put back instead of Pip's tags", async () => {
    const { askSourceCaption } = await import("../lib/ai/adapt");
    stub(JSON.stringify({ caption: "Three weeks in, 5 AM stopped hurting.", hashtags: "#other", why: "Sharper hook." }));
    const out = await askSourceCaption("I wake at 5 AM now.\nKeywords: morning, routine", "rephrase", { timeoutMs: 5000 });
    expect(out?.text).toBe("Three weeks in, 5 AM stopped hurting.\nKeywords: morning, routine");
  });
  test("other asks still leave the hashtags alone", async () => {
    const { askSourceCaption } = await import("../lib/ai/adapt");
    stub(JSON.stringify({ caption: "Shorter words.", hashtags: "#x", why: "Shorter." }));
    const out = await askSourceCaption("Longer words about my morning.", "shorter", { timeoutMs: 5000 });
    expect(out?.text).toBe("Shorter words.");
  });
  test("the video's caption comes with its hashtags on their own line", async () => {
    const { generateVideoStory } = await import("../lib/ai/video-caption");
    stub(JSON.stringify({ seen: "A bakery counter at dawn.", point: "The first hour is the hardest.", caption: "I open the shop at 5 AM. This is the first hour.", hashtags: ["#bakery", "smallbusiness", "#5am"] }));
    const out = await generateVideoStory([{ mime: "image/jpeg", data: "QQ==" }], null, { timeoutMs: 5000 });
    expect(out?.story).toBe("I open the shop at 5 AM. This is the first hour.\nHashtags: #bakery #smallbusiness #5am");
  });
});
