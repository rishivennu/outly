/**
 * Restore drill (scripts/restore-drill/drill.mjs, runbook docs/BACKUPS.md).
 * - Target guard: production URLs (same database, same Supabase project, same server) and unconfirmed remote hosts refused
 *   before any connection.
 * - Plain pg_dump parsing: COPY escapes, psql-only lines, truncated dumps, INSERT batching and quoting.
 * - Fixture drill end to end in a throwaway local Postgres (skipped when no server binaries are found).
 * - Runbook matches lib/backup/db.ts and carries no deployment identifiers.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SQL } from "bun";
import { BACKUP_KEEP_DAYS, BACKUP_PREFIX } from "../lib/backup/db";
import {
  DrillError,
  FIXTURE,
  checkTarget,
  decodeCopyField,
  dumpComplete,
  findPgBin,
  insertStatements,
  localDrill,
  psqlInvocation,
  restore,
  segments,
  supabaseRef,
} from "../scripts/restore-drill/drill.mjs";

const root = resolve(import.meta.dir, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const REF = "abcdefghijklmnopqrst";
const POOLER = `postgresql://postgres.${REF}:pw@pooler.drill.invalid:5432/postgres`;
const prodEnv = { DATABASE_URL: `${POOLER}?connection_limit=5`, DIRECT_URL: POOLER };

describe("checkTarget", () => {
  test("needs a postgres URL", () => {
    expect(checkTarget(undefined, {}).ok).toBe(false);
    expect(checkTarget("file:./dev.db", {}).ok).toBe(false);
    expect(checkTarget("postgres://drill@127.0.0.1:5999/postgres", {}).ok).toBe(true);
  });

  test("refuses the production database even with the remote host confirmed", () => {
    const r = checkTarget(POOLER, { ...prodEnv, RESTORE_DRILL_REMOTE_HOST: "pooler.drill.invalid" });
    expect(r).toEqual({ ok: false, reason: "RESTORE_DRILL_URL is the same database as DATABASE_URL" });
  });

  test("refuses another URL into the same Supabase project", () => {
    const direct = `postgresql://postgres:pw@db.${REF}.supabase.co:5432/postgres`;
    expect(supabaseRef(new URL(direct))).toBe(REF);
    const r = checkTarget(direct, { ...prodEnv, RESTORE_DRILL_REMOTE_HOST: `db.${REF}.supabase.co` });
    expect(r.reason).toContain("same Supabase project");
  });

  test("allows a different project on the shared pooler only when confirmed", () => {
    const scratch = "postgresql://postgres.zyxwvutsrqponmlkjihg:pw@pooler.drill.invalid:5432/postgres";
    expect(checkTarget(scratch, prodEnv).reason).toContain("is not this machine");
    expect(checkTarget(scratch, { ...prodEnv, RESTORE_DRILL_REMOTE_HOST: "POOLER.drill.invalid" }).ok).toBe(true);
  });

  test("refuses another database on a production server that is not Supabase", () => {
    const env = { DIRECT_URL: "postgres://app:pw@db.drill.invalid:5432/outly", RESTORE_DRILL_REMOTE_HOST: "db.drill.invalid" };
    expect(checkTarget("postgres://app:pw@db.drill.invalid:5432/scratch", env).reason).toContain("same server as DIRECT_URL");
  });

  test("refuses a target override and a different role on the same database", () => {
    expect(checkTarget("postgres://drill@127.0.0.1:5999/postgres?host=elsewhere.invalid", {}).ok).toBe(false);
    expect(checkTarget("postgres://drill@127.0.0.1:5999/postgres?sslmode=require", {}).ok).toBe(true);
    expect(checkTarget("postgres://drill@127.0.0.1:5999/postgres", { DIRECT_URL: "postgres://owner@127.0.0.1:5999/postgres" }).ok).toBe(false);
  });

  test("never echoes credentials", () => {
    const r = checkTarget(POOLER, prodEnv);
    expect(JSON.stringify(r)).not.toContain("pw");
    expect(JSON.stringify(r)).not.toContain(REF);
  });

  test("restore refuses production before connecting", async () => {
    await expect(restore(POOLER, "-- PostgreSQL database dump complete\n", { env: { ...prodEnv, RESTORE_DRILL_REMOTE_HOST: "pooler.drill.invalid" } })).rejects.toThrow(
      "same database as DATABASE_URL",
    );
  });

  test("restore refuses a truncated dump and --keep-going without --psql", async () => {
    const local = "postgres://drill@127.0.0.1:1/postgres";
    await expect(restore(local, "CREATE TABLE t (a int);\n", { env: {} })).rejects.toBeInstanceOf(DrillError);
    await expect(restore(local, "-- PostgreSQL database dump complete\n", { env: {}, keepGoing: true })).rejects.toThrow("--keep-going needs --psql");
  });
});

describe("plain dump parsing", () => {
  test("decodes COPY text fields", () => {
    expect(decodeCopyField("\\N")).toBeNull();
    expect(decodeCopyField("a\\tb\\nc\\\\d")).toBe("a\tb\nc\\d");
    expect(decodeCopyField("\\x41\\101\\x")).toBe("AAx");
    expect(decodeCopyField("\\\\x0102")).toBe("\\x0102");
    expect(decodeCopyField("it's")).toBe("it's");
  });

  test("splits the fixture into SQL and COPY blocks without psql meta lines", () => {
    const text = read("scripts/restore-drill/fixture.sql");
    expect(dumpComplete(text)).toBe(true);
    const segs = [...segments(text)];
    const copies = segs.filter((s) => "rows" in s);
    expect(copies.map((s) => [s.table, s.rows.length])).toEqual([
      ['public."Post"', 4],
      ['public."Setting"', 3],
      ['public."User"', 3],
    ]);
    expect(segs.some((s) => "sql" in s && /\\(restrict|unrestrict)/.test(s.sql))).toBe(false);
    expect(copies[0].rows[1][2]).toBe("Tab\there");
    expect(copies[0].rows[0][3]).toBeNull();
  });

  test("CRLF dumps parse the same", () => {
    const text = read("scripts/restore-drill/fixture.sql");
    const rows = (t: string) => [...segments(t)].filter((s) => "rows" in s).map((s) => s.rows);
    expect(rows(text.replaceAll("\n", "\r\n"))).toEqual(rows(text));
  });

  test("a COPY block without its closing line is a truncated dump", () => {
    expect(() => [...segments("COPY public.t (a) FROM stdin;\n1\n2\n")]).toThrow("truncated dump");
    expect(dumpComplete("COPY public.t (a) FROM stdin;\n1\n")).toBe(false);
  });

  test("INSERT batches quote values and keep NULLs", () => {
    const rows = Array.from({ length: 450 }, (_, i) => [String(i), i % 2 ? null : "o'k"]);
    const stmts = insertStatements({ table: 'public."T"', columns: "a, b", rows });
    expect(stmts).toHaveLength(3);
    expect(stmts[0].startsWith('INSERT INTO public."T" (a, b) VALUES\n')).toBe(true);
    expect(stmts[0]).toContain("('0', 'o''k'),\n('1', NULL)");
    expect(insertStatements({ table: "public.t", columns: null, rows: [["1"]] })[0]).toBe("INSERT INTO public.t VALUES\n('1')");
  });

  test("psql gets the password through the environment, not argv", () => {
    const u = new URL("postgres://drill:s3cret@127.0.0.1:5999/postgres");
    const strict = psqlInvocation(u, false);
    expect(strict.args.join(" ")).not.toContain("s3cret");
    expect(strict.env.PGPASSWORD).toBe("s3cret");
    expect(strict.args).toContain("ON_ERROR_STOP=1");
    expect(strict.args).toContain("--single-transaction");
    expect(strict.args.slice(-2)).toEqual(["-f", "-"]);
    const loose = psqlInvocation(u, true);
    expect(loose.args).toContain("ON_ERROR_STOP=0");
    expect(loose.args).not.toContain("--single-transaction");
  });
});

describe("CLI", () => {
  test("verify against a production URL exits 3 before connecting and prints no secret", () => {
    const r = Bun.spawnSync(["bun", resolve(root, "scripts/restore-drill/drill.mjs"), "verify"], {
      env: { ...process.env, ...prodEnv, RESTORE_DRILL_URL: POOLER, RESTORE_DRILL_REMOTE_HOST: "pooler.drill.invalid" },
      cwd: root,
    });
    expect(r.exitCode).toBe(3);
    const out = r.stdout.toString() + r.stderr.toString();
    expect(out).toContain("same database as DATABASE_URL");
    expect(out).not.toContain("pw@");
  });
});

const pgBin = findPgBin();

describe("fixture drill in a throwaway Postgres", () => {
  test.skipIf(!pgBin)(
    "restores, verifies, refuses a second restore and leaves the fixture values intact",
    async () => {
      let seen: Record<string, unknown>[] = [];
      let constraints: string[] = [];
      const r = await localDrill({
        bin: pgBin,
        env: {},
        inspect: async (url: string) => {
          const sql = new SQL({ url, max: 1 });
          try {
            seen = await sql`select id, title, story, "requireApproval" as ra, "scheduledAt"::text as at from public."Post" order by id`;
            constraints = (await sql`select conname from pg_catalog.pg_constraint where connamespace = 'public'::regnamespace and contype in ('p', 'f', 'u') order by conname`).map(
              (c: { conname: string }) => c.conname,
            );
          } finally {
            await sql.close();
          }
        },
      });
      expect(r.failures).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.secondRestoreRefused).toBe(true);
      expect(r.heartbeat).toEqual({ at: "2026-12-01T21:30:00.000Z", keyDate: "2026-12-01" });
      expect(seen).toEqual([
        { id: "post_fx_1", title: "Morning routine", story: null, ra: false, at: null },
        { id: "post_fx_2", title: "Tab\there", story: "line one\nline two", ra: true, at: "2026-12-20 12:30:00" },
        { id: "post_fx_3", title: "Back\\slash and it's quoted", story: '{"mode":"own","seen":true}', ra: false, at: null },
        { id: "post_fx_4", title: "Café ☕ नमस्ते", story: null, ra: false, at: null },
      ]);
      expect(constraints).toEqual(["Post_pkey", "Post_userId_fkey", "Setting_pkey", "User_pkey"]);
    },
    180_000,
  );
});

describe("runbook", () => {
  const doc = read("docs/BACKUPS.md");

  test("matches the nightly backup code", () => {
    const cron = JSON.parse(read("vercel.json")).crons.find((c: { path: string }) => c.path === "/api/cron/backup");
    expect(cron.schedule).toBe("30 21 * * *");
    expect(doc).toContain("21:30 UTC");
    expect(doc).toContain(`${BACKUP_PREFIX}outly-YYYY-MM-DD.sql.gz`);
    expect(doc).toContain(`Keeps**: ${BACKUP_KEEP_DAYS} days`);
    expect(doc).toContain("bun scripts/restore-drill/drill.mjs local");
    expect(doc).not.toMatch(/Supabase Pro takes a daily backup|vercel env pull/);
  });

  test("names no deployment identifiers", () => {
    expect(doc).not.toMatch(/srv-[a-z0-9]{10,}|crn-[a-z0-9]{10,}|tea-[a-z0-9]{10,}|onrender\.com|r2\.cloudflarestorage\.com/);
    expect(doc).not.toMatch(/\b[a-z0-9]{20}\.supabase\.co|postgres\.[a-z0-9]{20}\b|postgres(ql)?:\/\/[^<"\s]*@/);
    expect(read("scripts/restore-drill/fixture.sql")).not.toMatch(/@(?!drill\.invalid)[\w.-]+\.\w+/);
  });

  test("fixture path is the one the drill loads", () => {
    expect(resolve(FIXTURE)).toBe(resolve(root, "scripts/restore-drill/fixture.sql"));
  });
});
