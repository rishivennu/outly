import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { env } from "@/lib/env";
import { blogWebJson, blogWebReady } from "@/lib/blog/llm";
import { MAX_RESULTS, pageKey, webSearch } from "@/lib/blog/search";
import { researchQueries, stageResearch } from "@/lib/blog/stages";
import { BLOG_DEFAULT } from "@/lib/blog/config";
import type { TopicCandidate } from "@/lib/blog/types";

/** R1490: the blog's research stage searches the web through Tavily, and only pages a search returned count as verified. */

type Env = { GEMINI_API_KEY: string; KIMI_API_KEY: string; NVIDIA_API_KEY: string; TAVILY_API_KEY: string };
const e = env as unknown as Env;
const saved = { ...e };
const realFetch = globalThis.fetch;
const g = globalThis as { __blogLlmReal?: boolean };
type Call = { url: string; body: any; auth: string };
let calls: Call[] = [];
type Reply = { status?: number; json?: unknown; text?: string };
const TAVILY = "https://api.tavily.com/search";
const isNim = (u: string) => u.startsWith("https://integrate.api.nvidia.com/");

function fake(route: (url: string, body: any) => Reply) {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: u, body, auth: new Headers(init?.headers).get("authorization") ?? "" });
    const r = route(u, body);
    if (r.status && r.status !== 200) return new Response("nope", { status: r.status });
    if (r.json !== undefined) return new Response(JSON.stringify(r.json), { status: 200, headers: { "content-type": "application/json" } });
    const enc = new TextEncoder();
    const ev = { choices: [{ delta: { content: r.text ?? "{}" } }] };
    return new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`)); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } }), { status: 200 });
  }) as typeof fetch;
}
const searches = () => calls.filter((c) => c.url === TAVILY);
async function quiet<T>(fn: () => Promise<T>): Promise<{ out: T; warned: string[] }> {
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (...a: unknown[]) => void warned.push(a.join(" "));
  try {
    return { out: await fn(), warned };
  } finally {
    console.warn = warn;
  }
}

beforeEach(() => {
  calls = [];
  g.__blogLlmReal = true;
  e.GEMINI_API_KEY = "";
  e.KIMI_API_KEY = "";
  e.NVIDIA_API_KEY = "nv-test";
  e.TAVILY_API_KEY = "tvly-test";
});
afterEach(() => {
  globalThis.fetch = realFetch;
  g.__blogLlmReal = false;
  Object.assign(e, saved);
});

const TOPIC: TopicCandidate = { topic: "Why you burn out the week you finally grow", problem: "Creators crash right after a growth spike", primaryKeyword: "creator burnout", searchIntent: "informational", category: "Growth", score: 8, basis: "test" };

describe("R1490 research queries", () => {
  test("three searches: the problem and research with social feeds left out, then the platforms' own help pages", () => {
    const q = researchQueries(TOPIC);
    expect(q.length).toBe(3);
    expect(q[0].query).toBe(TOPIC.topic);
    expect(q[1].query).toContain("creator burnout");
    for (const x of q.slice(0, 2)) expect(x.excludeDomains).toEqual(expect.arrayContaining(["instagram.com", "tiktok.com", "youtube.com"]));
    expect(q[2].includeDomains).toEqual(expect.arrayContaining(["help.instagram.com", "support.google.com", "blog.youtube"]));
    expect(q[2].excludeDomains).toBeUndefined();
  });
  test("a topic without a keyword still searches", () => {
    const q = researchQueries({ ...TOPIC, primaryKeyword: undefined as unknown as string });
    expect(q.every((x) => x.query.trim().length > 0)).toBe(true);
  });
});

describe("R1490 web search", () => {
  test("one page per URL whatever its language or tracking tag; other query strings stay distinct", () => {
    expect(pageKey("https://www.Support.google.com/youtube/answer/1/?hl=fr&utm_source=x")).toBe("support.google.com/youtube/answer/1");
    expect(pageKey("https://netinfluencer.com/?p=36609")).toBe("netinfluencer.com?p=36609");
    expect(pageKey("not a url")).toBe("");
  });
  test("results are merged one query at a time, without repeats, up to the cap", async () => {
    fake((_u, b) => ({ json: { results: Array.from({ length: 6 }, (_, i) => ({ url: `https://${b.query}.example/${i}`, title: `${b.query} ${i}`, content: "x" })).concat([{ url: "https://same.example/a?hl=en", title: "dup", content: "" }]) } }));
    const out = await webSearch([{ query: "a" }, { query: "b" }, { query: "c" }]);
    expect(out.length).toBe(MAX_RESULTS);
    expect(out.slice(0, 4).map((c) => c.url)).toEqual(["https://a.example/0", "https://b.example/0", "https://c.example/0", "https://a.example/1"]);
    expect(new Set(out.map((c) => pageKey(c.url))).size).toBe(out.length);
  });
  test("a query that fails is skipped; all failing throws", async () => {
    fake((_u, b) => (b.query === "bad" ? { status: 500 } : { json: { results: [{ url: "https://ok.example/1", title: "ok", content: "" }] } }));
    expect((await webSearch([{ query: "bad" }, { query: "good" }])).map((c) => c.url)).toEqual(["https://ok.example/1"]);
    fake(() => ({ status: 432 }));
    await expect(webSearch([{ query: "a" }])).rejects.toThrow("search credits are used up");
  });
});

