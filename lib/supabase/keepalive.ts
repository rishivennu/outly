import "server-only";
import { env } from "../env";

/**
 * R1349: a Free Supabase project is paused after 7 idle days, and "idle" is judged at its API gateway. The app no
 * longer goes through that gateway day to day (media lives on R2, Postgres is reached through the pooler), so without
 * this one authenticated Storage call a day the project can pause again the way it did on 2026-12-02. Runs from the
 * daily retention cron.
 */
export async function supabaseKeepAlive(fetchFn: typeof fetch = fetch, e: { url?: string; key?: string } = { url: env.SUPABASE_URL, key: env.SUPABASE_SECRET_KEY }) {
  if (!e.url || !e.key) return { skipped: "supabase not configured" as const };
  const r = await fetchFn(`${e.url.replace(/\/$/, "")}/storage/v1/bucket`, {
    headers: { apikey: e.key, authorization: `Bearer ${e.key}`, "user-agent": "outlly-keepalive/1" },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  await r.arrayBuffer().catch(() => null);
  return { status: r.status, ok: r.ok };
}
