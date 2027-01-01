/**
 * R1312 Render migration: the app behaves on Render exactly as it did on Vercel.
 * - scripts/cron-scheduler.mjs fires the vercel.json crons at the same UTC minutes, with the Bearer CRON_SECRET header.
 * - scripts/render-env.mjs copies the Vercel environment 1:1, dropping only Vercel's own variables.
 * - The RENDER branches sit next to every VERCEL branch (sweeper off, client IP, pool floor, public origin, build id).
 * - Dockerfile / render.yaml / render-start.sh agree on port, health path and start order.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8").replace(/\r\n/g, "\n"); // CRLF files compare as LF
// Library mode: the module only runs main() when launched as a script.
const sched = (await import("../scripts/cron-scheduler.mjs")) as typeof import("../scripts/cron-scheduler.mjs") & {
  matches: (expr: string, d: Date) => boolean;
  field: (spec: string, min: number, max: number) => (n: number) => boolean;
  loadCrons: (file?: string) => { path: string; schedule: string }[];
};
const envmod = (await import("../scripts/render-env.mjs")) as unknown as {
  parseEnv: (t: string) => Record<string, string>;
  plan: (v: Record<string, string>, overrides?: Record<string, string>, drop?: string[]) => { env: Record<string, string>; dropped: string[]; missing: string[] };
  parseArgs: (argv: string[]) => { positional: string[]; overrides: string; drop: string[]; dry: boolean };
  SENSITIVE_PLACEHOLDER: string;
};

const utc = (y: number, mo: number, d: number, h: number, mi: number) => new Date(Date.UTC(y, mo - 1, d, h, mi));

describe("1 the four vercel.json crons fire at the same UTC minutes", () => {
  const crons = sched.loadCrons(resolve(root, "vercel.json"));
  const by = Object.fromEntries(crons.map((c) => [c.path, c.schedule]));
  test("vercel.json still carries the four jobs (plus the R1349 nightly backup)", () => {
    expect(Object.keys(by).sort()).toEqual(["/api/cron/backup", "/api/cron/blog", "/api/cron/marketplace", "/api/cron/retention", "/api/cron/sweep", "/api/cron/weekly-report"]);
  });
  test("backup: 21:30 UTC daily (03:00 IST), R1349", () => {
    expect(sched.matches(by["/api/cron/backup"], utc(2026, 11, 24, 21, 30))).toBe(true);
    expect(sched.matches(by["/api/cron/backup"], utc(2026, 11, 24, 21, 31))).toBe(false);
    expect(sched.matches(by["/api/cron/backup"], utc(2026, 11, 24, 3, 30))).toBe(false);
  });
  test("sweep: every minute", () => {
    for (const mi of [0, 1, 37, 59]) expect(sched.matches(by["/api/cron/sweep"], utc(2026, 11, 24, 13, mi))).toBe(true);
  });
  test("weekly report: Monday 03:30 UTC only", () => {
    expect(sched.matches(by["/api/cron/weekly-report"], utc(2026, 11, 23, 3, 30))).toBe(true); // Monday
    expect(sched.matches(by["/api/cron/weekly-report"], utc(2026, 11, 24, 3, 30))).toBe(false); // Tuesday
    expect(sched.matches(by["/api/cron/weekly-report"], utc(2026, 11, 23, 3, 31))).toBe(false);
  });
  test("retention 06:30 and blog 01:00 daily", () => {
    expect(sched.matches(by["/api/cron/retention"], utc(2026, 11, 24, 6, 30))).toBe(true);
    expect(sched.matches(by["/api/cron/retention"], utc(2026, 11, 24, 6, 0))).toBe(false);
    expect(sched.matches(by["/api/cron/blog"], utc(2026, 11, 24, 1, 0))).toBe(true);
    expect(sched.matches(by["/api/cron/blog"], utc(2026, 11, 24, 13, 0))).toBe(false);
  });
  test("cron grammar: lists, ranges, steps, Sunday as 0 and 7, bad input throws", () => {
    expect(sched.field("*/15", 0, 59)(45)).toBe(true);
    expect(sched.field("*/15", 0, 59)(50)).toBe(false);
    expect(sched.field("1,15", 1, 31)(15)).toBe(true);
    expect(sched.field("1-5", 0, 7)(3)).toBe(true);
    expect(sched.field("1-5", 0, 7)(6)).toBe(false);
    expect(sched.matches("0 0 * * 7", utc(2026, 11, 22, 0, 0))).toBe(true); // Sunday
    expect(sched.matches("0 0 * * 0", utc(2026, 11, 22, 0, 0))).toBe(true);
    expect(() => sched.matches("* * * *", new Date())).toThrow();
    expect(() => sched.field("61", 0, 59)).toThrow();
  });
  test("the scheduler sends Vercel's header to this process and skips an overlapping tick", () => {
    const src = read("scripts/cron-scheduler.mjs");
    expect(src).toContain("authorization: `Bearer ${SECRET}`");
    expect(src).toContain("http://127.0.0.1:${PORT}");
    expect(src).toContain("still running, skipped tick");
    expect(src).toContain('fetch(BASE + "/api/health"'); // waits for the app before the first tick
  });
});

