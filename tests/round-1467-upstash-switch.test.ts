/**
 * R1467: Upstash Redis behind an admin switch (Admin > Integrations). The keys stay in the environment; the switch
 * (Setting "upstash:config") decides whether the rate limiter uses them, and it ships off.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { db } from "../lib/db";
import { env } from "../lib/env";
import { limitShared, rateLimit, sharedLimiterReady, sharedLimiterStats } from "../lib/rate-limit";
import { UPSTASH_SETTING, UpstashSwitch, applyUpstashSwitch, pingUpstash, saveUpstashSwitch, upstashOn, upstashOnNow } from "../lib/upstash-switch";
import { upstashStatus } from "../lib/upstash-status";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const state = () => (globalThis as unknown as { __upstashSwitch: { on: boolean; at: number; gen: number; p?: Promise<boolean> } }).__upstashSwitch;

let saved: { url: string; token: string; fetch: typeof fetch };
let calls: string[];
beforeEach(async () => {
  saved = { url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN, fetch: globalThis.fetch };
  env.UPSTASH_REDIS_REST_URL = "https://upstash.test.dev/";
  env.UPSTASH_REDIS_REST_TOKEN = "t";
  calls = [];
  globalThis.fetch = (async (u: unknown) => {
    calls.push(String(u));
    if (String(u).endsWith("/ping")) return new Response(JSON.stringify({ result: "PONG" }), { status: 200 });
    return new Response(JSON.stringify([{ result: 1 }, { result: 1 }]), { status: 200 });
  }) as typeof fetch;
  await db.setting.deleteMany({ where: { key: UPSTASH_SETTING } });
  Object.assign(state(), { on: false, at: 0, p: undefined });
});
afterEach(() => {
  env.UPSTASH_REDIS_REST_URL = saved.url;
  env.UPSTASH_REDIS_REST_TOKEN = saved.token;
  globalThis.fetch = saved.fetch;
  applyUpstashSwitch(false);
});

describe("the switch", () => {
  test("ships off: no saved setting reads as off, and the limiter stays in memory with the keys set", async () => {
    expect(await upstashOn()).toBe(false);
    expect(sharedLimiterReady()).toBe(false);
    const r = await limitShared(`r1467:off:${Math.random()}`, 3, 60_000);
    expect(r.ok).toBe(true);
    rateLimit(`r1467:off-sync:${Math.random()}`, 3, 60_000);
    await Bun.sleep(5);
    expect(calls).toEqual([]);
  });

  test("on: limitShared asks Upstash once per call and the card's count goes up by 2", async () => {
    await saveUpstashSwitch(true);
    expect(sharedLimiterReady()).toBe(true);
    const before = sharedLimiterStats().commands;
    const r = await limitShared(`r1467:on:${Math.random()}`, 3, 60_000);
    expect(r.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]).toBe("https://upstash.test.dev/pipeline");
    expect(sharedLimiterStats().commands - before).toBe(2);
    const row = await db.setting.findUnique({ where: { key: UPSTASH_SETTING } });
    expect(JSON.parse(row!.value)).toEqual({ on: true });
  });

  test("keys missing: off whatever the switch says", async () => {
    applyUpstashSwitch(true);
    env.UPSTASH_REDIS_REST_TOKEN = "";
    expect(sharedLimiterReady()).toBe(false);
    await limitShared(`r1467:nokeys:${Math.random()}`, 3, 60_000);
    expect(calls).toEqual([]);
    expect((await upstashStatus()).keys).toBe(false);
  });

  test("a fresh process reads the saved switch from the database", async () => {
    await db.setting.create({ data: { key: UPSTASH_SETTING, value: JSON.stringify({ on: true }) } });
    expect(await upstashOn()).toBe(true);
  });

  test("a read that started before an admin save can't put the old value back", async () => {
    const stale = (Object.assign(state(), { at: 1 }), upstashOnNow(), state().p); // starts a background read (no row = off)
    expect(stale).toBeInstanceOf(Promise);
    applyUpstashSwitch(true);
    await stale;
    expect(upstashOnNow()).toBe(true);
  });

  test("the body is exactly {on: boolean}", () => {
    expect(UpstashSwitch.safeParse({ on: true }).success).toBe(true);
    expect(UpstashSwitch.safeParse({}).success).toBe(false);
    expect(UpstashSwitch.safeParse({ on: "yes" }).success).toBe(false);
    expect(UpstashSwitch.safeParse({ on: true, extra: 1 }).success).toBe(false);
  });
});

describe("pingUpstash", () => {
  test("PONG = ok, with the time it took", async () => {
    const r = await pingUpstash();
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["https://upstash.test.dev/ping"]);
  });
  test("a refused token, a wrong answer and a timeout each say what went wrong", async () => {
    globalThis.fetch = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    expect(await pingUpstash()).toEqual({ ok: false, message: "Upstash refused the token. Check UPSTASH_REDIS_REST_TOKEN." });
    globalThis.fetch = (async () => new Response(JSON.stringify({ result: "nope" }), { status: 200 })) as unknown as typeof fetch;
    expect(await pingUpstash()).toEqual({ ok: false, message: "Upstash gave an unexpected answer." });
    globalThis.fetch = ((_u: unknown, init?: RequestInit) =>
      new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("t"), { name: "TimeoutError" }))))) as unknown as typeof fetch;
    expect(await pingUpstash(20)).toEqual({ ok: false, message: "Upstash didn't answer within 3 seconds." });
  });
  test("no keys: no request at all", async () => {
    env.UPSTASH_REDIS_REST_URL = "";
    expect((await pingUpstash()).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("admin wiring", () => {
  const route = read("app/api/admin/upstash/route.ts");
  test("the API needs the integrations area and pings before turning on", () => {
    expect(route.match(/adminRoute\(\s*"integrations"/g)?.length).toBe(2);
    const put = route.slice(route.indexOf("export const PUT"));
    expect(put.indexOf("pingUpstash()")).toBeGreaterThan(-1);
    expect(put.indexOf("pingUpstash()")).toBeLessThan(put.indexOf("saveUpstashSwitch(on)"));
    expect(put).toContain('adminEvent("integration"');
  });
  test("the card sits on Admin > Integrations and never shows the keys", () => {
    const page = read("app/admin/(panel)/integrations/page.tsx");
    expect(page).toContain("<UpstashCard initial={upstash} />");
    const card = read("components/admin/UpstashCard.tsx");
    expect(card).toContain('"/api/admin/upstash"');
    expect(card).not.toMatch(/REST_TOKEN\}|env\./);
    const status = read("lib/upstash-status.ts");
    expect(status).not.toMatch(/UPSTASH_REDIS_REST_(URL|TOKEN)/);
  });
});
