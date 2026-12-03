import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import { poolUrl } from "../lib/db";
import { BUILD_CONNECTION_LIMIT, BUILD_PHASE, BUILD_POOL_TIMEOUT, buildPoolUrl } from "../lib/db-pool";

/**
 * R1359: `next build` and the database pool.
 *
 * The build prerenders against the live database from several worker processes, each with its own Prisma pool. With
 * the runtime's connection_limit they filled Supabase's session pooler (15 clients) on top of the running site: the
 * build of 53c2d92 failed on /blog/feed.xml with "max clients reached in session mode". While building, every worker
 * now gets one connection and a longer wait (lib/db-pool.ts, used by lib/db.ts), and next.config.mjs caps the build
 * at 3 workers so the total is known on any build machine.
 */

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const LIVE = "postgresql://postgres.ref:pw@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?connection_limit=5";

describe("R1359 one database connection per build worker", () => {
  test("the numbers: one connection, and a wait longer than Prisma's 10 s and the runtime's 20 s", () => {
    expect(BUILD_CONNECTION_LIMIT).toBe(1);
    expect(BUILD_POOL_TIMEOUT).toBe(30);
  });

  test("a Postgres URL gets one connection and the longer wait; the rest of it is untouched", () => {
    const u = new URL(buildPoolUrl(LIVE)!);
    expect(u.searchParams.getAll("connection_limit")).toEqual(["1"]);
    expect(u.searchParams.getAll("pool_timeout")).toEqual(["30"]);
    expect(u.protocol).toBe("postgresql:");
    expect(u.username).toBe("postgres.ref");
    expect(u.password).toBe("pw");
    expect(u.host).toBe("aws-1-ap-southeast-1.pooler.supabase.com:5432");
    expect(u.pathname).toBe("/postgres");
  });

  test("a higher limit is lowered, a missing one is added, other parameters stay", () => {
    const high = new URL(buildPoolUrl("postgres://u:p@h:6543/db?pgbouncer=true&connection_limit=10&pool_timeout=5&sslmode=require")!);
    expect(high.searchParams.get("connection_limit")).toBe("1");
    expect(high.searchParams.get("pool_timeout")).toBe("30");
    expect(high.searchParams.get("pgbouncer")).toBe("true");
    expect(high.searchParams.get("sslmode")).toBe("require");
    const bare = buildPoolUrl("postgresql://u:p@h:5432/db")!;
    expect(bare).toBe("postgresql://u:p@h:5432/db?connection_limit=1&pool_timeout=30");
  });

  test("an encoded password survives", () => {
    const out = buildPoolUrl("postgresql://postgres.ref:p%40ss%2Fw%3Fx%23y@h:5432/postgres?connection_limit=5")!;
    expect(out).toContain("postgres.ref:p%40ss%2Fw%3Fx%23y@h:5432/postgres?");
    expect(decodeURIComponent(new URL(out).password)).toBe("p@ss/w?x#y");
  });

  test("SQLite (local and CI builds) and unparseable values are left alone", () => {
    expect(buildPoolUrl("file:./ci.db")).toBeUndefined();
    expect(buildPoolUrl("file:./dev.db?connection_limit=5")).toBeUndefined();
    expect(buildPoolUrl("")).toBeUndefined();
    expect(buildPoolUrl("postgresql://u:p@h:notaport/db")).toBeUndefined();
  });
});

/** Runs fn with these variables set (undefined = unset), then puts the environment back. */
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (o: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(o)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  put(vars);
  try {
    return fn();
  } finally {
    put(before);
  }
}
const params = (u: string | undefined) => {
  const q = new URL(u!).searchParams;
  return [q.get("connection_limit"), q.get("pool_timeout")];
};

describe("R1359 the real wiring: poolUrl() in lib/db.ts", () => {
  test("while building, one connection and the 30 s wait, on Render or anywhere else", () => {
    expect(params(withEnv({ NEXT_PHASE: PHASE_PRODUCTION_BUILD, RENDER: undefined, VERCEL: undefined }, () => poolUrl(LIVE)))).toEqual(["1", "30"]);
    expect(params(withEnv({ NEXT_PHASE: PHASE_PRODUCTION_BUILD, RENDER: "true", VERCEL: undefined }, () => poolUrl(LIVE)))).toEqual(["1", "30"]);
  });

  test("the running site keeps its own pool: the build rule does not reach it", () => {
    // `next start` runs with no NEXT_PHASE; the server phase is covered too in case a later Next sets it.
    expect(params(withEnv({ NEXT_PHASE: undefined, RENDER: "true", VERCEL: undefined }, () => poolUrl(LIVE)))).toEqual(["5", "20"]);
    expect(params(withEnv({ NEXT_PHASE: PHASE_PRODUCTION_SERVER, RENDER: "true", VERCEL: undefined }, () => poolUrl(LIVE)))).toEqual(["5", "20"]);
    // the R1312 floor still lifts a limit that is too low at runtime
    expect(params(withEnv({ NEXT_PHASE: undefined, RENDER: "true", VERCEL: undefined }, () => poolUrl("postgresql://u:p@h:5432/db?connection_limit=1")))).toEqual(["3", "20"]);
  });

  test("off Render and Vercel, and on SQLite, the URL is left alone as before", () => {
    expect(withEnv({ NEXT_PHASE: undefined, RENDER: undefined, VERCEL: undefined }, () => poolUrl(LIVE))).toBeUndefined();
    expect(withEnv({ NEXT_PHASE: PHASE_PRODUCTION_BUILD, RENDER: undefined, VERCEL: undefined }, () => poolUrl("file:./ci.db"))).toBeUndefined();
    expect(withEnv({ NEXT_PHASE: PHASE_PRODUCTION_BUILD, RENDER: "true", VERCEL: undefined }, () => poolUrl("file:./ci.db"))).toBeUndefined();
  });
});

