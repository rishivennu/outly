/**
 * R1598: the four live turns about a 10-part series replayed through engine.sendMessage on a seeded workspace
 * (tests/fixtures/round-1598-seed.ts): captions asked with typos, an Instagram series with no linked account, posts
 * named by their part, and a lone "part 2" that must never become an account question.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";
import { seedR1598, type Seed1598 } from "./fixtures/round-1598-seed";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[] }) => ({ core: input.text, items: input.platforms.map((p) => ({ platform: p, caption: `Street food at night, written for ${p}.`, description: `Street food at night, written for ${p}.`, title: "Night market", hashtags: "#streetfood", note: "" })), source: "ai" }),
}));

let db: any, encrypt: any, engine: any, router: any;
beforeAll(async () => {
  (globalThis as any).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  router = await import("../lib/agent/router/route");
});
afterAll(async () => {
  router.setRouterModel(null);
  await db.$disconnect();
});

const T1 = "scheduled posts so in the attached accounts there was no captions for schduled post so wirte captions for them and fix";
const T2 = "write captions for my scheduled Instagram reels. scheduled posts";
const T3 = "there ae smoe posr with part 1 ,part2 so rewite them";
const T4 = "part 2";
const OPS_UNSURE = /couldn't tell/i;

type Reply = { text: string; task: any; run: any };
async function chat(S: Seed1598, turns: string[], pick?: string[], at: { conv: string | null } = { conv: null }): Promise<Reply[]> {
  let conv: string | null = at.conv;
  const out: Reply[] = [];
  for (const text of turns) {
    const r = await engine.sendMessage(S.session, conv, { text, clientKey: `k-${Math.random()}`, ...(pick ? { accountIds: pick } : {}) }, { budgetMs: 20_000 });
    conv ??= (await db.agentMessage.findUniqueOrThrow({ where: { id: r.message.id } })).conversationId;
    out.push({ text: r.reply?.text ?? "", task: r.task, run: r.run });
  }
  at.conv = conv;
  return out;
}
const grant = (S: Seed1598, ids: string[]) => db.agentSettings.update({ where: { ownerId: S.user.id }, data: { permissions: JSON.stringify({ accounts: ids, editCaptions: true, manageSchedules: true }) } });
const changesOf = async (taskId: string) => {
  const t = await db.agentTask.findUniqueOrThrow({ where: { id: taskId } });
  return t.operationId ? db.agentOperationChange.findMany({ where: { operationId: t.operationId }, orderBy: { id: "asc" } }) : [];
};
/** Every @handle in a reply is one the creator typed, the chat is set to, or a series post really goes to. */
function handlesOk(S: Seed1598, replies: string[], typed: string[] = [], pick: string[] = []) {
  const ok = new Set(["cafetube", ...typed]);
  for (const id of pick) for (const a of Object.values(S.acc) as any[]) if (a.id === id) ok.add(a.username);
  for (const r of replies) for (const m of r.matchAll(/@([\w.-]+)/g)) expect(ok.has(m[1]!)).toBe(true);
  const never = /cafe_daily|cafe_bts|cafe_food|cafe_old|cafetube_shorts|cafe_live|fbpage|cornerfinds|ann ?q|annqexample|cafe_on_x/i;
  for (const r of replies) expect(never.test(r)).toBe(false);
}

