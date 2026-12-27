/**
 * R1598 round 3, seen live after the deploy: "rewrite the caption for today's 10 PM post" looked only for posts with no
 * caption and found none. A rewrite replaces the captions there are, the time and the creator's words about the video
 * narrow and inform it, "in the title" looks at titles only, and a display name never gets an "@".
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";
import { avoidOf, EMPTY, parseTurn } from "../lib/agent/intent-core";
import { normalizeTypos, routeRules, typedAccount } from "../lib/agent/router/router-core";
import { emptyTaskState } from "../lib/agent/contract";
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

async function chat(S: Seed1598, text: string, at: { conv: string | null } = { conv: null }) {
  const r = await engine.sendMessage(S.session, at.conv, { text, clientKey: `k-${Math.random()}` }, { budgetMs: 20_000 });
  at.conv ??= (await db.agentMessage.findUniqueOrThrow({ where: { id: r.message.id } })).conversationId;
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
    expect(asked[0]).toContain("Write the caption from this: The video is actually a skit about a link in bio page");
    // Round 4: told what the video really is, the old caption is not a source at all.
    expect(asked[0]).not.toContain("momentum");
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

const NOTE = "The video is a skit about a link in bio page: Max's bio is a phone book. One page at example.com/@yourname holds up to 20 buttons and five themes. No traffic or podcast words.";
const STORY = "stop scattered traffic, here's why. organizing high views into one page keeps momentum. send this to a friend who handles big traffic.";

describe("R1598 round 4: the note leads", () => {
  test("the whole note is read, its 'no X words' become words to avoid, and a link's @ is never an account", () => {
    const t = turn(`rewrite the caption for today's 10 PM post. ${NOTE}`);
    expect(t.entities.note).toBe(NOTE);
    expect(t.entities.accountNames ?? null).toBe(null);
    expect(avoidOf(NOTE)).toEqual(["traffic", "podcast"]);
    expect(avoidOf("the reel shows a cafe. Don't mention prices or discounts. Avoid the word cheap.")).toEqual(["prices", "discounts", "cheap"]);
    const f = turn(`the video is a skit: ${NOTE.slice(20)}`);
    expect(f.kind).toBe("patch");
    expect(f.patch.note.startsWith("the video is a skit:")).toBe(true);
    expect(f.patch.accountNames).toBeUndefined();
    expect(normalizeTypos("see example.com/@yourname")).toContain("example.com/@yourname");
  });

  test("a rewrite with a note: the note first, no old caption, story or title; a follow-up note re-writes the same preview", async () => {
    const S = await seedR1598(db, encrypt);
    const night = await captioned(S, "Traffic: 1 page keeps momentum for podcasts", tomorrowAt(22), "Stop scattered traffic. One page keeps momentum.");
    await db.post.update({ where: { id: night.id }, data: { story: STORY } });
    await db.postTarget.updateMany({ where: { postId: night.id }, data: { hashtags: "#traffic #podcast" } });
    asked.length = 0;
    const at = { conv: null as string | null };
    const r = await chat(S, `rewrite the caption for tomorrow's 10 PM post. The video is actually a skit about a link in bio page`, at);
    expect(r.task?.status).toBe("awaiting_approval");
    expect(asked.length).toBe(1);
    for (const old of ["momentum", "scattered", "Traffic:", "big traffic"]) expect(asked[0]).not.toContain(old);
    expect(asked[0].startsWith("What this video really is")).toBe(true);
    const op1 = (await db.agentTask.findUniqueOrThrow({ where: { id: r.task.id } })).operationId;
    const view1 = await db.agentOperation.findUniqueOrThrow({ where: { id: op1 } });
    expect(JSON.parse(view1.scope).rewrite).toBe("all");

    asked.length = 0;
    const f = await chat(S, `the video is a skit: ${NOTE.slice(20)}`, at);
    expect(f.text).not.toMatch(/Which account|found none|with no caption/);
    expect(f.task?.id).toBe(r.task.id);
    expect(f.task?.status).toBe("awaiting_approval");
    expect(asked.length).toBe(1);
    expect(asked[0]).toContain("Max's bio is a phone book");
    expect(asked[0]).toContain("The creator asked that these words are not used: traffic, podcast.");
    expect(asked[0]).not.toContain("scattered");
    const t = await db.agentTask.findUniqueOrThrow({ where: { id: r.task.id } });
    expect(JSON.parse(t.entities).rewrite).toBe(true);
    const rows = await db.agentOperationChange.findMany({ where: { operationId: t.operationId, status: "pending" } });
    expect([...new Set(rows.map((x: any) => x.postId))]).toEqual([night.id]);
    expect(rows.map((x: any) => x.field).sort()).toEqual(["caption", "hashtags"]); // Instagram has no title field
    const bulk = await import("../lib/agent/bulk");
    const v = await bulk.operationView(S.user.id, t.operationId);
    expect(v?.unchanged).toEqual(["Scheduled times", "Destinations", "Media"]);
  }, 120_000);

  test("a word the creator asked to avoid is flagged, never saved", async () => {
    const S = await seedR1598(db, encrypt);
    const night = await captioned(S, "Morning", tomorrowAt(22), "Old words here.");
    asked.length = 0;
    const r = await chat(S, "rewrite the caption for tomorrow's 10 PM post. The video is a skit about a link page. Don't mention skit.");
    const t = await db.agentTask.findUniqueOrThrow({ where: { id: r.task.id } });
    const rows = await db.agentOperationChange.findMany({ where: { operationId: t.operationId, postId: night.id, field: "caption" } });
    expect(rows[0].status).toBe("flagged");
    expect(rows[0].reason).toContain('"skit"');
  }, 90_000);
});

describe("R1598 round 4: answers to a held account question", () => {
  const ROWS = [
    { id: "a1", platform: "instagram", username: "cafe_reels", displayName: null, status: "connected" },
    { id: "a2", platform: "instagram", username: "cafe_reels_2", displayName: null, status: "connected" },
  ] as any[];
  const cand = (id: string, handle: string) => ({ id, platform: "instagram", handle, state: "ready" }) as any;
  test("'both' keeps the held rewrite, its time and its note, with every account offered", () => {
    const exec = { ...EMPTY, action: "generate_captions", rewrite: true, note: "The video is a skit", range: { from: "2026-12-27T16:00:00.000Z", to: "2026-12-27T17:00:00.000Z", label: "today 10 PM" }, statuses: ["scheduled", "draft"] };
    const state = { ...emptyTaskState(O.now), objective: "generate_missing_captions", exec, resolved: { status: "ambiguous", accounts: [], candidates: [cand("a1", "@cafe_reels"), cand("a2", "@cafe_reels_2")] } } as any;
    const d = routeRules({ text: "both", ctx: { open: null, lastOp: null, lastList: null }, state, rows: ROWS, o: O }).plan?.decision as any;
    expect(d.do).toBe("start");
    expect(d.entities.rewrite).toBe(true);
    expect(d.entities.note).toBe("The video is a skit");
    expect(d.entities.range.label).toBe("today 10 PM");
    expect(d.entities.accountNames).toEqual(["cafe_reels", "cafe_reels_2"]);
  });
  test("an @ inside a web address is never a typed account", () => {
    expect(typedAccount("yourname", "one page at example.com/@yourname")).toBe(false);
    expect(typedAccount("example.com", "one page at example.com/@yourname")).toBe(false);
    expect(typedAccount("cafe_reels", "on @cafe_reels")).toBe(true);
  });
});
