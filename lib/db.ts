import "server-only";
import "./env-clean";
import { PrismaClient } from "@prisma/client";
import { BUILD_PHASE, buildPoolUrl } from "./db-pool";
import { installViewAsGuard } from "./view-as-guard";

const g = globalThis as unknown as { __prisma?: PrismaClient };
/**
 * Serverless pool (1040): the deploy guide said `connection_limit=1`, so every query in an instance queued
 * behind one connection and a slow one made the rest give up after Prisma's 10 s wait. On Vercel, allow 3
 * (Supabase's pooler takes hundreds of clients) and wait up to 20 s. Only raises values, never lowers them.
 */
export function poolUrl(raw = process.env.DATABASE_URL ?? "") {
  // R1359: `next build` runs several worker processes against the live database; one connection each (lib/db-pool.ts).
  // This is the one place a value is lowered, and only while building: the running site never has this phase.
  if (process.env.NEXT_PHASE === BUILD_PHASE) return buildPoolUrl(raw);
  // R1312: the same floor on Render (one always-on process shares one client; Supabase's pooler is still in front).
  if (!(process.env.VERCEL || process.env.RENDER) || !/^postgres(ql)?:/.test(raw)) return undefined;
  try {
    const u = new URL(raw);
    const at = (k: string, min: number) => {
      const n = Number(u.searchParams.get(k));
      if (!Number.isFinite(n) || n < min) u.searchParams.set(k, String(min));
    };
    at("connection_limit", 3);
    at("pool_timeout", 20);
    return u.toString();
  } catch {
    return undefined;
  }
}
const url = poolUrl();
// R1225: PRISMA_QUERY_LOG=1 prints every SQL statement (with its duration) to the server log, so a route's query
// count can be measured instead of guessed. Off unless asked for: never in a normal deploy.
const log: ("query" | "warn" | "error")[] = process.env.PRISMA_QUERY_LOG ? ["query", "warn", "error"] : ["warn", "error"];
export const db = g.__prisma ?? new PrismaClient({ log, ...(url ? { datasources: { db: { url } } } : {}) });
if (process.env.NODE_ENV !== "production") g.__prisma = db;
// R1459: while an admin views as a creator, nothing is written for them (lib/view-as-guard.ts).
installViewAsGuard(db);
