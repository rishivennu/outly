/** R1600: the server side of captions in more than one language: one model call per pair, the pair ticket, the saved default. */
import { afterEach, describe, expect, test } from "bun:test";
import { env } from "../lib/env";
import { db } from "../lib/db";
import { captionTicket, generateVersions, parsePrefs, readVersions, redeemTicket, TICKET_MS, versionsPrompt } from "../lib/captions/multilingual";

const TE = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది, అందరూ వచ్చారు. మీరు కూడా రండి!";
const EN = "Our village festival went beautifully today and everyone came. You should come too!";
const HEARD = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది. అందరూ వచ్చారు. మీరు కూడా రండి.";

const realFetch = globalThis.fetch;
const saved = { g: env.GEMINI_API_KEY, k: env.KIMI_API_KEY };
function gem(text: string) {
  const data = { candidates: [{ content: { parts: [{ text }] } }] };
  return new Response(`data: ${JSON.stringify(data)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}
function keys() {
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = "";
}
let prompts: string[] = [];
function answer(next: (i: number) => string | null) {
  prompts = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage") && !u.includes("moonshot")) return realFetch(url, init);
    const body = JSON.parse(String(init?.body ?? "{}"));
    prompts.push(body.contents?.[0]?.parts?.at(-1)?.text ?? "");
    const a = u.includes("moonshot") ? null : next(prompts.length - 1);
    return a === null ? new Response("nope", { status: 500 }) : gem(a);
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.g;
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = saved.k;
});

const pair = (te: string, en: string) => JSON.stringify({ versions: [{ lang: "te", caption: te, hashtags: "#తెలుగు #పండుగ #viral" }, { lang: "en", caption: en, hashtags: "#telugu #festival #fyp" }] });

describe("R1600 the prompt and the answer", () => {
  test("the prompt names each version and its script, and carries what was said", () => {
    const p = versionsPrompt({ languages: ["te", "en"], sources: { transcript: HEARD } }, ["te", "en"]);
    expect(p).toContain("The video is in Telugu");
    expect(p).toContain('"te": Telugu, in Telugu script');
    expect(p).toContain('"en": English');
    expect(p).toContain(HEARD);
    const latin = versionsPrompt({ languages: ["hi", "en"], script: "latin", sources: { story: "Aaj ka din" } }, ["hi"]);
    expect(latin).toContain("written in English letters");
  });
  test("readVersions takes a list, a bare array or a map, and splits a Hashtags line off", () => {
    expect(readVersions({ versions: [{ lang: "te", caption: TE, hashtags: "#a" }] })).toEqual([{ lang: "te", text: TE, tags: "#a" }]);
    expect(readVersions({ items: [{ language: "en-US", text: `${EN}\nHashtags: #village #festival` }] })).toEqual([{ lang: "en", text: EN, tags: "#village #festival" }]);
    expect(readVersions({ te: { caption: TE }, en: { caption: EN } }).map((v) => v.lang)).toEqual(["te", "en"]);
    expect(readVersions({ versions: [{ lang: "te", caption: TE }, { lang: "te", caption: "again" }] })).toHaveLength(1);
  });
});

describe("R1600 generateVersions", () => {
  test("one call writes both natively; bait tags are dropped and repeats across languages counted once", async () => {
    keys();
    answer(() => pair(TE, EN));
    const out = await generateVersions({ languages: ["te", "en"], sources: { transcript: HEARD } }, { timeoutMs: 5000 });
    expect(prompts).toHaveLength(1);
    expect(out?.versions.map((v) => [v.lang, v.text])).toEqual([["te", TE], ["en", EN]]);
    expect(out?.tags).not.toContain("#viral");
    expect(out?.tags).not.toContain("#fyp");
    expect(out?.tags).toContain("#తెలుగు");
    expect(out?.tags).not.toContain("#telugu");
  });
  test("a version already kept (the watch's caption) is context, not written again", async () => {
    keys();
    answer(() => JSON.stringify({ versions: [{ lang: "en", caption: EN, hashtags: "#festival" }] }));
    const out = await generateVersions({ languages: ["te", "en"], sources: { transcript: HEARD }, keep: [{ lang: "te", text: TE }] }, { timeoutMs: 5000 });
    expect(out?.versions.map((v) => v.lang)).toEqual(["en"]);
    expect(prompts[0]).toContain("Already written");
    expect(prompts[0]).toContain(`[te] ${TE}`);
  });
  test("a Telugu version in English letters is turned down and asked for again", async () => {
    keys();
    answer((i) => (i === 0 ? pair("Ee roju maa oorilo panduga chaala baaga jarigindi, andaru vachaaru. Meeru kooda randi!", EN) : pair(TE, EN)));
    const out = await generateVersions({ languages: ["te", "en"], sources: { transcript: HEARD } }, { timeoutMs: 5000 });
    expect(prompts.length).toBeGreaterThanOrEqual(2);
    expect(out?.versions[0]?.text).toBe(TE);
  });
  test("nothing usable is null, never half a pair", async () => {
    keys();
    answer(() => JSON.stringify({ versions: [{ lang: "te", caption: TE }] }));
    expect(await generateVersions({ languages: ["te", "en"], sources: { transcript: HEARD } }, { timeoutMs: 3000 })).toBeNull();
    answer(() => null);
    expect(await generateVersions({ languages: ["te", "en"], sources: { transcript: HEARD } }, { timeoutMs: 3000 })).toBeNull();
    expect(await generateVersions({ languages: [], sources: {} })).toBeNull();
  }, 60_000);
});

describe("R1600 the pair ticket", () => {
  let n = 0;
  const user = async () => db.user.create({ data: { name: "T", email: `t1600-${++n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  test("good once, for that user and draft only", async () => {
    const u = await user();
    const other = await user();
    const t = captionTicket(u.id, "post1");
    expect(await redeemTicket(other.id, "post1", t)).toBe(false);
    expect(await redeemTicket(u.id, "post2", t)).toBe(false);
    expect(await redeemTicket(u.id, "post1", t)).toBe(true);
    expect(await redeemTicket(u.id, "post1", t)).toBe(false);
  });
  test("expired, forged or missing is false", async () => {
    const u = await user();
    const old = captionTicket(u.id, "", Date.now() - TICKET_MS - 1000);
    expect(await redeemTicket(u.id, "", old)).toBe(false);
    const [exp, nonce] = captionTicket(u.id, "").split(".");
    expect(await redeemTicket(u.id, "", `${exp}.${nonce}.AAAA`)).toBe(false);
    expect(await redeemTicket(u.id, "", `${Date.now() + TICKET_MS * 10}.x.y`)).toBe(false);
    expect(await redeemTicket(u.id, "", undefined)).toBe(false);
  });
});

describe("R1600 the saved default", () => {
  test("never chosen is bilingual; a saved plan reads back; Custom keeps its language", () => {
    expect(parsePrefs(null)).toEqual({ plan: { mode: "bilingual" }, saved: false });
    expect(parsePrefs("{bad")).toEqual({ plan: { mode: "bilingual" }, saved: false });
    expect(parsePrefs(JSON.stringify({ mode: "english" }))).toEqual({ plan: { mode: "english" }, saved: true });
    expect(parsePrefs(JSON.stringify({ mode: "custom", custom: "hi" }))).toEqual({ plan: { mode: "custom", custom: "hi" }, saved: true });
    expect(parsePrefs(JSON.stringify({ mode: "custom", custom: "<x>" })).plan).toEqual({ mode: "custom", custom: "en" });
  });
});
