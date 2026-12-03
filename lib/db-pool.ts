/**
 * R1359: the database URL `next build` uses.
 *
 * The build prerenders the static pages against the live database from several worker processes at once, and each
 * worker has its own Prisma pool. With the runtime's connection_limit that is (workers x limit) connections on top of
 * the ones the running site already holds, and Supabase's session pooler stops at 15: the build of 53c2d92 died on
 * /blog/feed.xml with "max clients reached in session mode" (12-03), and the same squeeze returned 500s on / during a
 * deploy earlier that day.
 *
 * While building, every process gets one connection: the queries are a few milliseconds each and simply queue, and
 * the longer wait (30 s, Prisma's default is 10) keeps a queued query from giving up. next.config.mjs caps the build
 * at 3 workers (experimental.cpus), so the ceiling is known whatever machine builds the image: at most 3 processes
 * generating pages, plus at most 3 that collected page data and are still alive (they only connect if they run a
 * query, and no generateStaticParams does), plus the running site's own pool. tests/round-1359 adds that up.
 *
 * Only for Postgres. SQLite (local and CI builds) and anything unparseable return undefined, which leaves the URL alone.
 */
export const BUILD_PHASE = "phase-production-build"; // next/constants PHASE_PRODUCTION_BUILD; `next build` sets NEXT_PHASE to it before it starts its workers, `next start` never does
export const BUILD_CONNECTION_LIMIT = 1;
export const BUILD_POOL_TIMEOUT = 30;

export function buildPoolUrl(raw: string): string | undefined {
  if (!/^postgres(ql)?:/.test(raw)) return undefined;
  try {
    const u = new URL(raw);
    u.searchParams.set("connection_limit", String(BUILD_CONNECTION_LIMIT));
    u.searchParams.set("pool_timeout", String(BUILD_POOL_TIMEOUT));
    return u.toString();
  } catch {
    return undefined;
  }
}
