/**
 * R1410 Outlly Agent schema: the keys that stop duplicates really are unique, and deleting an account takes
 * every agent row with it (each agent table has a User relation with onDelete Cascade, so lib/account.ts needs
 * no extra deleteMany).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "../lib/db";

let n = 0;
/** Prisma hands back a thenable, not a Promise, so await it by hand: true when the write was refused. */
const refused = async (write: PromiseLike<unknown>) => {
  try {
    await write;
    return false;
  } catch {
    return true;
  }
};
const user = () => db.user.create({ data: { name: `Agent ${++n}`, email: `r1410-${n}-${Date.now()}-${Math.random()}@test.dev`, passwordHash: "x" } });

describe("agent tables", () => {
  test("a double send starts one run, one step and one message", async () => {
    const u = await user();
    const run = await db.agentRun.create({ data: { ownerId: u.id, clientKey: "k1", instruction: "post this" } });
    expect(await refused(db.agentRun.create({ data: { ownerId: u.id, clientKey: "k1", instruction: "post this" } }))).toBe(true);
    const other = await user();
    await db.agentRun.create({ data: { ownerId: other.id, clientKey: "k1", instruction: "post this" } });

    await db.agentStep.create({ data: { runId: run.id, ownerId: u.id, idx: 0, key: "draft", tool: "create_post_draft", title: "Draft", idemKey: `${run.id}:draft` } });
    expect(await refused(db.agentStep.create({ data: { runId: run.id, ownerId: u.id, idx: 1, key: "draft", tool: "create_post_draft", title: "Draft", idemKey: `${run.id}:draft2` } }))).toBe(true);
    expect(await refused(db.agentStep.create({ data: { runId: run.id, ownerId: u.id, idx: 1, key: "draft3", tool: "create_post_draft", title: "Draft", idemKey: `${run.id}:draft` } }))).toBe(true);

    const c = await db.agentConversation.create({ data: { ownerId: u.id } });
    await db.agentMessage.create({ data: { conversationId: c.id, ownerId: u.id, role: "user", text: "hi", clientKey: "m1" } });
    expect(await refused(db.agentMessage.create({ data: { conversationId: c.id, ownerId: u.id, role: "user", text: "hi", clientKey: "m1" } }))).toBe(true);
  });

  test("a comment is tracked once per owner, with the incoming text and author columns", async () => {
    const u = await user();
    const row = { ownerId: u.id, accountId: "acc", platform: "instagram", kind: "comment", itemId: "c-1" };
    const item = await db.agentInboxItem.create({ data: { ...row, incoming: "v1.enc", author: "someone" } });
    expect(item.status).toBe("new");
    expect(item.incoming).toBe("v1.enc");
    expect(await refused(db.agentInboxItem.create({ data: row }))).toBe(true);
    await db.agentInboxItem.create({ data: { ...row, kind: "dm" } });
  });

  test("one settings row per owner", async () => {
    const u = await user();
    const s = await db.agentSettings.create({ data: { ownerId: u.id } });
    expect(s.replyMode).toBe("suggest");
    expect(await refused(db.agentSettings.create({ data: { ownerId: u.id } }))).toBe(true);
  });

  test("deleting the account deletes every agent row", async () => {
    const u = await user();
    const run = await db.agentRun.create({ data: { ownerId: u.id, instruction: "x" } });
    await db.agentStep.create({ data: { runId: run.id, ownerId: u.id, idx: 0, key: "a", tool: "generate_caption", title: "A", idemKey: `${run.id}:a` } });
    await db.agentApproval.create({ data: { ownerId: u.id, runId: run.id, kind: "publish", summary: "s", payload: "{}", actionHash: "h" } });
    await db.agentInboxItem.create({ data: { ownerId: u.id, accountId: "acc", platform: "youtube", kind: "comment", itemId: "c-9" } });
    await db.agentEvent.create({ data: { ownerId: u.id, type: "run_created", summary: "Run created" } });
    await db.agentKnowledge.create({ data: { ownerId: u.id, kind: "faq", title: "Hours", body: "9 to 5" } });
    await db.agentSettings.create({ data: { ownerId: u.id } });
    const c = await db.agentConversation.create({ data: { ownerId: u.id } });
    await db.agentMessage.create({ data: { conversationId: c.id, ownerId: u.id, role: "user", text: "hi" } });

    await db.user.delete({ where: { id: u.id } });
    const where = { ownerId: u.id };
    const left = await Promise.all([
      db.agentRun.count({ where }),
      db.agentStep.count({ where }),
      db.agentApproval.count({ where }),
      db.agentInboxItem.count({ where }),
      db.agentEvent.count({ where }),
      db.agentKnowledge.count({ where }),
      db.agentSettings.count({ where }),
      db.agentConversation.count({ where }),
      db.agentMessage.count({ where }),
    ]);
    expect(left).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

test("both schema files carry the same agent models and plan columns default to off", () => {
  const read = (f: string) => readFileSync(join(import.meta.dir, "..", "prisma", f), "utf8").replace(/\r\n/g, "\n");
  const block = (s: string) => s.slice(s.indexOf("model AgentSettings {"), s.indexOf("model AgentEvent {") + 900);
  const a = read("schema.prisma");
  const b = read("schema.template.prisma");
  expect(block(a)).toBe(block(b));
  for (const s of [a, b]) {
    expect(s).toMatch(/agentRuns\s+Int\s+@default\(0\)/);
    expect(s).toMatch(/agentReplies\s+Int\s+@default\(0\)/);
    expect(s).toMatch(/analysis\s+String\?/);
  }
});
