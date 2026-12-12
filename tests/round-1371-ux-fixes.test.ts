/**
 * R1371: the four high findings of the 12-04 UX audit of the live site.
 *   1. Try it showed the offline engine's template ("This one took a while to make...") under every topic. Cause:
 *      NIM's Nemotron 3 Ultra leads every race and needed 5-6 s for the captions, past the 6 s cut-off. Now the box
 *      asks the light writers only, keeps what streamed in time, and never shows a stock line.
 *   2. The hero's entrance replayed and its buttons blinked out about 5 s after load: GSAP moved each pinned sheet
 *      into a pin-spacer of its own (and out and in again on every refresh). The spacer is server-rendered now.
 *   3. The cookie banner covered about 45% of a phone. Now one sentence and the three choices.
 *   4. Platform counts: handled by R1367 (lib/marketing/product.ts publicLive), not here.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../lib/env";
import { llmText, resetModelStats } from "../lib/ai/llm";
import { generatePlatformCopy, isStockCopy } from "../lib/ai/creative";
import { TRY_BUDGET_MS, TRY_LIMIT, hookDraft, writeTry } from "../lib/try";

const src = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");

const realFetch = globalThis.fetch;
const saved = { g: env.GEMINI_API_KEY, k: env.KIMI_API_KEY, n: env.NVIDIA_API_KEY };
const set = (k: "GEMINI_API_KEY" | "KIMI_API_KEY" | "NVIDIA_API_KEY", v: string) => ((env as Record<string, unknown>)[k] = v);
afterEach(() => {
  globalThis.fetch = realFetch;
  set("GEMINI_API_KEY", saved.g ?? "");
  set("KIMI_API_KEY", saved.k ?? "");
  set("NVIDIA_API_KEY", saved.n ?? "");
  resetModelStats();
});

const sse = (chunks: string[]) =>
  new Response(chunks.map((c) => `data: ${c}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
const gem = (text: string) => sse([JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })]);

/** Fake Gemini: `hooks` answers the hook call, `copy` the caption call (null = HTTP 500). */
function fakeGemini(hooks: string | null, copy: string | null) {
  set("GEMINI_API_KEY", "test-key");
  set("KIMI_API_KEY", "");
  set("NVIDIA_API_KEY", "");
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage")) return realFetch(url, init);
    const body = JSON.parse(String(init?.body ?? "{}"));
    const prompt: string = body.contents?.[0]?.parts?.at(-1)?.text ?? "";
    const answer = prompt.includes("Creator says the video is about") ? hooks : copy;
    return answer === null ? new Response("down", { status: 500 }) : gem(answer);
  }) as typeof fetch;
}

const HOOKS = JSON.stringify({ understood: "u", original: "o", hooks: [{ angle: "The rule", text: "Stop eating biryani with a spoon \u2014 hands only\nHere is why" }] });
const ITEMS = [
  { platform: "instagram", caption: "Biryani by hand tastes better, and the stall owners agree.", hashtags: "#biryani #streetfood", formula: "PAS", hookType: "rule", cta: "save", signal: "saves" },
  { platform: "youtube", title: "Why Hyderabad Eats Biryani By Hand", description: "d", caption: "", hashtags: "#Shorts", formula: "List", hookType: "why", cta: "follow", signal: "watch time" },
  { platform: "x", caption: "Biryani tastes better by hand. Fight me.", hashtags: "", formula: "Hot take", hookType: "take", cta: "reply", signal: "replies" },
];

