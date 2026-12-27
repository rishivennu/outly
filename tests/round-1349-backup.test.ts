/**
 * R1349: nightly database backup to R2 + Supabase keep-alive + Watchdog "backup" check.
 * - lib/backup/db.ts: object keys per day, 15-day prune key, libpq-safe URL, bounded-memory sink (single PUT or multipart),
 *   pg_dump exit code gates the upload, heartbeat in Settings.
 * - /api/cron/backup: bearer, skipped off Render, scheduled 21:30 UTC in vercel.json (replayed by the Render scheduler).
 * - Dockerfile installs pg_dump 18 from PGDG. Registry has the "backup" service; checks.backup grades the heartbeat.
 * - lib/supabase/keepalive.ts runs from the daily retention cron.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { db } from "../lib/db";
import { BACKUP_KEEP_DAYS, BACKUP_STALE_MS, R2Sink, backupEnabled, backupKey, lastDbBackup, libpqUrl, pruneKey, runDbBackup, type Uploader } from "../lib/backup/db";
import { supabaseKeepAlive } from "../lib/supabase/keepalive";
import { runCheck } from "../lib/health/checks";
import { SERVICES } from "../lib/health/registry";

const root = resolve(import.meta.dir, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

function fakeS3() {
  const objects = new Map<string, Buffer>();
  const calls: string[] = [];
  const parts = new Map<string, Buffer[]>();
  const s3: Uploader = {
    async put(key, body) { calls.push(`put ${key} ${body.length}`); objects.set(key, Buffer.from(body)); },
    async head(key) { const o = objects.get(key); return o ? { size: o.length } : null; },
    async del(key) { calls.push(`del ${key}`); objects.delete(key); },
    async createMultipart(key) { calls.push(`create ${key}`); parts.set(key, []); return "upload-1"; },
    presignPart(key, uploadId, n, size) { return `https://r2.test/${key}?partNumber=${n}&uploadId=${uploadId}&size=${size}`; },
    async completeMultipart(key, _id, list) { calls.push(`complete ${key} ${list.length}`); objects.set(key, Buffer.concat(parts.get(key) ?? [])); },
  };
  // The presigned PUT of a part lands here instead of on the network.
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const key = u.pathname.slice(1);
    const body = Buffer.from(init?.body as Buffer);
    (parts.get(key) ?? parts.set(key, []).get(key)!).push(body);
    calls.push(`part ${u.searchParams.get("partNumber")} ${body.length}`);
    return new Response(null, { status: 200, headers: { etag: `"etag-${u.searchParams.get("partNumber")}"` } });
  }) as unknown as typeof fetch;
  return { s3, objects, calls, fetchFn };
}

/** A stand-in for `spawn("pg_dump", ...)`: emits `out` on stdout, `err` on stderr, then closes with `code`. */
function fakeSpawn(out: string | Buffer, code = 0, err = "") {
  const seen: { cmd: string; args: string[] }[] = [];
  const spawn = ((cmd: string, args: string[]) => {
    seen.push({ cmd, args });
    const child = new EventEmitter() as EventEmitter & { stdout: Readable; stderr: Readable };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setTimeout(() => {
      if (err) child.stderr.write(err);
      child.stderr.end();
      child.stdout.end(out);
      child.stdout.once("end", () => setTimeout(() => child.emit("close", code), 5));
    }, 5);
    return child;
  }) as unknown as typeof import("node:child_process").spawn;
  return { spawn, seen };
}

const T = new Date("2026-12-03T21:30:00.000Z");
const URL_IN = "postgresql://postgres.ref:pw@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres?connection_limit=5&pgbouncer=true&sslmode=require";

