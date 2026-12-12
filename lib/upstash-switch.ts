import "server-only";
import { z } from "zod";
import { env } from "./env";

/**
 * R1467: the admin switch for Upstash Redis (Admin > Integrations). The keys stay in the server's environment
 * (UPSTASH_REDIS_REST_URL/_TOKEN); the switch decides whether the rate limiter uses them. It ships OFF: on one
 * server the in-memory limits already hold, and every API request costs 2 to 4 Upstash commands against the free
 * plan's 500,000 a month. Turn it on for a traffic spike, an attack, or when the site runs on more than one server.
 *
 * Read on every rate-limited request, so it answers from memory: the first read waits for the database once, later
 * reads use the copy and refresh it in the background every 30 s. A failed read keeps the last answer.
 * Setting "upstash:config".
 */
export const UPSTASH_SETTING = "upstash:config";
export const UpstashSwitch = z.object({ on: z.boolean() }).strict();
const TTL_MS = 30_000;
const RETRY_MS = 5_000;

type State = { on: boolean; at: number; gen: number; p?: Promise<boolean> };
const g = globalThis as unknown as { __upstashSwitch?: State };
const st: State = (g.__upstashSwitch ??= { on: false, at: 0, gen: 0 });

/** Both keys are in the server's environment. Without them the switch cannot be turned on. */
export const upstashKeysSet = () => !!(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);

/** Straight from the database (the admin API's "before" for the audit line). */
export async function readUpstashSwitch(): Promise<boolean> {
  return load();
}

async function load(): Promise<boolean> {
  const { db } = await import("./db"); // lazy: lib/rate-limit loads this file, and most of its callers never need Prisma
  const row = await db.setting.findUnique({ where: { key: UPSTASH_SETTING } });
  if (!row) return false;
  try {
    return UpstashSwitch.parse(JSON.parse(row.value)).on;
  } catch {
    return false;
  }
}

function refresh(): Promise<boolean> {
  if (st.p) return st.p;
  const born = st.gen;
  const p: Promise<boolean> = load().then(
    (on) => {
      if (st.p === p) st.p = undefined;
      if (born === st.gen) {
        st.on = on;
        st.at = Date.now();
      }
      return st.on;
    },
    () => {
      if (st.p === p) st.p = undefined;
      if (born === st.gen) st.at = Date.now() - TTL_MS + RETRY_MS; // database trouble: keep the last answer, try again in 5 s
      return st.on;
    },
  );
  st.p = p;
  return p;
}

/** The switch as last read. Synchronous, for lib/rate-limit's rateLimit(); starts a background read when stale. */
export function upstashOnNow(): boolean {
  if (Date.now() - st.at >= TTL_MS) void refresh();
  return st.on;
}

/** The switch, waiting for the database only on the very first read of this process. */
export async function upstashOn(): Promise<boolean> {
  if (st.at === 0) return refresh();
  return upstashOnNow();
}

/** Admin save, and the test hook: takes effect in this process at once; a read already in flight can't undo it. */
export function applyUpstashSwitch(on: boolean) {
  st.gen++;
  st.p = undefined;
  st.on = on;
  st.at = Date.now();
}

export async function saveUpstashSwitch(on: boolean) {
  const { db } = await import("./db");
  const value = JSON.stringify({ on });
  await db.setting.upsert({ where: { key: UPSTASH_SETTING }, create: { key: UPSTASH_SETTING, value }, update: { value } });
  applyUpstashSwitch(on);
  return on;
}

/** One PING over the REST API, so the admin learns at once when the keys or the network are wrong. */
export async function pingUpstash(timeoutMs = 3_000): Promise<{ ok: true; ms: number } | { ok: false; message: string }> {
  if (!upstashKeysSet()) return { ok: false, message: "The Upstash keys aren't set on the server." };
  const t0 = Date.now();
  try {
    const res = await fetch(`${env.UPSTASH_REDIS_REST_URL.replace(/\/+$/, "")}/ping`, {
      headers: { authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}` },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, message: "Upstash refused the token. Check UPSTASH_REDIS_REST_TOKEN." };
    if (!res.ok) return { ok: false, message: `Upstash answered ${res.status}.` };
    const body = (await res.json().catch(() => null)) as { result?: unknown } | null;
    if (body?.result !== "PONG") return { ok: false, message: "Upstash gave an unexpected answer." };
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, message: (e as Error)?.name === "TimeoutError" ? "Upstash didn't answer within 3 seconds." : "Couldn't reach Upstash." };
  }
}
