/**
 * R1602 through the Agent chat: "Generate Telugu and English captions for all my scheduled reels" is a preview of
 * the scheduled reels with both versions, one agent request per post written, nothing changed before the creator says yes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { env } from "../lib/env";
import { seedR1598, type Seed1598 } from "./fixtures/round-1598-seed";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const TE = "నైట్ మార్కెట్‌లో వేడి వేడి వంటకం, తప్పక చూడండి!";
const EN = "A hot plate fresh off the night market grill, you have to see this one!";
const realFetch = globalThis.fetch;
const saved = { g: env.GEMINI_API_KEY, k: env.KIMI_API_KEY };
let asked = 0;
const pair = JSON.stringify({ versions: [{ lang: "en", caption: EN, hashtags: "#nightmarket #streetfood" }, { lang: "te", caption: TE, hashtags: "#స్ట్రీట్‌ఫుడ్" }] });
function stub() {
  asked = 0;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = "";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage") && !u.includes("moonshot")) return realFetch(url, init);
    asked++;
    const data = { candidates: [{ content: { parts: [{ text: pair }] } }] };
    return new Response(`data: ${JSON.stringify(data)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.g;
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = saved.k;
});

let db: any, encrypt: any, engine: any, router: any;
beforeAll(async () => {
  (globalThis as any).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  router = await import("../lib/agent/router/route");
  router.setRouterModel({ complete: async () => null });
}, 60_000);
afterAll(async () => {
  router.setRouterModel(null);
  await db.$disconnect();
});

async function chat(S: Seed1598, text: string) {
  const r = await engine.sendMessage(S.session, null, { text, clientKey: `k-${Math.random()}` }, { budgetMs: 20_000 });
  return { text: r.reply?.text ?? "", task: r.task };
}

describe("R1602 Agent: two languages for the scheduled reels", () => {
  test("a preview with both versions, charged per post as the agent, nothing written yet", async () => {
    const S = await seedR1598(db, encrypt, { analysed: true });
    await db.agentSettings.update({ where: { ownerId: S.user.id }, data: { permissions: JSON.stringify({ accounts: [...S.allowed, S.acc.ytSeries.id], editCaptions: true, manageSchedules: true }) } });
    await db.postTarget.updateMany({ where: { post: { userId: S.user.id }, platform: "instagram" }, data: { socialAccountId: S.acc.igAllowed.id } });
    const before = await db.postTarget.findMany({ where: { post: { userId: S.user.id } }, select: { id: true, caption: true, description: true }, orderBy: { id: "asc" } });
    stub();
    const r = await chat(S, "Generate Telugu and English captions for all my scheduled reels");
    expect(r.task?.status).toBe("awaiting_approval");
    const t = await db.agentTask.findUniqueOrThrow({ where: { id: r.task.id } });
    const changes = await db.agentOperationChange.findMany({ where: { operationId: t.operationId, status: "pending" } });
    const words = changes.filter((c: any) => c.field === "caption" || c.field === "description");
    expect(words.length).toBeGreaterThan(0);
    expect(words.every((c: any) => c.after.includes(TE) || c.after.includes(EN))).toBe(true);
    expect(words.some((c: any) => c.after.includes(TE) && c.after.includes(EN))).toBe(true);
    const posts = new Set(words.map((c: any) => c.postId)).size;
    const agentCharges = (await db.aiFeatureUsage.aggregate({ where: { userId: S.user.id, feature: "agent" }, _sum: { count: true } }))._sum.count ?? 0;
    expect(agentCharges).toBeGreaterThan(0);
    expect(agentCharges).toBeLessThanOrEqual(posts);
    expect(asked).toBeGreaterThan(0);
    const after = await db.postTarget.findMany({ where: { post: { userId: S.user.id } }, select: { id: true, caption: true, description: true }, orderBy: { id: "asc" } });
    expect(after).toEqual(before);
  }, 90_000);
});