describe("R1598 four live turns", () => {
  test("no chat pick: captions are asked, the unlinked series is said, parts are found, 'part 2' is a post", async () => {
    router.setRouterModel({ complete: async () => null });
    const S = await seedR1598(db, encrypt);
    const [r1, r2, r3, r4] = await chat(S, [T1, T2, T3, T4]);
    // Bug 1: typed fast, still "write the missing captions on scheduled posts".
    expect(r1!.text).not.toMatch(OPS_UNSURE);
    expect(r1!.task?.action).toBe("generate_captions");
    expect(r1!.text).toContain("I found 10 posts");
    // Bug 2: never "found none" when rows are held back; the unlinked Instagram copies are named as such.
    for (const r of [r1, r2]) {
      expect(r!.text).not.toMatch(/found none/);
      expect(r!.text).toMatch(/Instagram destinations? that (?:isn't|aren't) linked to any connected account/);
    }
    expect(r1!.text).toContain("@cafetube (YouTube)");
    // Bug 3: posts named by their part are found, no ids asked for.
    expect(r3!.task?.action).toBe("generate_captions");
    expect(r3!.text).toContain("I found 2 posts");
    expect(r3!.text).not.toMatch(/\bids?\b|which posts/i);
    // Bug 4: "part 2" is the post titled Part 2, never an account.
    expect(r4!.text).toContain("I found 1 post");
    expect(r4!.text).toContain('"Part 2"');
    expect(r4!.text).not.toMatch(/which account|couldn't find|closest/i);
    handlesOk(S, [r1!.text, r2!.text, r3!.text, r4!.text]);
  }, 90_000);

  test("chat set to the two allowed accounts: the series outside them is counted and said, never 'found none'", async () => {
    router.setRouterModel({ complete: async () => null });
    const S = await seedR1598(db, encrypt);
    const [, r2, r3] = await chat(S, [T1, T2, T3], S.allowed);
    expect(r2!.text).not.toMatch(/found none/);
    expect(r2!.text).toContain("I found 10 posts");
    expect(r2!.text).toContain("none of them go to the accounts this chat is set to (@cafe_reels, @cafe_vlogs)");
    expect(r2!.text).toMatch(/isn't linked|aren't linked/);
    // The YouTube copies are on an account the agent may not use: granting, not picking, includes them.
    expect(r3!.text).toContain("@cafetube (YouTube), which the agent isn't allowed to use yet");
    handlesOk(S, [r2!.text, r3!.text], [], S.allowed);
  }, 90_000);

  test("a router model that turns 'part 2' into account names is overruled: no handle nobody typed", async () => {
    router.setRouterModel({ complete: async ({ message }: { message: string }) => (message === T4 ? { objective: "update_captions", kind: "followup", accounts: ["annqexample", "cornerfinds", "cafe_on_x", "cafetube_shorts"], confidence: 0.7 } : null) });
    const S = await seedR1598(db, encrypt);
    const replies = await chat(S, [T3, T4]);
    expect(replies[1]!.text).not.toMatch(/couldn't find|which account|closest/i);
    handlesOk(S, replies.map((r) => r.text));
  }, 90_000);

  test("granted and watched: the rewrite is a preview with Part N of 10 first and a pointer to the next part", async () => {
    router.setRouterModel({ complete: async () => null });
    const S = await seedR1598(db, encrypt, { analysed: true });
    await grant(S, [...S.allowed, S.acc.ytSeries.id]);
    const at = { conv: null as string | null };
    const [r3] = await chat(S, [T3], undefined, at);
    expect(r3!.task?.status).toBe("awaiting_approval");
    expect(r3!.text).toContain("I found 2 posts");
    const rows = (await changesOf(r3!.task.id)).filter((c: any) => c.status === "pending" && c.field === "description");
    expect(rows.length).toBe(2);
    const p1 = rows.find((c: any) => c.after.startsWith("Part 1 of 10"));
    expect(p1?.after).toContain("Part 2 is next.");
    // "part 2" narrows the same preview to the post titled Part 2.
    const [r4] = await chat(S, [T4], undefined, at);
    expect(r4!.task?.id).toBe(r3!.task.id);
    expect(r4!.text).toContain("I found 1 post");
    const after = (await changesOf(r4!.task.id)).filter((c: any) => c.status === "pending" && c.field === "description");
    expect(after.length).toBe(1);
    expect(after[0].after.startsWith("Part 2 of 10\n\n")).toBe(true);
    expect(after[0].after).toContain("Part 3 is next.");
  }, 90_000);

  test("granted but never watched: the agent watches the videos first (a run of analyze steps), no filler caption", async () => {
    router.setRouterModel({ complete: async () => null });
    const S = await seedR1598(db, encrypt);
    await grant(S, [...S.allowed, S.acc.ytSeries.id]);
    const [r3, again] = await chat(S, [T3, T3]);
    expect(r3!.text).toContain("I haven't watched these 2 videos yet");
    expect(r3!.run).toBeTruthy();
    const steps = await db.agentStep.findMany({ where: { runId: r3!.run.id }, orderBy: { idx: "asc" } });
    expect(steps.map((s: any) => s.tool)).toEqual(["analyze_uploaded_video", "analyze_uploaded_video"]);
    expect(new Set(steps.map((s: any) => JSON.parse(s.input).mediaId))).toEqual(new Set([S.series[0]!.media.id, S.series[1]!.media.id]));
    // Asked again while watching: the same run, not a second one.
    expect(again!.run?.id).toBe(r3!.run.id);
    const written = (await changesOf(r3!.task.id)).filter((c: any) => c.status === "pending");
    expect(written.length).toBe(0);
  }, 90_000);
});

describe("R1598 live check 10:34 UTC", () => {
  test("(a)(d) a list by part leads with the matching posts and where they are, never 'found none'", async () => {
    router.setRouterModel({ complete: async () => null });
    const S = await seedR1598(db, encrypt);
    const [r] = await chat(S, ["show my scheduled posts with part 1, part 2 in the title"]);
    expect(r!.text).not.toMatch(/found none/);
    expect(r!.text).toMatch(/^2 posts match \(scheduled posts · matching "Part 1, 2 in the title"\), but they are on @cafetube \(YouTube\), which the agent isn't allowed to use yet/);
    expect(r!.text).not.toMatch(/more posts are on accounts/);
  }, 60_000);

  test("(c) a lone 'part 2' in a fresh chat lists the post titled Part 02, never an account question", async () => {
    router.setRouterModel({ complete: async () => ({ objective: "retrieve_posts", kind: "followup", accounts: ["cafetube_shorts", "cafe_live"], confidence: 0.6 }) });
    const S = await seedR1598(db, encrypt);
    await grant(S, [...S.allowed, S.acc.ytSeries.id]);
    const [r] = await chat(S, [T4]);
    expect(r!.text).not.toMatch(/which account|couldn't find/i);
    expect(r!.text).toContain("I found 1 post");
    handlesOk(S, [r!.text]);
  }, 60_000);

  test("(c) 'part 2' answering a held account question matches the post titled Part 02, not the held account", async () => {
    router.setRouterModel({ complete: async () => null });
    const S = await seedR1598(db, encrypt, { analysed: true });
    await grant(S, [...S.allowed, S.acc.ytSeries.id]);
    const [, held, r] = await chat(S, ["show my drafts", "rewrite captions on cafetube_short", T4]);
    expect(held!.text).toContain("I need permission to edit captions on @cafetube_shorts");
    expect(r!.text).not.toMatch(/which account|couldn't find|cafetube_shorts/i);
    expect(r!.task?.action).toBe("generate_captions");
    expect(r!.text).toContain("I found 1 post");
    expect(r!.text).toContain('matching "Part 2"');
    // Its YouTube copy is written; its Instagram copy has no linked account and is said as such.
    expect(r!.text).toContain("1 post also has an Instagram destination that isn't linked to any connected account, so that copy stays as it is.");
    const rows = (await changesOf(r!.task.id)).filter((c: any) => c.status === "pending" && c.field === "description");
    expect(rows.length).toBe(1);
    expect(rows.every((c: any) => c.after.startsWith("Part 2 of 10"))).toBe(true);
  }, 60_000);
});