describe("R1371 Try it: real answers or an honest quick version, never template text", () => {
  test("the offline engine's stock lines are recognised (the studio still uses them as a starting point)", async () => {
    const copies = await generatePlatformCopy("my bakery's first year", "Year one, honestly", ["instagram", "x"]);
    expect(isStockCopy(copies.find((c) => c.platform === "instagram")!.caption)).toBe(true);
    expect(isStockCopy(copies.find((c) => c.platform === "x")!.caption)).toBe(true);
    expect(isStockCopy("Biryani by hand tastes better.")).toBe(false);
  });

  test("a full model answer reaches every card and is the only kind cached as gemini", async () => {
    fakeGemini(HOOKS, JSON.stringify({ items: ITEMS }));
    const r = await writeTry("r1371 full answer biryani");
    expect(r?.source).toBe("gemini");
    expect(r!.drafts.instagram).toContain("Biryani by hand tastes better");
    expect(r!.drafts.instagram).toContain("#biryani #streetfood");
    expect(r!.drafts.youtube).toBe("Why Hyderabad Eats Biryani By Hand");
    expect(r!.drafts.x).toContain("Fight me");
  });

  test("the hook came back but the captions did not: every card is that hook, with no stock line and no em dash", async () => {
    fakeGemini(HOOKS, null);
    const r = await writeTry("r1371 hook only biryani");
    expect(r?.source).toBe("studio");
    for (const k of ["instagram", "youtube", "x"] as const) {
      expect(isStockCopy(r!.drafts[k])).toBe(false);
      expect(r!.drafts[k]).not.toMatch(/[\u2013\u2014]/);
      expect(r!.drafts[k].length).toBeLessThanOrEqual(TRY_LIMIT[k]);
      expect(r!.drafts[k].startsWith("Stop eating biryani with a spoon, hands only")).toBe(true);
    }
    expect(r!.drafts.youtube).toBe("Stop eating biryani with a spoon, hands only");
    expect(r!.drafts.instagram).toBe("Stop eating biryani with a spoon, hands only\nHere is why");
    expect(r!.drafts.instagram).not.toContain("#");
  });

  test("a caption that streamed in before the answer broke off is kept; the rest fall back to the hook", async () => {
    // One complete item, then the stream stops mid-object: the whole answer does not parse, the first item did.
    fakeGemini(HOOKS, `{"items":[${JSON.stringify(ITEMS[0])},{"platform":"youtube","title":"Why Hyder`);
    const r = await writeTry("r1371 partial biryani");
    expect(r?.source).toBe("studio");
    expect(r!.drafts.instagram).toContain("Biryani by hand tastes better");
    expect(r!.drafts.youtube).toBe("Stop eating biryani with a spoon, hands only");
    expect(isStockCopy(r!.drafts.x)).toBe(false);
  });

  test("no model answered at all: null, so the route says the writer is busy and the box shows its own version", async () => {
    fakeGemini(null, null);
    expect(await writeTry("r1371 nothing answered")).toBeNull();
  });

  test("hookDraft: one line for a title, both lines elsewhere, inside every limit", () => {
    expect(hookDraft("Line one \u2013 sharp\nLine two", "youtube")).toBe("Line one, sharp");
    expect(hookDraft("Line one\nLine two", "x")).toBe("Line one\nLine two");
    expect(hookDraft("w ".repeat(400), "x").length).toBeLessThanOrEqual(TRY_LIMIT.x);
  });

  test("the box asks the light writers only, and both calls fit its budget", () => {
    const t = src("lib/try.ts");
    expect(t).toContain('const HOOK_CALL = { models: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite"], fast: true, timeoutMs: 5_000');
    expect(t).toContain('const COPY_CALL = { models: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite"], fast: true, timeoutMs: 6_500');
    expect(5_000 + 6_500).toBeLessThan(TRY_BUDGET_MS);
  });

  test("fast: NIM gets NVIDIA_FAST_MODEL only, never NVIDIA_MODEL (Ultra); without it Ultra still leads", async () => {
    set("GEMINI_API_KEY", "");
    set("KIMI_API_KEY", "");
    set("NVIDIA_API_KEY", "nv-test");
    const asked: string[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      if (!String(url).includes("integrate.api.nvidia.com")) return realFetch(url, init);
      asked.push(JSON.parse(String(init?.body ?? "{}")).model);
      return sse([JSON.stringify({ choices: [{ delta: { content: '{"ok":1}' } }] }), "[DONE]"]);
    }) as typeof fetch;
    expect((await llmText("s", "p", { fast: true, timeoutMs: 3000 }))?.model).toBe(env.NVIDIA_FAST_MODEL);
    expect(asked).toEqual([env.NVIDIA_FAST_MODEL]);
    asked.length = 0;
    resetModelStats();
    expect((await llmText("s", "p2", { timeoutMs: 3000 }))?.model).toBe(env.NVIDIA_MODEL);
    expect(asked[0]).toBe(env.NVIDIA_MODEL);
  });

  test("the box's own quick version is the visitor's words only: no stock lines, no guessed hashtags", () => {
    const s = src("components/marketing/TryItStage.tsx");
    for (const gone of ["Save this one for later", "Took me way too long", "The Full Walkthrough", '"#creator", "#shorts"']) expect(s).not.toContain(gone);
    expect(s).toContain("instagram: `${cap(t)}.`.slice(0, LIMIT.instagram)");
  });
});

