/**
 * R1624 against the throwaway database: ?account= in Messages and Comments reads only the asked accounts (two Instagram
 * accounts are never mixed, nobody reads past what they may see), and a reply written for another account is refused
 * before anything is sent. The platform is a fake fetch; every call to it is written down.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
const g = globalThis as unknown as { __r1624InboxUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1624InboxUser !== undefined ? g.__r1624InboxUser : realGetCurrentUser()) }));

const stamp = Date.now().toString(36);
const acct: Record<string, string> = {};
const thread: Record<string, string> = {};
const target: Record<string, string> = {};
let db: typeof import("../lib/db").db;
let owner: string;
let other: string;
let messages: typeof import("../app/api/messages/route");
let oneThread: typeof import("../app/api/messages/[id]/route");
let inbox: typeof import("../app/api/inbox/route");
let reply: typeof import("../app/api/inbox/reply/route");

const realFetch = globalThis.fetch;
let calls: string[] = [];
const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
  const headers = new Headers(init?.headers);
  calls.push(`${init?.method ?? "GET"} ${url} ${headers.get("authorization") ?? ""} ${String(init?.body ?? "")}`);
  const media = /media-(ig1|ig2)-[a-z0-9]+\/comments/.exec(url)?.[1];
  const body = init?.method === "POST" ? { id: `sent-${stamp}`, message_id: `sent-${stamp}`, recipient_id: "fan" } : media ? { data: [{ id: `c-${media}`, text: `Hello ${media}`, username: "a_fan", timestamp: new Date().toISOString() }] } : { data: [] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  const { encrypt } = await import("../lib/crypto");
  messages = await import("../app/api/messages/route");
  oneThread = await import("../app/api/messages/[id]/route");
  inbox = await import("../app/api/inbox/route");
  reply = await import("../app/api/inbox/reply/route");
  owner = (await db.user.create({ data: { name: "In", email: `in-${stamp}@test.dev`, passwordHash: "x" } })).id;
  other = (await db.user.create({ data: { name: "Else", email: `in-else-${stamp}@test.dev`, passwordHash: "x" } })).id;
  for (const [k, userId] of [["ig1", owner], ["ig2", owner], ["theirs", other]] as const) {
    acct[k] = (await db.socialAccount.create({ data: { userId, platform: "instagram", platformUserId: `${k}-${stamp}`, username: k, accessToken: encrypt(`tok-${k}`), status: "connected" } })).id;
    const at = new Date(Date.now() - 60_000);
    thread[k] = (await db.dmThread.create({ data: { userId, accountId: acct[k], platform: "instagram", participantId: `fan-${k}`, participantName: `Fan of ${k}`, lastMessageAt: at, lastInboundAt: at, unread: 1 } })).id;
    const post = await db.post.create({ data: { userId, status: "published", title: `Post ${k}` } });
    target[k] = (await db.postTarget.create({ data: { postId: post.id, platform: "instagram", socialAccountId: acct[k], platformStatus: "published", platformPostId: `media-${k}-${stamp}`, publishedAt: new Date() } })).id;
  }
}, 60_000);
beforeEach(() => {
  calls = [];
  globalThis.fetch = fake;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  delete g.__r1624InboxUser;
});

const as = async (id: string, scope: string[] | null = null) => {
  const u = await db.user.findUniqueOrThrow({ where: { id } });
  g.__r1624InboxUser = { ...u, joinedAt: u.createdAt, role: scope ? "manager" : "owner", scope, actor: null };
};
const req = (path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method: body ? "POST" : "GET", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const read = async (r: Response) => {
  expect(r.status).toBe(200);
  return r.json();
};
const dms = (q = "") => messages.GET(req(`/api/messages${q}`), { params: {} } as never).then(read) as Promise<{ threads: { id: string }[]; counts: { needs: Record<string, number>; unread: Record<string, number> }; profiles: { id: string }[] }>;
const comments = (q = "") => inbox.GET(req(`/api/inbox${q}`), { params: {} } as never).then(read) as Promise<{ comments: { id: string; accountId: string }[]; accounts: { id: string }[] }>;
const listed = (r: { threads: { id: string }[] }) => r.threads.map((t) => t.id).sort();
const slots = () => db.featureUse.count({ where: { userId: owner, feature: "reply" } });

describe("GET /api/messages?account=", () => {
  test("two Instagram accounts: only the asked one's conversations, while the counts cover both", async () => {
    await as(owner);
    const r = await dms(`?account=${acct.ig1}`);
    expect(listed(r)).toEqual([thread.ig1!]);
    expect(r.counts.needs).toEqual({ [acct.ig1!]: 1, [acct.ig2!]: 1 });
    expect(r.counts.unread).toEqual({ [acct.ig1!]: 1, [acct.ig2!]: 1 });
    expect(listed(await dms(`?account=${acct.ig1},${acct.ig2}`))).toEqual([thread.ig1!, thread.ig2!].sort());
    expect(listed(await dms("?platform=instagram"))).toEqual([thread.ig1!, thread.ig2!].sort());
    expect(JSON.stringify(r)).not.toContain("accessToken");
    expect(calls).toEqual([]);
  });

  test("someone else's account id gives nothing of theirs, alone or beside an own one", async () => {
    await as(owner);
    const alone = await dms(`?account=${acct.theirs}`);
    expect(alone.threads).toEqual([]);
    expect(JSON.stringify(alone)).not.toContain(acct.theirs!);
    expect(listed(await dms(`?account=${acct.theirs},${acct.ig2}`))).toEqual([thread.ig2!]);
  });

  test("a member limited to one account cannot widen: not in the list, the counts or the profiles", async () => {
    await as(owner, [acct.ig1!]);
    const r = await dms(`?account=${acct.ig2}`);
    expect(r.threads).toEqual([]);
    expect(r.counts.needs).toEqual({ [acct.ig1!]: 1 });
    expect(r.profiles.map((p) => p.id)).toEqual([acct.ig1!]);
    expect(listed(await dms(`?account=${acct.ig1},${acct.ig2}`))).toEqual([thread.ig1!]);
    expect(listed(await dms())).toEqual([thread.ig1!]);
  });
});

describe("GET /api/inbox?account=", () => {
  test("asks the platform with that account's sign-in only, and still names both accounts", async () => {
    await as(owner);
    const r = await comments(`?account=${acct.ig1}`);
    expect(r.comments.map((c) => [c.id, c.accountId])).toEqual([["c-ig1", acct.ig1!]]);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((c) => /tok-ig2|media-ig2/.test(c))).toEqual([]);
    expect(r.accounts.map((a) => a.id).sort()).toEqual([acct.ig1!, acct.ig2!].sort());
    const all = await comments();
    expect(all.comments.map((c) => c.id).sort()).toEqual(["c-ig1", "c-ig2"]);
  });

  test("someone else's account, or one a limited member may not see: nothing is read", async () => {
    await as(owner);
    const theirs = await comments(`?account=${acct.theirs}`);
    expect(theirs.comments).toEqual([]);
    expect(JSON.stringify(theirs)).not.toContain(acct.theirs!);
    await as(owner, [acct.ig1!]);
    const r = await comments(`?account=${acct.ig2}`);
    expect(r.comments).toEqual([]);
    expect(r.accounts.map((a) => a.id)).toEqual([acct.ig1!]);
    expect(calls).toEqual([]);
  });
});

describe("a reply written for another account", () => {
  const dm = (accountId?: string) => oneThread.POST(req(`/api/messages/${thread.ig1}`, { text: "Hi there", ...(accountId ? { accountId } : {}) }), { params: { id: thread.ig1 } } as never);
  const answer = (accountId?: string) => reply.POST(req("/api/inbox/reply", { targetId: target.ig1, commentId: "c-ig1", text: "Thank you", ...(accountId ? { accountId } : {}) }), { params: {} } as never);

  test("message: 409, nothing sent or stored, and the weekly reply is given back", async () => {
    await as(owner);
    for (const wrong of [acct.ig2!, acct.theirs!]) {
      const r = await dm(wrong);
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe("WRONG_ACCOUNT");
    }
    expect(calls).toEqual([]);
    expect(await db.dmMessage.count({ where: { threadId: thread.ig1 } })).toBe(0);
    expect(await slots()).toBe(0);
  });

  test("comment: 409 before the platform is asked, and the weekly reply is given back", async () => {
    await as(owner);
    for (const wrong of [acct.ig2!, acct.theirs!]) {
      const r = await answer(wrong);
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe("WRONG_ACCOUNT");
    }
    expect(calls).toEqual([]);
    expect(await slots()).toBe(0);
  });

  test("the right account goes out with its own sign-in and uses one reply; an older client without the field still works", async () => {
    await as(owner);
    expect((await answer(acct.ig1)).status).toBe(201);
    const sent = calls.filter((c) => c.startsWith("POST"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("tok-ig1");
    expect(await slots()).toBe(1);
    expect((await answer()).status).toBe(201);
    expect(await slots()).toBe(2);
  });
});
