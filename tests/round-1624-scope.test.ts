/**
 * R1624 against the throwaway database: which accounts a picked list really reads (only the studio's own, never
 * someone else's), and putting a Home item away (it stays away, only for this trouble, only for this person).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";

const jar: Record<string, string> = {};
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar[k] ? { name: k, value: jar[k] } : undefined), getAll: () => [], has: (k: string) => !!jar[k], set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));
const g = globalThis as unknown as { __r1624User?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1624User !== undefined ? g.__r1624User : realGetCurrentUser()) }));

const stamp = Date.now().toString(36);
const ids: Record<string, string> = {};
let db: typeof import("../lib/db").db;
let encrypt: (s: string) => string;
let profiles: typeof import("../lib/profiles");
let owner: string;
let other: string;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  profiles = await import("../lib/profiles");
  owner = (await db.user.create({ data: { name: "Bar", email: `bar-${stamp}@test.dev`, passwordHash: "x", timezone: "UTC" } })).id;
  other = (await db.user.create({ data: { name: "Else", email: `else-${stamp}@test.dev`, passwordHash: "x", timezone: "UTC" } })).id;
  for (const [k, platform, userId, status] of [
    ["ig1", "instagram", owner, "connected"],
    ["ig2", "instagram", owner, "connected"],
    ["yt", "youtube", owner, "connected"],
    ["x", "x", owner, "needs_reconnect"],
    ["theirs", "instagram", other, "connected"],
  ] as const)
    ids[k] = (await db.socialAccount.create({ data: { userId, platform, platformUserId: `${k}-${stamp}`, username: k, accessToken: encrypt(`tok-${k}`), status } })).id;
}, 60_000);
afterAll(() => {
  delete g.__r1624User;
  delete jar.ol_acct;
});

describe("R1624 the accounts a picked list reads", () => {
  const me = (scope: string[] | null = null) => ({ id: owner, scope });

  test("two accounts of one platform, by id: exactly those two", async () => {
    expect(await profiles.analyticsScope(me(), `${ids.ig1},${ids.ig2}`)).toEqual([ids.ig1, ids.ig2]);
    expect(await profiles.analyticsScope(me(), ids.ig2)).toEqual([ids.ig2]);
  });

  test("someone else's id is dropped from a list, and alone it never widens or leaks", async () => {
    expect(await profiles.analyticsScope(me(), `${ids.theirs},${ids.yt}`)).toEqual([ids.yt]);
    // Alone it is no data, for a member and for the owner alike: never everybody's, never the Home pick.
    expect(await profiles.analyticsScope(me([ids.ig1]), ids.theirs)).toEqual([]);
    expect(await profiles.analyticsScope(me(), ids.theirs)).toEqual([]);
    jar.ol_acct = ids.ig1;
    expect(await profiles.analyticsScope(me(), "gone-account")).toEqual([]);
    expect(await profiles.analyticsScope(me(), "<not an id>")).toEqual([]);
    delete jar.ol_acct;
    expect(await profiles.analyticsScope(me([ids.ig1]), `${ids.yt},${ids.ig1}`)).toEqual([ids.ig1]);
  });

  test("All is every account the person may see, even with one picked on Home; no list keeps the Home pick", async () => {
    jar.ol_acct = ids.ig1;
    expect(await profiles.analyticsScope(me(), "all")).toBeNull();
    expect(await profiles.analyticsScope(me([ids.ig1, ids.yt]), "all")).toEqual([ids.ig1, ids.yt]);
    expect(await profiles.analyticsScope(me(), null)).toEqual([ids.ig1]);
    delete jar.ol_acct;
    expect(await profiles.analyticsScope(me(), null)).toBeNull();
  });
});

describe("R1624 putting a Needs attention item away", () => {
  type Item = { key: string; mark?: string };
  let dismiss: typeof import("../app/api/issues/dismiss/route");
  let issues: typeof import("../app/api/issues/route");
  const as = async (id: string) => (g.__r1624User = { ...(await db.user.findUniqueOrThrow({ where: { id } })), role: "owner", scope: null, actor: null });
  const req = (path: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, { method: body ? "POST" : "GET", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const list = async () => {
    const r = await issues.GET(req("/api/issues"), { params: {} } as never);
    expect(r.status).toBe(200);
    return (await r.json()).issues as Item[];
  };
  const put = async (keys: string[], undo?: boolean) => dismiss.POST(req("/api/issues/dismiss", { keys, ...(undo ? { undo } : {}) }), { params: {} } as never);

  beforeAll(async () => {
    dismiss = await import("../app/api/issues/dismiss/route");
    issues = await import("../app/api/issues/route");
  }, 60_000);

  test("a reconnect item goes away and stays away; Undo brings it back; nothing internal is sent", async () => {
    await as(owner);
    const key = `a:${ids.x}`;
    const before = await list();
    expect(before.map((i) => i.key)).toContain(key);
    expect(JSON.stringify(before)).not.toContain('"mark"');
    const r = await put([key]);
    expect(r.status).toBe(200);
    expect(((await r.json()).issues as Item[]).map((i) => i.key)).not.toContain(key);
    expect((await list()).map((i) => i.key)).not.toContain(key);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: ids.x } })).status).toBe("needs_reconnect");
    expect((await put([key], true)).status).toBe(200);
    expect((await list()).map((i) => i.key)).toContain(key);
  });

  test("it comes back when the account was reconnected and then signed out again", async () => {
    await as(owner);
    const key = `a:${ids.x}`;
    await put([key]);
    expect((await list()).map((i) => i.key)).not.toContain(key);
    await db.socialAccount.update({ where: { id: ids.x }, data: { accessToken: encrypt("a new sign-in") } });
    expect((await list()).map((i) => i.key)).toContain(key);
  });

  test("two put away at the same moment are both kept", async () => {
    const { patchUiPrefs, readUiPrefs } = await import("../lib/ui-prefs");
    const add = (id: string) => patchUiPrefs(owner, (p) => ({ ...p, hush: [...(p.hush ?? []), { owner: "elsewhere", key: `a:${id}`, mark: "missing_permissions" }] }));
    await Promise.all(["one", "two", "three"].map(add));
    const keys = ((await readUiPrefs(owner)).hush ?? []).filter((h) => h.owner === "elsewhere").map((h) => h.key).sort();
    expect(keys).toEqual(["a:one", "a:three", "a:two"]);
  });

  test("an account that is fine again is forgotten, so the same trouble shows the next time", async () => {
    await as(owner);
    const { readUiPrefs } = await import("../lib/ui-prefs");
    const key = `a:${ids.x}`;
    const kept = async () => ((await readUiPrefs(owner)).hush ?? []).some((h) => h.owner === owner && h.key === key);
    await put([key]);
    expect(await kept()).toBe(true);
    await db.socialAccount.update({ where: { id: ids.x }, data: { status: "connected" } });
    await list();
    expect(await kept()).toBe(false);
    await db.socialAccount.update({ where: { id: ids.x }, data: { status: "needs_reconnect" } });
    expect((await list()).map((i) => i.key)).toContain(key);
  });

  test("a key that is not on this person's list is not stored, and a broken one is refused", async () => {
    await as(other);
    expect((await put([`a:${ids.x}`])).status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { id: other } })).uiPrefs ?? "").not.toContain(ids.x);
    expect((await put(["a:../../etc"])).status).toBe(400);
    expect((await put([])).status).toBe(400);
  });
});
