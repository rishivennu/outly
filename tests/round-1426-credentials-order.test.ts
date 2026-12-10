/**
 * R1426 review S6: the connect form checks the plan before it talks to the platform. A creator with no room on their
 * plan is refused with no Bluesky sign-in and no Telegram call (so no session token is minted), a reconnect of an
 * account already on file still goes through, and the race-safe check inside saveConnectedAccount is still there.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realAdmin from "../lib/admin/auth";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
const g = globalThis as unknown as { __r1426oUser?: unknown };
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => g.__r1426oUser ?? null }));
mock.module("../lib/admin/auth", () => ({ ...realAdmin, getAdmin: async () => null }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let settings: typeof import("../lib/settings");
let registry: typeof import("../lib/social/registry");
let envMod: typeof import("../lib/env");
let accounts: typeof import("../lib/accounts");
let credRoute: typeof import("../app/api/accounts/[platform]/credentials/route");
const realFetch = globalThis.fetch;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  settings = await import("../lib/settings");
  registry = await import("../lib/social/registry");
  envMod = await import("../lib/env");
  accounts = await import("../lib/accounts");
  credRoute = await import("../app/api/accounts/[platform]/credentials/route");
  (envMod.env as { MOCK_SOCIAL_PUBLISHING: boolean }).MOCK_SOCIAL_PUBLISHING = false;
  await settings.saveConfig("platforms", { bluesky: { on: true }, telegram: { on: true } } as never);
  await registry.loadKeys();
}, 60_000);
afterEach(() => {
  globalThis.fetch = realFetch;
  delete g.__r1426oUser;
});
afterAll(async () => {
  await settings.saveConfig("platforms", { bluesky: { on: false }, telegram: { on: false } } as never);
  await registry.loadKeys();
});

const TOKEN = "123456789:ORDER-fake-token-for-tests_000000000";
const CHAT_ID = -1001234567890;
const BLUESKY = { identifier: "me.bsky.social", appPassword: "abcd-efgh-ijkl-mnop" };
const TELEGRAM = { botToken: TOKEN, chat: "@ordertest" };

/** Counts every outbound call; answers Telegram's three connect checks so a call that is let through succeeds. */
function spyFetch() {
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    const method = url.split("/").pop();
    const result =
      method === "getMe" ? { id: 123456789, is_bot: true, first_name: "Order bot", username: "order_test_bot" }
      : method === "getChat" ? { id: CHAT_ID, type: "channel", title: "Order test", username: "ordertest" }
      : method === "getChatMember" ? { status: "administrator", can_post_messages: true }
      : null;
    return new Response(JSON.stringify(result ? { ok: true, result } : { error: "NotFound" }), { status: result ? 200 : 404 });
  }) as typeof fetch;
  return urls;
}

let n = 0;
const tag = () => `${Date.now()}-${++n}`;
async function creator(plan: { name: string; platformLimit?: number; accountLimit?: number; xPostLimit?: number }, live: { platform: string; platformUserId?: string }[]) {
  const t = tag();
  const user = await db.user.create({ data: { name: `O${t}`, email: `r1426o-${t}@example.test`, passwordHash: "x" } });
  const p = await db.plan.create({ data: { slug: `r1426o-${t}`, priceMinor: 0, state: "hidden", ...plan } });
  await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 0, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000) } });
  for (const [i, a] of live.entries())
    await db.socialAccount.create({ data: { userId: user.id, platform: a.platform, platformUserId: a.platformUserId ?? `${a.platform}-${t}-${i}`, username: `u${i}`, accessToken: encrypt("tok"), status: "connected" } });
  g.__r1426oUser = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null };
  return user;
}
const connect = (platform: "bluesky" | "telegram", body: unknown) =>
  credRoute.POST(
    new NextRequest(`http://localhost/api/accounts/${platform}/credentials`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", "x-forwarded-for": `10.26.${Math.floor(++n / 250)}.${n % 250}` },
    }),
    { params: Promise.resolve({ platform }) } as never,
  );
const FREE = { name: "Free", platformLimit: 3, xPostLimit: -1 };
const THREE = [{ platform: "instagram" }, { platform: "youtube" }, { platform: "tiktok" }];

describe("R1426 S6: the plan is checked before any call to Bluesky or Telegram", () => {
  for (const platform of ["bluesky", "telegram"] as const)
    test(`Free with three platforms in use: ${platform} is refused and nothing leaves the server`, async () => {
      const user = await creator(FREE, THREE);
      const urls = spyFetch();
      const res = await connect(platform, platform === "bluesky" ? BLUESKY : TELEGRAM);
      expect(res.status).toBe(402);
      const body = await res.json();
      expect(body.code).toBe("PLAN_LIMIT");
      expect(body.feature).toBe("platforms");
      expect(body.error).toContain("connects up to 3 platforms");
      expect(urls).toEqual([]);
      expect(await db.socialAccount.count({ where: { userId: user.id, platform } })).toBe(0);
    });

  test("a plan whose account total is used up is refused before the platform is asked", async () => {
    await creator({ name: "Pro", accountLimit: 2 }, [{ platform: "instagram" }, { platform: "x" }]);
    const urls = spyFetch();
    const res = await connect("telegram", TELEGRAM);
    expect(res.status).toBe(402);
    expect((await res.json()).feature).toBe("accounts");
    expect(urls).toEqual([]);
  });

  test("a bad body on a full plan still costs no outbound call", async () => {
    await creator(FREE, THREE);
    const urls = spyFetch();
    const res = await connect("telegram", { botToken: "" });
    expect([400, 402]).toContain(res.status);
    expect(urls).toEqual([]);
  });

  test("room on the plan: the platform is asked and the account is saved", async () => {
    const user = await creator(FREE, [{ platform: "instagram" }, { platform: "youtube" }]);
    const urls = spyFetch();
    const res = await connect("telegram", TELEGRAM);
    expect(res.status).toBe(201);
    expect(urls.map((u) => u.split("/").pop())).toEqual(["getMe", "getChat", "getChatMember"]);
    expect(await db.socialAccount.count({ where: { userId: user.id, platform: "telegram", status: "connected" } })).toBe(1);
  });

  test("Free at its limit can still reconnect the Telegram channel it already has", async () => {
    const user = await creator(FREE, [{ platform: "instagram" }, { platform: "youtube" }, { platform: "telegram", platformUserId: String(CHAT_ID) }]);
    const urls = spyFetch();
    const res = await connect("telegram", TELEGRAM);
    expect(res.status).toBe(201);
    expect(urls.length).toBe(3);
    expect(await db.socialAccount.count({ where: { userId: user.id, platform: "telegram", status: "connected" } })).toBe(1);
  });

  test("the race-safe check inside saveConnectedAccount still refuses a new account on a full plan", async () => {
    const user = await creator(FREE, THREE);
    const save = accounts.saveConnectedAccount(user.id, "telegram", { platformUserId: String(CHAT_ID), username: "@ordertest", accessToken: TOKEN });
    await expect(save).rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT" });
    expect(await db.socialAccount.count({ where: { userId: user.id, platform: "telegram" } })).toBe(0);
  });
});
