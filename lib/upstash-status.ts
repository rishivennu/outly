import "server-only";
import { sharedLimiterStats } from "./rate-limit";
import { upstashKeysSet, upstashOn } from "./upstash-switch";

/** R1467: what Admin > Integrations shows on the Upstash card. Times are minutes ago, so server and browser agree. */
export type UpstashStatus = { on: boolean; keys: boolean; commands: number; failures: number; upMinutes: number; lastFailMinutes: number | null };

export async function upstashStatus(): Promise<UpstashStatus> {
  const s = sharedLimiterStats();
  const now = Date.now();
  return {
    on: await upstashOn(),
    keys: upstashKeysSet(),
    commands: s.commands,
    failures: s.failures,
    upMinutes: Math.max(0, Math.floor((now - s.since) / 60_000)),
    lastFailMinutes: s.lastFailAt ? Math.max(0, Math.floor((now - s.lastFailAt) / 60_000)) : null,
  };
}