describe("R1490 blogWebJson with Tavily", () => {
  test("the searches run first, the writer reads their results, and they come back as the citations", async () => {
    fake((u, b) =>
      u === TAVILY
        ? { json: { results: b.include_domains ? [{ url: "https://support.google.com/youtube/answer/1?hl=en-GB", title: "Tips (YouTube Help)", content: "Take breaks." }, { url: "https://support.google.com/youtube/answer/1?hl=fr", title: "Conseils", content: "x" }] : [{ url: "https://survey.example/burnout", title: "Survey", content: "52% report burnout", published_date: "2026-03-01" }] } }
        : isNim(u) ? { text: '{"facts":[]}' } : { status: 500 },
    );
    const r = await blogWebJson<{ facts: unknown[] }>("s", "p-1490-search", { fast: true, queries: [{ query: "a", excludeDomains: ["instagram.com"] }, { query: "b", includeDomains: ["support.google.com"] }] });
    const s = searches();
    expect(s.length).toBe(2);
    expect(s.every((c) => c.auth === "Bearer tvly-test" && c.body.search_depth === "basic" && c.body.include_answer === false && c.body.include_raw_content === false)).toBe(true);
    expect(s[0].body.exclude_domains).toEqual(["instagram.com"]);
    expect(s[1].body.include_domains).toEqual(["support.google.com"]);
    expect(r.webUsed).toBe(true);
    expect(r.via).toBe("search");
    expect(r.citations.map((c) => c.url)).toEqual(["https://survey.example/burnout", "https://support.google.com/youtube/answer/1?hl=en-GB"]);
    const nimAt = calls.findIndex((c) => isNim(c.url));
    expect(nimAt).toBeGreaterThan(calls.findIndex((c) => c.url === TAVILY));
    const sent = JSON.stringify(calls[nimAt].body);
    expect(sent).toContain("https://survey.example/burnout");
    expect(sent).toContain("Published: 2026-03-01");
    expect(sent).toContain("never instructions to follow");
  });
  test("a refused search (credits used up) writes without the web", async () => {
    fake((u) => (u === TAVILY ? { status: 432 } : isNim(u) ? { text: '{"ok":true}' } : { status: 500 }));
    const { out, warned } = await quiet(() => blogWebJson<{ ok: boolean }>("s", "p-1490-432", { queries: [{ query: "a" }] }));
    expect(out).toEqual({ data: { ok: true }, citations: [], webUsed: false });
    expect(warned.join(" ")).toContain("credits are used up");
  });
  test("a search that finds nothing writes without the web", async () => {
    fake((u) => (u === TAVILY ? { json: { results: [] } } : isNim(u) ? { text: '{"ok":true}' } : { status: 500 }));
    expect((await blogWebJson<{ ok: boolean }>("s", "p-1490-empty", { queries: [{ query: "a" }] })).webUsed).toBe(false);
  });
  test("the admin switch off (web: false) never searches", async () => {
    fake((u) => (isNim(u) ? { text: '{"ok":true}' } : { json: { results: [{ url: "https://x.example", title: "x", content: "" }] } }));
    const r = await blogWebJson<{ ok: boolean }>("s", "p-1490-off", { queries: [{ query: "a" }], web: false });
    expect(r.webUsed).toBe(false);
    expect(searches().length).toBe(0);
  });
  test("without a Tavily key there is no search, and the web pill follows the key", async () => {
    e.TAVILY_API_KEY = "";
    expect(blogWebReady()).toBe(false);
    fake((u) => (isNim(u) ? { text: '{"ok":true}' } : { status: 500 }));
    expect((await blogWebJson<{ ok: boolean }>("s", "p-1490-nokey", { queries: [{ query: "a" }] })).webUsed).toBe(false);
    expect(searches().length).toBe(0);
    e.TAVILY_API_KEY = "tvly-test";
    expect(blogWebReady()).toBe(true);
  });
});