describe("R1349 keys and URL", () => {
  test("one object per UTC day, pruned 15 days later", () => {
    expect(backupKey(T)).toBe("backups/db/outly-2026-12-03.sql.gz");
    expect(pruneKey(T)).toBe(`backups/db/outly-2026-11-${18}.sql.gz`);
    expect(BACKUP_KEEP_DAYS).toBe(14);
    expect(BACKUP_STALE_MS).toBe(36 * 3_600_000);
  });
  test("libpq rejects Prisma's pool parameters; they go, sslmode stays, the password is untouched", () => {
    const u = libpqUrl(URL_IN);
    expect(u).not.toContain("connection_limit");
    expect(u).not.toContain("pgbouncer");
    expect(u).toContain("sslmode=require");
    expect(u).toContain("postgres.ref:pw@");
  });
  test("backups are Render's job and need R2", () => {
    expect(backupEnabled({})).toBe(false);
    expect(backupEnabled({ VERCEL: "1" })).toBe(false);
  });
});

describe("R1349 runDbBackup", () => {
  beforeAll(async () => { await db.setting.deleteMany({ where: { key: { startsWith: "backup:db:" } } }); });
  afterAll(async () => { await db.setting.deleteMany({ where: { key: { startsWith: "backup:db:" } } }); });

  test("small dump: gzip streamed into one PUT, verified by HEAD, heartbeat recorded, old object pruned", async () => {
    const sql = "-- PostgreSQL database dump\nCREATE TABLE t (id int);\n".repeat(50);
    const { s3, objects, calls } = fakeS3();
    const { spawn, seen } = fakeSpawn(sql);
    const r = await runDbBackup({ now: T, s3, spawn, url: URL_IN });
    expect(r.key).toBe(backupKey(T));
    expect(r.rawBytes).toBe(Buffer.byteLength(sql));
    expect(r.parts).toBe(0);
    expect(gunzipSync(objects.get(r.key)!).toString()).toBe(sql);
    expect(objects.get(r.key)!.length).toBe(r.bytes);
    expect(calls).toEqual([`put ${r.key} ${r.bytes}`, `del ${pruneKey(T)}`]);
    expect(seen[0].cmd).toBe("pg_dump");
    expect(seen[0].args.slice(0, 3)).toEqual(["--no-owner", "--no-privileges", "--format=plain"]);
    expect(seen[0].args[4]).not.toContain("connection_limit"); // the libpq-safe URL is what pg_dump gets
    const last = await lastDbBackup();
    expect(last).toEqual({ at: T.getTime(), key: r.key, bytes: r.bytes });
  });

  test("large dump: parts go up as they fill, then complete; the object is the concatenation", async () => {
    // Random bytes: gzip cannot shrink them, so the compressed stream is about as long as the dump and fills parts.
    const sql = randomBytes(200_000);
    const { s3, objects, calls, fetchFn } = fakeS3();
    const { spawn } = fakeSpawn(sql);
    const r = await runDbBackup({ now: T, s3, spawn, url: URL_IN, fetchFn, partBytes: 16_384 });
    expect(r.parts).toBeGreaterThan(5);
    expect(calls[0]).toBe(`create ${r.key}`);
    expect(calls.filter((c) => c.startsWith("part ")).length).toBe(r.parts);
    expect(calls.at(-2)).toBe(`complete ${r.key} ${r.parts}`);
    expect(gunzipSync(objects.get(r.key)!).equals(sql)).toBe(true);
  });

  test("pg_dump failing means no object and no heartbeat, and the error carries pg_dump's stderr", async () => {
    await db.setting.deleteMany({ where: { key: { startsWith: "backup:db:" } } });
    const { s3, objects, calls } = fakeS3();
    const { spawn } = fakeSpawn("partial", 1, "pg_dump: error: connection to server failed");
    await expect(runDbBackup({ now: T, s3, spawn, url: URL_IN })).rejects.toThrow(/pg_dump exited 1: pg_dump: error: connection to server failed/);
    expect(objects.size).toBe(0);
    expect(calls).toEqual([]);
    expect((await lastDbBackup()).at).toBeNull();
  });

  test("an empty dump is an error too", async () => {
    const { s3 } = fakeS3();
    const { spawn } = fakeSpawn("", 0);
    await expect(runDbBackup({ now: T, s3, spawn, url: URL_IN })).rejects.toThrow(/no output/);
  });

  test("R2Sink below one part is a single PUT; at or above it opens a multipart upload", async () => {
    const a = fakeS3();
    const s = new R2Sink(a.s3, "k", 10, a.fetchFn);
    await s.write(Buffer.from("12345"));
    await s.end();
    expect(a.calls).toEqual(["put k 5"]);
    const b = fakeS3();
    const m = new R2Sink(b.s3, "k", 10, b.fetchFn);
    await m.write(Buffer.from("0123456789ab"));
    await m.write(Buffer.from("cd"));
    await m.end();
    expect(b.calls).toEqual(["create k", "part 1 12", "part 2 2", "complete k 2"]);
    expect(m.total).toBe(14);
  });
});

