/**
 * R1598 round 3, seen live after the deploy: "rewrite the caption for today's 10 PM post" looked only for posts with no
 * caption and found none. A rewrite replaces the captions there are, the time and the creator's words about the video
 * narrow and inform it, "in the title" looks at titles only, and a display name never gets an "@".
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";
import { parseTurn } from "../lib/agent/intent-core";
import { normalizeTypos } from "../lib/agent/router/router-core";
import { handleText } from "../components/agent/task-card-core";
import { seedR1598, type Seed1598 } from "./fixtures/round-1598-seed";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
const asked: string[] = [];
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[] }) => {
    asked.push(input.text);
    return { core: input.text, items: input.platforms.map((p) => ({ platform: p, caption: "A skit about one link page.", description: "A skit about one link page.", title: "Link page skit", hashtags: "#skit", note: "" })), source: "ai" };
  },
}));

const O = { tz: "UTC", now: new Date("2026-12-27T04:30:00.000Z") };
const turn = (t: string) => parseTurn(normalizeTypos(t), O) as any;
const LIVE = "rewrite the caption for today's 10 PM post, the traffic podcasts one. The video is actually a skit about a link in bio page";

describe("R1598 round 3: reading", () => {
  test("a rewrite replaces captions, narrows to the time, and keeps what the creator said about the video", () => {
    const t = turn(LIVE);
    expect(t.action).toBe("generate_captions");
    expect(t.entities.rewrite).toBe(true);
    expect(t.entities.missingCaption ?? false).toBe(false);
    expect(t.entities.range.from).toBe("2026-12-27T21:30:00.000Z");
    expect(t.entities.range.to).toBe("2026-12-27T22:30:00.000Z");
    expect(t.entities.range.label).toContain("10:00 PM");
    expect(t.entities.note).toBe("The video is actually a skit about a link in bio page");
  });
  test("write and no-caption asks still fill only the empty ones; the series rewrite replaces", () => {
    for (const s of ["write captions for posts with no caption", "write captions for my scheduled posts", "scheduled posts so in the attached accounts there was no captions for schduled post so wirte captions for them and fix"]) {
      const t = turn(s);
      expect([s, t.action, t.entities.missingCaption, t.entities.rewrite ?? false]).toEqual([s, "generate_captions", true, false]);
    }
    const r = turn("there ae smoe posr with part 1 ,part2 so rewite them");
    expect(r.entities.rewrite).toBe(true);
    expect(r.entities.missingCaption ?? false).toBe(false);
    expect(turn("redo the captions on my scheduled posts").entities.rewrite).toBe(true);
  });
  test("'in the title' looks for the parts in titles only", () => {
    expect(turn("show my scheduled posts with part 1, part 2 in the title").entities.query).toBe("Part 1, 2 in the title");
    expect(turn("show my scheduled posts with part 1, part 2").entities.query).toBe("Part 1, 2");
  });
  test("a display name never gets an @", () => {
    expect(handleText("Ann Q Example", "linkedin")).toBe("Ann Q Example");
    expect(handleText("CornerFinds", "facebook")).toBe("CornerFinds");
    expect(handleText("@CornerFinds", "facebook")).toBe("CornerFinds");
    expect(handleText("Ann Q Example")).toBe("Ann Q Example");
    expect(handleText("cafe_reels", "instagram")).toBe("@cafe_reels");
    expect(handleText("@cafe_reels")).toBe("@cafe_reels");
    expect(handleText(null)).toBe("No account linked");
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

async function chat(S: Seed1598, text: string) {
  const r = await engine.sendMessage(S.session, null, { text, clientKey: `k-${Math.random()}` }, { budgetMs: 20_000 });
  return { text: r.reply?.text ?? "", task: r.task };
}
const tomorrowAt = (h: number) => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1, h, 0));
};
async function captioned(S: Seed1598, title: string, at: Date, caption: string) {
  const post = await db.post.create({ data: { userId: S.user.id, status: "scheduled", format: "video", title, scheduledAt: at } });
  await db.postTarget.create({ data: { postId: post.id, platform: "instagram", socialAccountId: S.acc.igAllowed.id, caption, platformStatus: "pending" } });
  return post;
}

describe("R1598 round 3: through the chat", () => {
  test("the live ask: one post at that time, its real caption replaced in a preview, the creator's note sent to the writer", async () => {
    const S = await seedR1598(db, encrypt);
    const night = await captioned(S, "Traffic: 1 page keeps momentum for podcasts", tomorrowAt(22), "One page keeps the momentum going for podcasts. Link in bio.");
    await captioned(S, "Morning coffee", tomorrowAt(9), "Coffee first, then everything else.");
    asked.length = 0;
    const r = await chat(S, "rewrite the caption for tomorrow's 10 PM post, the traffic podcasts one. The video is actually a skit about a link in bio page");
    expect(r.text).not.toMatch(/found none|with no caption/);
    expect(r.task?.status).toBe("awaiting_approval");
    expect(r.text).toContain("I found 1 post");
    const t = await db.agentTask.findUniqueOrThrow({ where: { id: r.task.id } });
    const rows = await db.agentOperationChange.findMany({ where: { operationId: t.operationId, status: "pending", field: "caption" } });
    expect(rows.map((x: any) => x.postId)).toEqual([night.id]);
    expect(rows[0].before).toBe("One page keeps the momentum going for podcasts. Link in bio.");
    expect(rows[0].after).toBe("A skit about one link page.");
    expect(asked.length).toBe(1);
    expect(asked[0]).toContain("What the creator says about this video: The video is actually a skit about a link in bio page");
    expect(asked[0]).toContain("The caption it has now, to rewrite: One page keeps the momentum going for podcasts.");
    // Nothing is saved before the yes.
    const ig = await db.postTarget.findFirstOrThrow({ where: { postId: night.id } });
    expect(ig.caption).toBe("One page keeps the momentum going for podcasts. Link in bio.");
  }, 90_000);

  test("'part 1, part 2 in the title' counts the two titled posts, not a caption that mentions Part 1", async () => {
    const S = await seedR1598(db, encrypt);
    await db.agentSettings.update({ where: { ownerId: S.user.id }, data: { permissions: JSON.stringify({ accounts: [...S.allowed, S.acc.ytSeries.id], editCaptions: true, manageSchedules: true }) } });
    await captioned(S, "Behind the stall", tomorrowAt(12), "If you missed Part 1, start there.");
    const inTitle = await chat(S, "show my scheduled posts with part 1, part 2 in the title");
    expect(inTitle.text).toContain("I found 2 posts");
    const anywhere = await chat(S, "show my scheduled posts with part 1, part 2");
    expect(anywhere.text).toContain("I found 3 posts");
  }, 90_000);
});