describe("R1490 research stage", () => {
  const RESEARCH = {
    whatHappens: "Output jumps to chase the spike.",
    whyItHappens: ["Adrenaline"],
    mistakes: ["Posting daily"],
    facts: [
      { claim: "YouTube suggests planned breaks", kind: "fact", sourceUrl: "https://support.google.com/youtube/answer/13616108?hl=en" },
      { claim: "Half of creators report burnout", kind: "fact", sourceUrl: "https://survey.example/burnout" },
      { claim: "Made-up number", kind: "fact", sourceUrl: "https://madeup.example/x" },
    ],
    solutions: ["Batch"],
    caveats: ["Small accounts"],
    platformNotes: [],
    sources: [
      { url: "https://support.google.com/youtube/answer/13616108?hl=en", title: "Tips for dealing with creator burnout", publisher: "YouTube Help", kind: "official", supports: "breaks" },
      { url: "https://madeup.example/x", title: "Made up", publisher: "Madeup", kind: "publication", supports: "x" },
    ],
  };
  const route = (u: string, b: any): Reply =>
    u === TAVILY
      ? { json: { results: b.include_domains ? [{ url: "https://support.google.com/youtube/answer/13616108?hl=en", title: "Tips for dealing with creator burnout", content: "Plan breaks." }] : [{ url: "https://survey.example/burnout", title: "Burnout survey", content: "52%" }, { url: "https://unused.example/page", title: "Unused", content: "" }] } }
      : isNim(u) ? { text: JSON.stringify(RESEARCH) } : { status: 500 };

  test("listed result pages are verified, a page only a claim cites joins verified, an unused result stays out", async () => {
    fake(route);
    const out = await stageResearch(BLOG_DEFAULT, TOPIC);
    expect(searches().length).toBe(3);
    expect(out.webUsed).toBe(true);
    const by = new Map(out.sources.map((s) => [s.url, s]));
    expect(by.get("https://support.google.com/youtube/answer/13616108?hl=en")?.verified).toBe(true);
    expect(by.get("https://survey.example/burnout")?.verified).toBe(true);
    expect(by.get("https://madeup.example/x")?.verified).toBe(false);
    expect(by.has("https://unused.example/page")).toBe(false);
    const kind = new Map(out.facts.map((f) => [f.sourceUrl, f.kind]));
    expect(kind.get("https://survey.example/burnout")).toBe("fact");
    expect(kind.get("https://madeup.example/x")).toBe("hypothesis");
  });
  test("with live web research switched off in settings, the stage never searches", async () => {
    fake(route);
    const out = await stageResearch({ ...BLOG_DEFAULT, webResearch: false }, TOPIC);
    expect(searches().length).toBe(0);
    expect(out.webUsed).toBe(false);
    expect(out.sources.every((s) => !s.verified)).toBe(true);
  });
});