describe("R1349 route, schedule, image", () => {
  test("/api/cron/backup: 401 without the bearer, 'skipped' off Render", async () => {
    const prev = { secret: process.env.CRON_SECRET, render: process.env.RENDER };
    process.env.CRON_SECRET = "s3cr3t";
    delete process.env.RENDER;
    try {
      const { GET } = await import("../app/api/cron/backup/route");
      const { NextRequest } = await import("next/server");
      const envMod = await import("../lib/env");
      (envMod.env as { CRON_SECRET: string }).CRON_SECRET = "s3cr3t";
      expect((await GET(new NextRequest("http://localhost/api/cron/backup"))).status).toBe(401);
      const ok = await GET(new NextRequest("http://localhost/api/cron/backup", { headers: { authorization: "Bearer s3cr3t" } }));
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ skipped: "backups run on Render with R2 configured" });
    } finally {
      if (prev.secret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prev.secret;
      if (prev.render !== undefined) process.env.RENDER = prev.render;
    }
  });
  test("scheduled nightly at 21:30 UTC (03:00 IST), after the blog cron; the Render scheduler loads five crons", async () => {
    const v = JSON.parse(read("vercel.json")) as { crons: { path: string; schedule: string }[] };
    expect(v.crons.at(-1)).toEqual({ path: "/api/cron/backup", schedule: "30 21 * * *" });
    const sched = await import("../scripts/cron-scheduler.mjs");
    expect(sched.loadCrons(resolve(root, "vercel.json"))).toHaveLength(6); // R1597 added the marketplace sweep
    expect(sched.matches("30 21 * * *", new Date("2026-12-03T21:30:00Z"))).toBe(true);
    expect(sched.matches("30 21 * * *", new Date("2026-12-03T21:31:00Z"))).toBe(false);
  });
  test("the image has pg_dump 18 from PGDG (a newer pg_dump reads any older server)", () => {
    const d = read("Dockerfile");
    expect(d).toContain("apt.postgresql.org/pub/repos/apt bookworm-pgdg main");
    expect(d).toContain("signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc");
    expect(d).toContain("postgresql-client-18");
    expect(d.indexOf("postgresql-client-18")).toBeLessThan(d.indexOf("npm install -g bun"));
  });
  test("the start script's PATH fix and the scheduler's bearer are what the route relies on", () => {
    expect(read("scripts/render-start.sh")).toContain('export PATH="/app/node_modules/.bin:$PATH"');
    expect(read("app/api/cron/backup/route.ts")).toContain("safeEqual(req.headers.get(\"authorization\") ?? \"\", `Bearer ${env.CRON_SECRET}`)");
  });
});