describe("R1371 landing sheets keep their place in the page (no hero replay)", () => {
  const page = src("app/(marketing)/page.tsx");
  const panels = src("lib/motion/panels.ts");
  test("every sheet that may pin is rendered inside its own pin-spacer", () => {
    // The refresh keeps only pinned sheets (hero/platforms and How it works), each wrapped in its spacer from the first render.
    expect(page).toContain('return <div className="lp-spacer"><div className="lp-panel" data-panel="pin">{children}</div></div>;');
    expect(panels).toContain('export const SPACER_CLASS = "lp-spacer";');
  });
  test("GSAP is handed that spacer, so it styles it and never moves the sheet", () => {
    expect(panels).toContain("pinSpacer: spacerOf(panel) ?? undefined,");
    // The stack root is the spacer's parent, not the spacer.
    expect(panels).toContain("const root = panels[0] && (spacerOf(panels[0]) ?? panels[0]).parentElement;");
  });
  test("the spacer is a column: GSAP copies the sheet's display:flex onto it, and in a row a wide gallery widened a phone to 1240px", () => {
    expect(src("app/globals.css")).toContain(".lp-spacer { flex-direction: column; }");
  });
  test("GSAP keeps a native spacer in the DOM on refresh and kill (the version we ship)", () => {
    const st = src("node_modules/gsap/ScrollTrigger.js");
    expect(st).toContain("if (cache.spacerIsNative) {");
    expect(st).toContain("if (pin.parentNode !== spacer) {");
  });
});

describe("R1371 cookie banner: a compact bar", () => {
  const cc = src("components/shared/CookieConsent.tsx");
  test("one sentence, a policy link and the three choices; the details sit behind Customize", () => {
    expect(cc).toContain("We use necessary cookies to run Outlly, and analytics only if you say yes.");
    expect(cc).toContain('<h2 id="cc-title" className="sr-only">Your data, your call</h2>');
    const bar = cc.slice(cc.indexOf('<section role="dialog"'), cc.indexOf('<div id="cc-more"'));
    expect(bar).not.toContain("PRIVACY_SUMMARY");
    expect(bar).toContain("{!custom && actions}");
    const more = cc.slice(cc.indexOf('<div id="cc-more"'));
    expect(more).toContain("{custom && (");
    expect(more).toContain("PRIVACY_SUMMARY.map");
    expect(more).toContain("device id that stops repeat free trials (fraud prevention)");
  });
  test("buttons share a phone's row evenly and keep their 44px height", () => {
    expect(cc).toContain('className="flex shrink-0 gap-2 max-sm:[&>*]:flex-1"');
    expect(cc.match(/size="sm"[^>]*className="min-h-11"/g)?.length).toBe(4);
    expect(cc).toContain('aria-controls="cc-more"');
  });
  test("no em or en dashes in the files this round touched", () => {
    for (const f of ["components/shared/CookieConsent.tsx", "lib/motion/panels.ts", "lib/try.ts", "components/marketing/TryItStage.tsx"]) expect(src(f), f).not.toMatch(/[\u2013\u2014]/);
  });
});