describe("2 the environment moves 1:1", () => {
  test("parses what `vercel env pull` writes and drops only Vercel's own variables", () => {
    const vars = envmod.parseEnv('# comment\nAUTH_SECRET="abc\\ndef"\nVERCEL="1"\nVERCEL_ENV="production"\nNX_DAEMON="false"\nTURBO_CACHE="x"\nAPPLE_PRIVATE_KEY="-----BEGIN-----\\nline\\n-----END-----"\nCRON_SECRET=plain\n');
    const { env, dropped } = envmod.plan(vars);
    expect(dropped.sort()).toEqual(["NX_DAEMON", "TURBO_CACHE", "VERCEL", "VERCEL_ENV"]);
    expect(env.AUTH_SECRET).toBe("abc\ndef");
    expect(env.APPLE_PRIVATE_KEY).toContain("\nline\n");
    expect(env.CRON_SECRET).toBe("plain");
    // pinned for the container, whatever Vercel had
    expect(env.DATABASE_PROVIDER).toBe("postgresql");
    expect(env.PORT).toBe("10000");
    expect(env.APP_URL).toBe("https://www.outlly.com");
    expect(env.FFMPEG_PATH).toBe("/usr/bin/ffmpeg");
  });
  test("R1345: Marketplace extras the app never reads are dropped with Vercel's own variables", () => {
    const { env, dropped } = envmod.plan(envmod.parseEnv('POSTGRES_URL="postgres://x"\nPRISMA_DATABASE_URL="prisma+postgres://y"\nDIRECT_URL="postgres://z"\n'));
    expect(dropped.sort()).toEqual(["POSTGRES_URL", "PRISMA_DATABASE_URL"]);
    expect(env.DIRECT_URL).toBe("postgres://z");
  });
  test("R1345: a Sensitive placeholder never reaches Render; overrides fill it, drop leaves it out, missing stops the PUT", () => {
    expect(envmod.SENSITIVE_PLACEHOLDER).toBe("[SENSITIVE]");
    const vars = envmod.parseEnv('DATABASE_URL="[SENSITIVE]"\nGROQ_API_KEY="[SENSITIVE]"\nVAPID_PUBLIC_KEY="pub"\nVAPID_PRIVATE_KEY="[SENSITIVE]"\nCRON_SECRET=plain\n');
    const bare = envmod.plan(vars);
    expect(bare.missing).toEqual(["DATABASE_URL", "GROQ_API_KEY", "VAPID_PRIVATE_KEY"]);
    const done = envmod.plan(vars, { DATABASE_URL: "postgres://pooled", GROQ_API_KEY: "gsk_x" }, ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]);
    expect(done.missing).toEqual([]);
    expect(done.env.DATABASE_URL).toBe("postgres://pooled");
    expect(done.env.CRON_SECRET).toBe("plain");
    expect("VAPID_PUBLIC_KEY" in done.env).toBe(false); // both halves go, so the app uses the pair in the Setting table
    expect("VAPID_PRIVATE_KEY" in done.env).toBe(false);
    expect(done.dropped.sort()).toEqual(["VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY"]);
    // an override can never be the placeholder itself
    expect(envmod.plan(vars, { DATABASE_URL: "[SENSITIVE]", GROQ_API_KEY: "k" }, ["VAPID_PRIVATE_KEY"]).missing).toEqual(["DATABASE_URL"]);
    // PINNED values still win over whatever Vercel had
    expect(done.env.APP_URL).toBe("https://www.outlly.com");
    const src = read("scripts/render-env.mjs");
    expect(src).toContain("if (missing.length) {");
    expect(src.indexOf("process.exit(3)")).toBeLessThan(src.indexOf("if (DRY) return;")); // refused before the dry-run exit, so --dry reports it too
    expect(src.indexOf("if (DRY) return;")).toBeLessThan(src.indexOf("method: \"PUT\""));
  });
  test("R1345: argv grammar for overrides, drop lists and dry runs", () => {
    const a = envmod.parseArgs(["srv-1", ".env.vercel", "--overrides", "o.env", "--drop", "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY", "--drop", "X", "--dry"]);
    expect(a.positional).toEqual(["srv-1", ".env.vercel"]);
    expect(a.overrides).toBe("o.env");
    expect(a.drop).toEqual(["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "X"]);
    expect(a.dry).toBe(true);
    expect(envmod.parseArgs(["srv-1", "f"]).dry).toBe(false);
  });
  test("render.yaml pins the same values and asks for the five secrets the app cannot start without", () => {
    const y = read("render.yaml");
    for (const k of ["AUTH_SECRET", "TOKEN_ENCRYPTION_KEY", "DATABASE_URL", "DIRECT_URL", "CRON_SECRET"]) expect(y).toContain(`- key: ${k}\n        sync: false`);
    expect(y).toContain("healthCheckPath: /api/health");
    expect(y).toContain("region: singapore");
    expect(y).toContain("runtime: docker");
    expect(y).toContain("value: https://www.outlly.com");
  });
});

describe("3 RENDER next to every VERCEL branch", () => {
  test("the 15 s in-process sweeper stays off on Render (the scheduler replays the crons)", () => {
    // R1366 added one more "off" case to the same line: the clip worker job renders clips and nothing else.
    expect(read("instrumentation-node.ts")).toContain('if (!process.env.REDIS_URL && !process.env.VERCEL && !process.env.RENDER && process.env.CLIPPER_WORKER !== "1") {');
  });
  test("client IP: Cloudflare's header on Render, Vercel's on Vercel, last hop elsewhere", () => {
    const s = read("lib/http.ts");
    expect(s).toContain('process.env.RENDER\n      ? req.headers.get("cf-connecting-ip")?.trim()');
    expect(s).not.toContain("true-client-ip\")"); // R1520
    expect(s).toContain('process.env.VERCEL\n    ? req.headers.get("x-real-ip")?.trim()');
  });
  test("pool floor, public origin for self-requests, build id and site base know Render", () => {
    expect(read("lib/db.ts")).toContain("if (!(process.env.VERCEL || process.env.RENDER) || !/^postgres(ql)?:/.test(raw)) return undefined;");
    expect(read("app/api/cron/sweep/route.ts")).toContain("process.env.VERCEL || process.env.RENDER ? env.APP_URL : req.nextUrl.origin");
    expect(read("next.config.mjs")).toContain("process.env.RENDER_GIT_COMMIT");
    expect(read("lib/settings-cache.ts")).toContain("process.env.RENDER_GIT_COMMIT");
    expect(read("lib/perf/store.ts")).toContain("process.env.RENDER_GIT_COMMIT");
    expect(read("middleware.ts")).toContain("process.env.RENDER_EXTERNAL_URL");
    expect(read("lib/email/unsubscribe.ts")).toContain("process.env.RENDER_EXTERNAL_URL");
    expect(read("lib/health/overview.ts")).toContain("always-on container");
  });
});

describe("4 image and entrypoint", () => {
  test("Dockerfile: Debian for Prisma, bun for the scripts, sharp present, build like Vercel, port 10000, health check", () => {
    const d = read("Dockerfile");
    expect(d).toContain("FROM node:22-bookworm-slim");
    expect(d).toContain("openssl ca-certificates ffmpeg");
    expect(d).toContain("bun install --frozen-lockfile");
    expect(d).toContain("bun scripts/prisma-provider.mjs");
    expect(d).toContain("bunx prisma generate");
    expect(d).toContain("bunx next build");
    // R1345: the client bundle inlines NEXT_PUBLIC_* at build time; Render only passes a declared ARG to the build.
    for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_MAX_UPLOAD_MB", "NEXT_PUBLIC_POSTHOG_KEY", "NEXT_PUBLIC_POSTHOG_HOST"]) {
      expect(d).toContain(`ARG ${k}\n`);
      expect(d).toContain(`${k}=\${${k}}`);
      expect(d.indexOf(`ARG ${k}`)).toBeLessThan(d.indexOf("bunx next build"));
    }
    // never a secret as a build ARG (it would land in the image history)
    for (const k of ["AUTH_SECRET", "TOKEN_ENCRYPTION_KEY", "CRON_SECRET", "SUPABASE_SECRET_KEY", "GEMINI_API_KEY", "DATABASE_URL", "DIRECT_URL"]) expect(d).not.toContain(`ARG ${k}`);
    // R1346: the build-time secrets come through a BuildKit secret mount of the Render secret file build.env, in the
    // same RUN instruction as `next build`; CI builds (no file) fall back to stand-ins; the file never enters the image.
    const run = d.slice(d.indexOf("RUN --mount=type=secret,id=build_env"), d.indexOf("bunx next build"));
    expect(run).toContain(". /run/secrets/build_env");
    for (const k of ["AUTH_SECRET", "TOKEN_ENCRYPTION_KEY", "DATABASE_URL"]) expect(run).toContain(`export ${k}="\${${k}:-`);
    expect(read(".dockerignore").split("\n")).toContain("build.env");
    expect(read(".github/workflows/docker-image.yml")).not.toContain("DATABASE_URL=");
    expect(d).toContain("EXPOSE 10000");
    expect(d).toContain("/api/health");
    expect(d).toContain('CMD ["sh", "scripts/render-start.sh"]');
    expect(JSON.parse(read("package.json")).dependencies.sharp).toBeTruthy();
  });
  test("start order: schema push, scheduler, next start on 0.0.0.0:$PORT", () => {
    const s = read("scripts/render-start.sh");
    const i = (t: string) => s.indexOf(t);
    expect(i("bun scripts/db-sync.mjs")).toBeGreaterThan(0);
    expect(i("node scripts/cron-scheduler.mjs &")).toBeGreaterThan(i("bun scripts/db-sync.mjs"));
    expect(i("exec node --import ./scripts/origin-lock.mjs --import ./scripts/slim-manifests.mjs node_modules/next/dist/bin/next start")).toBeGreaterThan(i("cron-scheduler.mjs"));
    expect(s).toContain('-H 0.0.0.0');
    expect(readFileSync(resolve(root, "scripts/render-start.sh"), "utf8")).not.toContain("\r"); // sh on Linux
  });
  test("R1347: node_modules/.bin is on PATH before db-sync (it spawns a bare `prisma`; the Docker CMD has no npm PATH)", () => {
    const s = read("scripts/render-start.sh");
    const i = (t: string) => s.indexOf(t);
    expect(i('export PATH="/app/node_modules/.bin:$PATH"')).toBeGreaterThan(i("cd /app"));
    expect(i('export PATH="/app/node_modules/.bin:$PATH"')).toBeLessThan(i("bun scripts/db-sync.mjs"));
    expect(read("scripts/db-sync.mjs")).toContain('spawnSync("prisma"'); // the reason the PATH line exists
  });
  test(".dockerignore keeps secrets, databases and build output out of the image", () => {
    const d = read(".dockerignore");
    for (const x of [".env", "node_modules", ".next", "*.db", "storage/*"]) expect(d.split("\n")).toContain(x);
  });
  test("the CI job builds the same Dockerfile against SQLite so a broken image is red before Render sees it", () => {
    const w = read(".github/workflows/docker-image.yml");
    expect(w).toContain("docker/build-push-action");
    expect(w).toContain("DATABASE_PROVIDER=sqlite");
    expect(w).toContain("push: false");
    expect(read("Dockerfile")).toContain('if [ "$DATABASE_PROVIDER" = "sqlite" ]; then bunx prisma db push --skip-generate; fi');
  });
});