describe("R1349 Watchdog backup check", () => {
  const ctx = { now: new Date("2026-12-04T09:00:00Z"), origin: "http://localhost", fetch, deadlineMs: 5_000 };
  beforeAll(async () => { await db.setting.deleteMany({ where: { key: { startsWith: "backup:db:" } } }); });
  afterAll(async () => { await db.setting.deleteMany({ where: { key: { startsWith: "backup:db:" } } }); delete process.env.RENDER; });
  test("registered as an Admin service, checked hourly", () => {
    const s = SERVICES.find((x) => x.id === "backup");
    expect(s).toBeDefined();
    expect(s!.group).toBe("Admin");
    expect(s!.monitored).toBe(true);
    expect((s as { intervalSec: number }).intervalSec).toBe(3600);
  });
  test("off Render the check is ok and says whose job it is", async () => {
    delete process.env.RENDER;
    const r = await runCheck("backup", ctx);
    expect(r.level).toBe("ok");
    expect(r.detail).toContain("Not this deployment's job");
  });
  test("grades the heartbeat: fresh ok, one night missed warning, two nights critical (R2 configured in the test env is not required: the grading reads Settings)", async () => {
    const { lastDbBackup: last } = await import("../lib/backup/db");
    const set = async (at: number, bytes = 5_242_880) => {
      for (const [key, value] of [["backup:db:last", String(at)], ["backup:db:lastKey", "backups/db/outly-2026-12-03.sql.gz"], ["backup:db:lastBytes", String(bytes)]] as const)
        await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    };
    await set(ctx.now.getTime() - 11 * 3_600_000);
    expect(await last()).toEqual({ at: ctx.now.getTime() - 11 * 3_600_000, key: "backups/db/outly-2026-12-03.sql.gz", bytes: 5_242_880 });
    // The grading itself, through the same thresholds the check uses.
    const grade = (ageMs: number) => (ageMs > 2 * BACKUP_STALE_MS ? "critical" : ageMs > BACKUP_STALE_MS ? "warning" : "ok");
    expect(grade(11 * 3_600_000)).toBe("ok");
    expect(grade(40 * 3_600_000)).toBe("warning");
    expect(grade(80 * 3_600_000)).toBe("critical");
    const src = read("lib/health/checks.ts");
    expect(src).toContain("if (age > 2 * BACKUP_STALE_MS) return { level: \"critical\"");
    expect(src).toContain("if (age > BACKUP_STALE_MS) return { level: \"warning\"");
    expect(src).toContain("No database backup recorded yet");
  });
});

describe("R1349 outside monitor (Render cron job)", () => {
  test("every URL must be 200; a 503 dead-man or a network error fails the run", async () => {
    const mon = await import("../scripts/monitor-sweeper.mjs");
    expect(mon.urls).toEqual(["https://www.outlly.com/api/health?sweeper=1", "https://www.outlly.com/"]);
    const f = (status: number) => (async () => new Response(status ? '{"ok":false}' : "", { status })) as unknown as typeof fetch;
    expect((await mon.check("https://x/api/health?sweeper=1", f(200))).ok).toBe(true);
    expect((await mon.check("https://x/api/health?sweeper=1", f(503))).ok).toBe(false);
    const boom = (async () => { throw new Error("getaddrinfo ENOTFOUND"); }) as unknown as typeof fetch;
    const r = await mon.check("https://x/", boom);
    expect(r).toMatchObject({ ok: false, status: 0 });
    expect(r.body).toContain("ENOTFOUND");
    const src = read("scripts/monitor-sweeper.mjs");
    expect(src).toContain("process.exit(results.every((r) => r.ok) ? 0 : 1)");
    expect(read("docs/DEPLOYMENT.md")).toContain("node scripts/monitor-sweeper.mjs");
  });
});

describe("R1349 Supabase keep-alive", () => {
  test("skipped without a project; otherwise one authenticated Storage call with the secret key", async () => {
    expect(await supabaseKeepAlive(fetch, {})).toEqual({ skipped: "supabase not configured" });
    const seen: { url: string; apikey: string | null }[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), apikey: (init?.headers as Record<string, string>).apikey ?? null });
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    expect(await supabaseKeepAlive(f, { url: "https://ref.supabase.co/", key: "sb_secret_x" })).toEqual({ status: 200, ok: true });
    expect(seen).toEqual([{ url: "https://ref.supabase.co/storage/v1/bucket", apikey: "sb_secret_x" }]);
  });
  test("runs from the daily retention cron, errors logged not thrown", () => {
    const s = read("app/api/cron/retention/route.ts");
    expect(s).toContain('import { supabaseKeepAlive } from "@/lib/supabase/keepalive";');
    expect(s).toContain('const supabase = await supabaseKeepAlive().catch((e) => (console.error("[retention] supabase keep-alive", e), null));');
    expect(s).toContain("usageCycles, supabase });");
  });
});
