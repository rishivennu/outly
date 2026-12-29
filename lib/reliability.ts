import "server-only";
import { z } from "zod";
import { db } from "./db";
import { cached, invalidate } from "./cache";

/**
 * R1619: switches for the reliability changes that alter what the worker does, so each can be turned on alone after a
 * deploy and off again without one. Setting "reliability:config". Read through a 30 s cache (one row, shared).
 *  - journal: every queued job is written to QueueJob first and re-armed after a restart (lib/queue/journal.ts).
 *  - longRetry: a destination that keeps failing for a passing reason waits 10, 30 then 60 minutes before giving up,
 *    inside the late window, instead of failing after 7.5 minutes.
 *  - latePolicy: a scheduled post picked up more than LATE_GRACE_MS after its time is not sent; the creator decides.
 *  - syncAuth: the analytics sync may mark an account "reconnect needed" after two refused sign-ins in a row.
 * Tests and local dev without the row use the defaults below.
 */
export const ReliabilityConfig = z.object({
  journal: z.boolean().default(false),
  longRetry: z.boolean().default(false),
  latePolicy: z.boolean().default(false),
  syncAuth: z.boolean().default(false),
});
export type ReliabilityConfig = z.infer<typeof ReliabilityConfig>;
export type ReliabilitySwitch = keyof ReliabilityConfig;
const KEY = "reliability:config";

/** The last config read from the database. A read that fails keeps it: a database blip must not switch the journal off. */
let lastGood: ReliabilityConfig | null = null;

export const reliability = () =>
  cached(KEY, 30_000, async (): Promise<ReliabilityConfig> => {
    let row: { value: string } | null;
    try {
      row = await db.setting.findUnique({ where: { key: KEY }, select: { value: true } });
    } catch {
      console.warn(JSON.stringify({ evt: "reliability.read_failed", kept: !!lastGood }));
      return lastGood ?? ReliabilityConfig.parse({});
    }
    try {
      lastGood = ReliabilityConfig.parse(row ? JSON.parse(row.value) : {});
    } catch {
      lastGood = ReliabilityConfig.parse({}); // an unreadable row is everything off
    }
    return lastGood;
  });

/** Tests flip switches without the database; null = read the setting. */
const g = globalThis as unknown as { __reliabilityTest?: Partial<ReliabilityConfig> | null };
export const __reliabilityTest = {
  set(v: Partial<ReliabilityConfig> | null) {
    g.__reliabilityTest = v;
  },
};

export async function reliabilityOn(s: ReliabilitySwitch): Promise<boolean> {
  const t = g.__reliabilityTest?.[s];
  if (typeof t === "boolean") return t;
  return (await reliability().catch(() => ReliabilityConfig.parse({})))[s];
}

/** Not wired to a screen yet: the switches are set by writing the Setting row (it is read within 30 seconds). */
export async function saveReliability(input: unknown) {
  const cfg = ReliabilityConfig.parse(input);
  const value = JSON.stringify(cfg);
  await db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  invalidate(KEY);
  return cfg;
}
