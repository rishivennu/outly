import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "@/lib/env";
import { resetModelStats } from "@/lib/ai/llm";
import { BLOG_DEFAULT } from "@/lib/blog/config";
import { pickDistinct, stageDraft, stageTopic, type TopicMemory } from "@/lib/blog/stages";

/**
 * R1627: the daily blog. The writer spent its whole token budget thinking and sent no article (five of eleven days),
 * and a day whose ideas were all too close to earlier articles ended with no second ask (two of eleven).
 */
const e = env as unknown as Record<string, string>;
const g = globalThis as unknown as { __blogLlmReal?: boolean };
const KEYS = ["NVIDIA_API_KEY", "NVIDIA_BACKUP_MODEL", "GROQ_API_KEY", "KIMI_API_KEY", "GEMINI_API_KEY"];
const saved = Object.fromEntries(KEYS.map((k) => [k, e[k]]));
const realFetch = globalThis.fetch;
let seen: { host: string; body: any }[] = [];
const say = (data: unknown) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(data) } }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
function fake(route: (host: string, body: any, n: number) => Response) {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const host = new URL(String(url)).host;
    const body = JSON.parse(String(init?.body ?? "{}"));
    seen.push({ host, body });
    return route(host, body, seen.length);
  }) as typeof fetch;
}

beforeEach(() => {
  g.__blogLlmReal = true; // R1175's file replaces lib/blog/llm for the whole run; this reaches the real one
  seen = [];
  resetModelStats();
  Object.assign(e, { NVIDIA_API_KEY: "nv-test", NVIDIA_BACKUP_MODEL: "", GROQ_API_KEY: "gq-test", KIMI_API_KEY: "", GEMINI_API_KEY: "gem-test" });
});
afterEach(() => {
  g.__blogLlmReal = false;
  globalThis.fetch = realFetch;
  Object.assign(e, saved);
  resetModelStats();
});

const idea = (topic: string, primaryKeyword: string, score = 70) => ({ topic, problem: "p", primaryKeyword, searchIntent: "informational", category: "Growth", score, basis: "b" });
const memory: TopicMemory[] = [
  { topic: "Why Your Reels Lose Viewers in the First Three Seconds", primaryKeyword: "reels hook first seconds", searchIntent: "informational", status: "published" },
  { topic: "How to Batch a Week of Shorts", primaryKeyword: "batch filming shorts", searchIntent: "informational", status: "pending" },
];
const taken = [idea("Reels lose viewers first three seconds", "reels hook first seconds"), idea("Batch a whole week of shorts", "batch filming shorts")];
const TOPIC = idea("Pricing your first brand deal", "first brand deal pricing");
const RESEARCH = { whatHappens: "w", whyItHappens: [], mistakes: [], facts: [], solutions: [], caveats: [], platformNotes: [], sources: [], webUsed: false };
const OUTLINE = { workingTitle: "t", sections: ["B", "C", "D", "E"].map((key) => ({ key, heading: `Heading ${key}`, points: ["one"] })), featureTieIn: "", tieInReason: "" };
const article = `## Heading B\n\n${"A creator reads the number before changing anything else today. ".repeat(20)}`;

describe("R1627 the draft", () => {
  test("no model is asked to think, and the article comes back", async () => {
    fake(() => say({ markdown: article }));
    const d = await stageDraft(BLOG_DEFAULT, TOPIC, RESEARCH, OUTLINE, 1);
    expect(d.markdown).toContain("## Heading B");
    expect(seen).toHaveLength(1);
    expect(seen[0].body.model).toBe(env.NVIDIA_MODEL);
    expect(seen[0].body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });
  test("NVIDIA down: Groq writes it, and Gemini is never asked", async () => {
    fake((host) => (host.includes("nvidia") ? new Response("down", { status: 503 }) : say({ markdown: article })));
    const d = await stageDraft(BLOG_DEFAULT, TOPIC, RESEARCH, OUTLINE, 1);
    expect(d.markdown).toContain("## Heading B");
    expect(seen.map((s) => s.host)).toContain("api.groq.com");
    expect(seen.some((s) => s.host.includes("google"))).toBe(false);
    expect(seen.find((s) => s.host === "api.groq.com")!.body.reasoning_effort).toBe("low");
  });
  test("no blog call asks for thinking: the draft, and a section rewritten on the review desk", () => {
    for (const f of ["stages", "posts", "llm"]) expect(readFileSync(join(import.meta.dir, `../lib/blog/${f}.ts`), "utf8")).not.toMatch(/reasoning:\s*(true|opts)/);
  });
});

describe("R1627 the topic", () => {
  test("one good idea in the first answer: asked once", async () => {
    fake(() => say({ candidates: [taken[0], idea("Pricing your first brand deal", "first brand deal pricing")], chosen: 0, reason: "r" }));
    const t = await stageTopic(BLOG_DEFAULT, memory, "");
    expect(seen).toHaveLength(1);
    expect(t.candidates[t.chosen].primaryKeyword).toBe("first brand deal pricing");
  });
  test("every idea taken: asked again with the refused ones named, and the new idea is chosen", async () => {
    fake((_h, _b, n) => say(n === 1 ? { candidates: taken, chosen: 1, reason: "r" } : { candidates: [taken[0], idea("Pricing your first brand deal", "first brand deal pricing")], chosen: 1, reason: "new" }));
    const t = await stageTopic(BLOG_DEFAULT, memory, "");
    expect(seen).toHaveLength(2);
    const again = seen[1].body.messages[1].content as string;
    for (const c of taken) expect(again).toContain(`"${c.topic}" (keyword: ${c.primaryKeyword})`);
    expect(again.startsWith(seen[0].body.messages[1].content)).toBe(true);
    expect(t.candidates[t.chosen].primaryKeyword).toBe("first brand deal pricing");
    expect(t.reason).toBe("new");
  });
  test("still nothing new: it fails, but as a failure the run may try again", async () => {
    fake(() => say({ candidates: taken, chosen: 0, reason: "" }));
    const err = await stageTopic(BLOG_DEFAULT, memory, "").then(() => null, (x) => x);
    expect(seen).toHaveLength(2);
    expect(err).toMatchObject({ retryable: true, message: expect.stringContaining("overlaps an earlier article") });
    expect(() => pickDistinct({ candidates: taken, chosen: 0, reason: "" }, memory)).toThrow("overlaps an earlier article");
  });
});
