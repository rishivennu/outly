/**
 * R1598: the caption language. A saved default in the agent settings, an override typed in the chat ("write captions
 * in Telugu"), and a switch on the preview card that re-writes the same preview. Nothing set = today's behaviour.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";
import { adaptKey } from "../lib/ai/adapt";
import { languageLine } from "../lib/ai/adapt-core";
import { CAPTION_LANGUAGES, languageIn, languageNote, languageSay } from "../lib/agent/captions/caption-language-core";
import { seriesCaption } from "../lib/agent/captions/caption-state-core";
import { parseTurn } from "../lib/agent/intent-core";
import { normalizeTypos } from "../lib/agent/router/router-core";
import { mergePrefs, parsePrefs, SettingsInput } from "../lib/agent/settings-core";
import { settingsPatch } from "../components/agent/agent-core";
import { seedR1598, type Seed1598 } from "./fixtures/round-1598-seed";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
const asked: (string | null)[] = [];
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[]; language?: string }) => {
    asked.push(input.language ?? null);
    const cap = input.language === "te" ? "రాత్రి స్ట్రీట్ ఫుడ్." : input.language === "hi" ? "रात का स्ट्रीट फ़ूड।" : "Street food at night.";
    return { core: input.text, items: input.platforms.map((p) => ({ platform: p, caption: cap, description: cap, title: "Night market", hashtags: "#streetfood", note: "" })), source: "ai" };
  },
}));

const O = { tz: "UTC", now: new Date("2026-12-27T04:30:00.000Z") };
const turn = (t: string) => parseTurn(normalizeTypos(t), O) as any;

describe("R1598 caption language: reading it", () => {
  test("languages named in the chat", () => {
    const cases: [string, string | null][] = [
      ["write captions in Telugu", "te"],
      ["captions in hindi please", "hi"],
      ["Tamil", "ta"],
      ["make them Hindi", "hi"],
      ["Telugu + English", "te-en"],
      ["mix telugu and english", "te-en"],
      ["same as the video", "video"],
      ["write captions in English", "en"],
      ["add #telugu to the captions", null],
      ["write captions for my scheduled posts", null],
    ];
    for (const [text, want] of cases) expect([text, languageIn(text)]).toEqual([text, want]);
  });
  test("every card button reads back as its own language", () => {
    for (const l of CAPTION_LANGUAGES) expect(languageIn(languageSay(l))).toBe(l);
  });
  test("a caption request carries the language; a lone language is a patch; 'always' is remembered", () => {
    const t = turn("write captions for my scheduled posts in Telugu");
    expect(t.action).toBe("generate_captions");
    expect(t.entities.language).toBe("te");
    expect(turn("write captions for my scheduled posts").entities.language ?? null).toBeNull();
    const p = turn("Hindi");
    expect(p.kind).toBe("patch");
    expect(p.patch).toEqual({ language: "hi" });
    const m = turn("always write captions in Tamil");
    expect(m.kind).toBe("memory");
  });
  test("prompt line, cache key, series pointer and lead note follow the language", () => {
    expect(languageLine(null)).toBe("");
    expect(languageLine("video")).toBe("");
    expect(languageLine("te")).toMatch(/Telugu/);
    const base = { text: "Night market", platforms: ["instagram"] } as any;
    expect(adaptKey("u", base)).toBe(adaptKey("u", { ...base, language: "video" }));
    expect(adaptKey("u", base)).not.toBe(adaptKey("u", { ...base, language: "te" }));
    expect(seriesCaption("Street food.", "Part 1 of 10")).toContain("Part 2 is next.");
    expect(seriesCaption("రాత్రి.", "Part 1 of 10", "te")).toContain("Part 2 తర్వాత వస్తుంది");
    expect(seriesCaption("Mixed.", "Part 10 of 10", "te-en")).toContain("ఇదే చివరి Part");
    expect(languageNote(null)).toBe("");
    expect(languageNote("video")).toBe("");
    expect(languageNote("ta")).toBe(" Written in Tamil.");
  });
});

describe("R1598 caption language: settings", () => {
  test("saved, cleared by 'same as the video', bad values dropped", () => {
    expect(parsePrefs(JSON.stringify({ captionLanguage: "hi" })).captionLanguage).toBe("hi");
    expect(parsePrefs(JSON.stringify({ captionLanguage: "klingon" })).captionLanguage ?? null).toBeNull();
    expect(parsePrefs(JSON.stringify({ captionLanguage: "video" })).captionLanguage ?? null).toBeNull();
    const cur = parsePrefs(JSON.stringify({ cta: "Follow", captionLanguage: "te" }));
    expect(mergePrefs(cur, { captionLanguage: "video" }).captionLanguage ?? null).toBeNull();
    expect(mergePrefs(cur, { captionLanguage: "video" }).cta).toBe("Follow");
    expect(mergePrefs(cur, {}).captionLanguage).toBe("te");
    expect(SettingsInput.partial().safeParse({ preferences: { captionLanguage: "ta" } }).success).toBe(true);
    expect(SettingsInput.partial().safeParse({ preferences: { captionLanguage: "fr" } }).success).toBe(false);
  });
  test("the sheet sends only the caption language, and only when it changed", () => {
    const before = { enabled: true, preferences: { cta: "Follow" } } as any;
    expect(settingsPatch(before, { ...before }).preferences).toBeUndefined();
    expect(settingsPatch(before, { ...before, preferences: { cta: "Follow", captionLanguage: "video" } }).preferences).toBeUndefined();
    expect(settingsPatch(before, { ...before, preferences: { cta: "Follow", captionLanguage: "te-en" } }).preferences).toEqual({ captionLanguage: "te-en" });
  });
});

let db: any, encrypt: any, engine: any, router: any;
beforeAll(async () => {
  (globalThis as any).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  router = await import("../lib/agent/router/route");
  router.setRouterModel({ complete: async () => null });
});
afterAll(async () => {
  router.setRouterModel(null);
  await db.$disconnect();
});

const REWRITE = "there ae smoe posr with part 1 ,part2 so rewite them";
async function chat(S: Seed1598, turns: string[], at: { conv: string | null } = { conv: null }) {
  const out: { text: string; task: any }[] = [];
  for (const text of turns) {
    const r = await engine.sendMessage(S.session, at.conv, { text, clientKey: `k-${Math.random()}` }, { budgetMs: 20_000 });
    at.conv ??= (await db.agentMessage.findUniqueOrThrow({ where: { id: r.message.id } })).conversationId;
    out.push({ text: r.reply?.text ?? "", task: r.task });
  }
  return out;
}
async function ready(prefs?: object) {
  const S = await seedR1598(db, encrypt, { analysed: true });
  await db.agentSettings.update({ where: { ownerId: S.user.id }, data: { permissions: JSON.stringify({ accounts: [...S.allowed, S.acc.ytSeries.id], editCaptions: true, manageSchedules: true }), ...(prefs ? { preferences: JSON.stringify(prefs) } : {}) } });
  return S;
}
const pending = async (taskId: string) => {
  const t = await db.agentTask.findUniqueOrThrow({ where: { id: taskId } });
  return (await db.agentOperationChange.findMany({ where: { operationId: t.operationId, status: "pending", field: "description" }, orderBy: { id: "asc" } })) as any[];
};

describe("R1598 caption language: in the chat", () => {
  test("nothing set: written as today, no language note, card shows 'same as the video'", async () => {
    const S = await ready();
    asked.length = 0;
    const [r] = await chat(S, [REWRITE]);
    expect(r!.task?.status).toBe("awaiting_approval");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((l) => l === null)).toBe(true);
    expect(r!.text).not.toMatch(/Written in/);
    expect(r!.task.captionLanguage).toBe("video");
    expect((await pending(r!.task.id))[0].after).toContain("Part 2 is next.");
  }, 90_000);

  test("saved default Hindi is used without asking", async () => {
    const S = await ready({ captionLanguage: "hi" });
    asked.length = 0;
    const [r] = await chat(S, [REWRITE]);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((l) => l === "hi")).toBe(true);
    expect(r!.text).toContain("Written in Hindi.");
    expect(r!.task.captionLanguage).toBe("hi");
  }, 90_000);

  test("'in Telugu' overrides the saved default, then 'Hindi' re-writes the same preview", async () => {
    const S = await ready({ captionLanguage: "ta" });
    const at = { conv: null as string | null };
    asked.length = 0;
    const [r1] = await chat(S, [`${REWRITE} in Telugu`], at);
    expect(asked.every((l) => l === "te")).toBe(true);
    expect(r1!.task.captionLanguage).toBe("te");
    expect(r1!.text).toContain("Written in Telugu.");
    const rows = await pending(r1!.task.id);
    expect(rows.find((c) => c.after.startsWith("Part 1 of 10"))?.after).toContain("Part 2 తర్వాత వస్తుంది");
    asked.length = 0;
    const [r2] = await chat(S, ["Write them in Hindi"], at);
    expect(r2!.task.id).toBe(r1!.task.id);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((l) => l === "hi")).toBe(true);
    expect(r2!.task.captionLanguage).toBe("hi");
    const again = await pending(r2!.task.id);
    expect(again.length).toBe(2);
    expect(again.every((c) => c.after.includes("रात का स्ट्रीट फ़ूड।"))).toBe(true);
  }, 90_000);

  test("review 2: the same ask after the saved language changed is written again in the new language", async () => {
    const S = await ready({ captionLanguage: "hi" });
    asked.length = 0;
    await chat(S, [REWRITE]);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((l) => l === "hi")).toBe(true);
    await db.agentSettings.update({ where: { ownerId: S.user.id }, data: { preferences: JSON.stringify({ captionLanguage: "te" }) } });
    asked.length = 0;
    const [r] = await chat(S, [REWRITE]);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((l) => l === "te")).toBe(true);
    expect(r!.task.captionLanguage).toBe("te");
  }, 90_000);

  test("'always write captions in Tamil' saves the default; 'forget my caption language' clears it", async () => {
    const S = await ready();
    const at = { conv: null as string | null };
    const [r1] = await chat(S, ["always write captions in Tamil"], at);
    expect(r1!.text).toContain("Tamil");
    const row = await db.agentSettings.findUniqueOrThrow({ where: { ownerId: S.user.id } });
    expect(JSON.parse(row.preferences).captionLanguage).toBe("ta");
    await chat(S, ["forget my caption language"], at);
    const row2 = await db.agentSettings.findUniqueOrThrow({ where: { ownerId: S.user.id } });
    expect(row2.preferences ? JSON.parse(row2.preferences).captionLanguage ?? null : null).toBeNull();
  }, 90_000);
});