describe("R1359 the ceiling adds up", () => {
  const POOLER_CLIENTS = 15; // Supabase session pooler on this plan: "max clients are limited to pool_size: 15"
  const SITE_POOL = 5; // connection_limit of the running site (Render env; 10 already broke a deploy on 12-03)

  test("next.config.mjs caps the build at 3 worker processes", () => {
    const cfg = read("next.config.mjs");
    const m = cfg.match(/experimental:\s*\{[\s\S]*?\n    cpus: (\d+),\n  \},/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(3);
  });

  test("a build next to the running site stays under the pooler's limit, even if every build process connects", () => {
    const workers = Number(read("next.config.mjs").match(/\n    cpus: (\d+),/)![1]);
    const generating = workers * BUILD_CONNECTION_LIMIT;
    const collectedAndStillAlive = workers * BUILD_CONNECTION_LIMIT; // they connect only if a query runs there; counted anyway
    expect(generating + collectedAndStillAlive + SITE_POOL).toBeLessThan(POOLER_CLIENTS);
    // and during the instance swap after the build: the old and the new site
    expect(SITE_POOL * 2).toBeLessThan(POOLER_CLIENTS);
  });

  test("no generateStaticParams reads the database, so collecting page data opens no connection", () => {
    const files = (readdirSync("app", { recursive: true }) as string[])
      .map((f) => `app/${String(f).replace(/\\/g, "/")}`)
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .filter((f) => /export (async )?function generateStaticParams\(/.test(read(f)));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const s = read(f);
      const body = s.slice(s.search(/export (async )?function generateStaticParams\(/)).split("\n}\n")[0];
      expect(`${f}: ${/\bdb\.|getConfig|prisma|await\b/.test(body)}`).toBe(`${f}: false`);
    }
  });
});

describe("R1359 only while building", () => {
  test("the phase name is Next's own", () => {
    expect(BUILD_PHASE).toBe(PHASE_PRODUCTION_BUILD);
  });

  test("`next start` never sets the build phase", () => {
    for (const f of ["node_modules/next/dist/cli/next-start.js", "node_modules/next/dist/server/lib/start-server.js"]) {
      expect(read(f)).not.toContain("PHASE_PRODUCTION_BUILD");
      expect(read(f)).not.toContain("phase-production-build");
    }
    expect(read("scripts/render-start.sh")).not.toContain("NEXT_PHASE");
    expect(read("Dockerfile")).not.toContain("NEXT_PHASE");
  });

  test("Next sets the phase before it starts the build workers, and they inherit the environment", () => {
    // If a Next upgrade changes this, the build would quietly go back to the runtime pool size: this goes red first.
    const b = read("node_modules/next/dist/build/index.js");
    const set = b.indexOf("process.env.NEXT_PHASE = _constants1.PHASE_PRODUCTION_BUILD;");
    expect(set).toBeGreaterThan(-1);
    const firstWorker = b.indexOf("= createStaticWorker(config");
    expect(firstWorker).toBeGreaterThan(set);
    expect(read("node_modules/next/dist/lib/worker.js")).toContain("...process.env,");
  });

  test("lib/db.ts asks about the build first, and the runtime floor is unchanged after it", () => {
    const s = read("lib/db.ts");
    expect(s).toContain('import { BUILD_PHASE, buildPoolUrl } from "./db-pool";');
    expect(s).toContain('export function poolUrl(raw = process.env.DATABASE_URL ?? "") {');
    const build = s.indexOf("if (process.env.NEXT_PHASE === BUILD_PHASE) return buildPoolUrl(raw);");
    const floor = s.indexOf("if (!(process.env.VERCEL || process.env.RENDER) || !/^postgres(ql)?:/.test(raw)) return undefined;");
    expect(build).toBeGreaterThan(-1);
    expect(floor).toBeGreaterThan(build);
    expect(s).toContain('at("connection_limit", 3);');
    expect(s).toContain('at("pool_timeout", 20);');
    expect(s).toContain("new PrismaClient({ log, ...(url ? { datasources: { db: { url } } } : {}) })");
  });

  test("lib/db-pool.ts is a plain module: no client, no server-only, nothing read from the environment", () => {
    const s = read("lib/db-pool.ts");
    expect(s).not.toContain("import ");
    expect(s).not.toContain("process.env");
  });

  test("the image still builds in the step that has the database URL, with nothing else between", () => {
    const d = read("Dockerfile");
    const run = d.slice(d.indexOf("RUN --mount=type=secret,id=build_env"));
    expect(run).toContain('export DATABASE_URL="${DATABASE_URL:-file:./ci.db}"');
    expect(run).toContain("&& bunx next build");
    expect(d).not.toContain("ARG DATABASE_URL");
  });
});
