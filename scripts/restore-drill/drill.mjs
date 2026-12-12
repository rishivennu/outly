// Restore drill for the nightly pg_dump (lib/backup/db.ts, runbook docs/BACKUPS.md).
//   bun scripts/restore-drill/drill.mjs local                       fixture drill in a throwaway Postgres on 127.0.0.1
//   bun scripts/restore-drill/drill.mjs restore <dump.sql[.gz]>     load a dump into RESTORE_DRILL_URL, then verify
//   bun scripts/restore-drill/drill.mjs verify                      read-only checks on RESTORE_DRILL_URL
// Flags: --expect <file.json>, --psql (load with psql 18+ instead of the built-in loader), --keep-going (psql only).
// Writes go only to RESTORE_DRILL_URL, and only when it is empty, on this machine (or the host named in
// RESTORE_DRILL_REMOTE_HOST), and not the database or Supabase project of any production URL in the environment.
// Output is table names, row counts, newest timestamps and hashes: never row contents or credentials.
import { SQL } from "bun";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";

const HERE = import.meta.dir;
export const FIXTURE = join(HERE, "fixture.sql");
export const FIXTURE_EXPECT = join(HERE, "fixture.expect.json");
export const PROD_URL_VARS = ["DATABASE_URL", "DIRECT_URL", "POSTGRES_URL", "POSTGRES_URL_NON_POOLING", "POSTGRES_PRISMA_URL", "PRISMA_DATABASE_URL", "SUPABASE_DB_URL"];
export const DEFAULT_EXPECT = { required: ["User", "Post", "Setting"], minRows: { User: 1 } };
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const DUMP_TRAILER = "-- PostgreSQL database dump complete";
const BATCH = 200;

export class DrillError extends Error {}

const parse = (raw) => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};
const isPg = (u) => Boolean(u) && /^postgres(ql)?:$/.test(u.protocol);
const dbName = (u) => decodeURIComponent(u.pathname.slice(1)) || "postgres";
const hostName = (u) => u.hostname.toLowerCase().replace(/\.$/, "");
const identity = (u) => `${hostName(u)}:${u.port || "5432"}/${dbName(u)}`;
export const describeUrl = (u) => `${u.hostname}:${u.port || "5432"}/${dbName(u)}`;
export const scrub = (s) => String(s).replace(/postgres(ql)?:\/\/\S+/gi, "postgres://…").slice(0, 300);

/** Supabase names the project in the pooler user (`postgres.<ref>`) or the direct host (`db.<ref>.supabase.co`). */
export function supabaseRef(u) {
  const m = /^[\w-]+\.([a-z0-9]{20})$/i.exec(decodeURIComponent(u.username)) ?? /^db\.([a-z0-9]{20})\.supabase\.co$/i.exec(u.hostname);
  return m ? m[1].toLowerCase() : null;
}

export function checkTarget(raw, env = process.env) {
  if (!raw) return { ok: false, reason: "Set RESTORE_DRILL_URL to the scratch database (never a production URL)" };
  const u = parse(raw);
  if (!isPg(u)) return { ok: false, reason: "RESTORE_DRILL_URL must be a postgres:// URL" };
  if ([...u.searchParams].some(([key, value]) => key !== "sslmode" || !/^(disable|allow|prefer|require|verify-ca|verify-full)$/.test(value)))
    return { ok: false, reason: "Only the sslmode connection parameter is allowed in RESTORE_DRILL_URL" };
  const host = hostName(u);
  const local = LOOPBACK.has(host);
  for (const name of PROD_URL_VARS) {
    const p = parse(env[name] ?? "");
    if (!isPg(p)) continue;
    if (identity(p) === identity(u) && (!supabaseRef(p) || supabaseRef(p) === supabaseRef(u))) return { ok: false, reason: `RESTORE_DRILL_URL is the same database as ${name}` };
    const ref = supabaseRef(p);
    const targetRef = supabaseRef(u);
    if (ref && targetRef === ref) return { ok: false, reason: `RESTORE_DRILL_URL is in the same Supabase project as ${name}` };
    // A shared Supabase pooler host serves many projects, so a different project ref is a different database.
    if (!local && hostName(p) === host && !(ref && targetRef)) return { ok: false, reason: `RESTORE_DRILL_URL is on the same server as ${name}` };
  }
  if (!local && (env.RESTORE_DRILL_REMOTE_HOST ?? "").toLowerCase() !== host)
    return { ok: false, reason: `${host} is not this machine: set RESTORE_DRILL_REMOTE_HOST=${host} to confirm it is a scratch server` };
  return { ok: true, url: u };
}

export function decodeCopyField(f) {
  if (f === "\\N") return null;
  return f.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_, e) => {
    if (e.length > 1 && e[0] === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" }[e] ?? e;
  });
}

export const literal = (v) => (v === null ? "NULL" : `'${v.replaceAll("'", "''")}'`);
export const dumpComplete = (text) => text.trimEnd().split("\n").slice(-6).some((l) => l.trim() === DUMP_TRAILER);

/** A plain pg_dump as SQL chunks and COPY blocks; the psql-only lines pg_dump writes (\restrict, \unrestrict, \connect) are dropped. */
export function* segments(text) {
  const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  let buf = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^COPY (.+?)(?: \((.*)\))? FROM stdin;$/.exec(lines[i]);
    if (!m) {
      if (!/^\\(restrict|unrestrict|connect)\b/.test(lines[i])) buf.push(lines[i]);
      continue;
    }
    if (buf.some((l) => l.trim() && !l.startsWith("--"))) yield { sql: buf.join("\n") };
    buf = [];
    const rows = [];
    for (i++; i < lines.length && lines[i] !== "\\."; i++) rows.push(lines[i].split("\t").map(decodeCopyField));
    if (i >= lines.length) throw new DrillError(`COPY ${m[1]} has no closing \\. line: truncated dump`);
    yield { table: m[1], columns: m[2] ?? null, rows };
  }
  if (buf.some((l) => l.trim() && !l.startsWith("--"))) yield { sql: buf.join("\n") };
}

export function insertStatements(seg) {
  const head = `INSERT INTO ${seg.table}${seg.columns ? ` (${seg.columns})` : ""} VALUES\n`;
  const out = [];
  for (let i = 0; i < seg.rows.length; i += BATCH) out.push(head + seg.rows.slice(i, i + BATCH).map((r) => `(${r.map(literal).join(", ")})`).join(",\n"));
  return out;
}

export function readDump(file) {
  const buf = readFileSync(file);
  return (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString("utf8");
}

const connect = (u) => new SQL({ url: u.toString(), max: 1, connectionTimeout: 20 });
const ident = (t) => `"${t.replaceAll('"', '""')}"`;

export async function assertEmpty(sql) {
  const [{ n }] = await sql`select count(*)::int as n from pg_catalog.pg_tables where schemaname = 'public'`;
  const [{ s }] = await sql`select count(*)::int as s from pg_catalog.pg_tables where tablename in ('User', 'Post', 'Setting')`;
  if (n || s) throw new DrillError(`scratch database is not empty (${n} table(s) in public): restore only into a fresh database`);
}

async function loadBuiltin(sql, text) {
  await sql.begin(async (tx) => {
    for (const seg of segments(text)) {
      if ("sql" in seg) await tx.unsafe(seg.sql).simple();
      else for (const stmt of insertStatements(seg)) await tx.unsafe(stmt).simple();
    }
  });
}

export function psqlInvocation(u, keepGoing) {
  const noPassword = new URL(u.toString());
  noPassword.password = "";
  const args = ["-X", "-q", "-v", `ON_ERROR_STOP=${keepGoing ? 0 : 1}`, ...(keepGoing ? [] : ["--single-transaction"]), "-d", noPassword.toString(), "-f", "-"];
  return { args, env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password), PGCONNECT_TIMEOUT: "20" } };
}

async function loadPsql(u, text, keepGoing) {
  const { args, env } = psqlInvocation(u, keepGoing);
  const child = spawn("psql", args, { env, stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const code = await new Promise((res, rej) => {
    child.on("error", rej);
    child.on("close", (c) => res(c ?? 1));
    child.stdin.on("error", () => {}); // psql reports setup/load errors through its exit status and stderr.
    child.stdin.end(text);
  });
  const errors = stderr.split("\n").filter((l) => /\bERROR:/.test(l)).length;
  // psql errors can quote row values, so the detail stays in a local file and only the count is printed.
  const log = join(tmpdir(), `restore-drill-psql-${Date.now()}.log`);
  writeFileSync(log, stderr, { mode: 0o600, flag: "wx" });
  if (code !== 0) throw new DrillError(`psql exited ${code} with ${errors} error(s); detail in ${log}`);
  return { psqlErrors: errors, psqlLog: log };
}

export async function verify(sql, expect = DEFAULT_EXPECT) {
  return sql.begin("read only", async (tx) => {
    const tables = {};
    const failures = [];
    const names = (await tx`select tablename from pg_catalog.pg_tables where schemaname = 'public' order by tablename`).map((r) => r.tablename);
    const dated = new Set(
      (await tx`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'createdAt'`).map((r) => r.table_name),
    );
    for (const t of names) {
      const [{ n }] = await tx.unsafe(`select count(*)::int as n from public.${ident(t)}`);
      const row = { rows: n };
      if (dated.has(t)) row.newest = (await tx.unsafe(`select max("createdAt")::text as m from public.${ident(t)}`))[0].m;
      if (expect.md5?.[t] !== undefined)
        row.md5 = (await tx.unsafe(`select md5(coalesce(string_agg(x::text, E'\\n' order by x::text), '')) as h from public.${ident(t)} x`))[0].h;
      tables[t] = row;
    }
    let heartbeat = null;
    if (names.includes("Setting")) {
      const rows = await tx.unsafe(`select key, value from public."Setting" where key in ('backup:db:last', 'backup:db:lastKey')`);
      const v = (k) => rows.find((r) => r.key === k)?.value ?? null;
      const at = v("backup:db:last");
      heartbeat = { at: at && /^\d+$/.test(at) ? new Date(Number(at)).toISOString() : null, keyDate: /(\d{4}-\d{2}-\d{2})/.exec(v("backup:db:lastKey") ?? "")?.[1] ?? null };
    }
    for (const t of expect.required ?? []) if (!tables[t]) failures.push(`missing table ${t}`);
    for (const [t, min] of Object.entries(expect.minRows ?? {})) if ((tables[t]?.rows ?? 0) < min) failures.push(`${t}: ${tables[t]?.rows ?? 0} rows, want at least ${min}`);
    for (const [t, want] of Object.entries(expect.rows ?? {})) if (tables[t]?.rows !== want) failures.push(`${t}: ${tables[t]?.rows ?? "no"} rows, want ${want}`);
    for (const [t, want] of Object.entries(expect.newest ?? {})) if (tables[t]?.newest !== want) failures.push(`${t}: newest ${tables[t]?.newest ?? "none"}, want ${want}`);
    for (const [t, want] of Object.entries(expect.md5 ?? {})) if (tables[t]?.md5 !== want) failures.push(`${t}: content hash differs`);
    if (expect.heartbeatKeyDate && heartbeat?.keyDate !== expect.heartbeatKeyDate) failures.push(`backup heartbeat ${heartbeat?.keyDate ?? "missing"}, want ${expect.heartbeatKeyDate}`);
    return { ok: failures.length === 0, tableCount: names.length, tables, heartbeat, failures };
  });
}

function guarded(raw, env) {
  const t = checkTarget(raw, env);
  if (!t.ok) throw new DrillError(t.reason);
  return t.url;
}

export async function restore(raw, text, { env = process.env, psql = false, keepGoing = false, expect = DEFAULT_EXPECT } = {}) {
  const u = guarded(raw, env);
  if (keepGoing && !psql) throw new DrillError("--keep-going needs --psql");
  if (!dumpComplete(text)) throw new DrillError(`no "${DUMP_TRAILER}" line at the end: truncated, or not a plain pg_dump`);
  const sql = connect(u);
  try {
    await assertEmpty(sql);
    const t = Date.now();
    const loaded = psql ? await loadPsql(u, text, keepGoing) : (await loadBuiltin(sql, text), {});
    const loadMs = Date.now() - t;
    return { target: describeUrl(u), loadMs, ...loaded, ...(await verify(sql, expect)) };
  } finally {
    await sql.close();
  }
}

export async function verifyOnly(raw, { env = process.env, expect = DEFAULT_EXPECT } = {}) {
  const u = guarded(raw, env);
  const sql = connect(u);
  try {
    return { target: describeUrl(u), ...(await verify(sql, expect)) };
  } finally {
    await sql.close();
  }
}

const exe = (n) => (process.platform === "win32" ? `${n}.exe` : n);

/** Postgres server binaries: RESTORE_DRILL_PG_BIN, then PATH, then an embedded-postgres copy in node_modules or bun's cache. */
export function findPgBin(env = process.env) {
  const dirs = [];
  if (env.RESTORE_DRILL_PG_BIN) dirs.push(env.RESTORE_DRILL_PG_BIN);
  const onPath = Bun.which("initdb");
  if (onPath) dirs.push(dirname(onPath));
  for (const base of [resolve(HERE, "../../node_modules/@embedded-postgres"), join(homedir(), ".bun/install/cache/@embedded-postgres")]) {
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base)) dirs.push(join(base, d, "native", "bin"));
  }
  return dirs.find((d) => existsSync(join(d, exe("initdb"))) && existsSync(join(d, exe("pg_ctl")))) ?? null;
}

const freePort = () =>
  new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });

/** `detached`: the postmaster inherits pg_ctl's handles, so any pipe would stay open until the server stops. */
function run(bin, name, args, { detached = false, log } = {}) {
  const r = spawnSync(join(bin, exe(name)), args, { stdio: detached ? "ignore" : ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 120_000 });
  if (r.status === 0) return;
  const detail = detached && log && existsSync(log) ? readFileSync(log, "utf8").slice(-600) : (r.stderr ?? "");
  throw new DrillError(`${name} failed (${r.status ?? r.error?.message}): ${scrub(detail)}`);
}

/** Fixture drill end to end in a Postgres that exists only for this run: initdb, restore, verify, prove the empty-target guard, delete. */
export async function localDrill({ bin, env = process.env, dump = FIXTURE, expect = JSON.parse(readFileSync(FIXTURE_EXPECT, "utf8")), inspect } = {}) {
  if (!bin) throw new DrillError("No Postgres server binaries found: set RESTORE_DRILL_PG_BIN to a folder with initdb and pg_ctl");
  const dir = mkdtempSync(join(tmpdir(), "outlly-restore-drill-"));
  const data = join(dir, "data");
  const port = await freePort();
  const opts = `-p ${port} -c listen_addresses=127.0.0.1${process.platform === "win32" ? "" : ` -k ${dir}`}`;
  try {
    run(bin, "initdb", ["-D", data, "-U", "drill", "-A", "trust", "-E", "UTF8", "--no-locale"]);
    const log = join(dir, "server.log");
    run(bin, "pg_ctl", ["-D", data, "-l", log, "-o", opts, "-w", "-t", "60", "start"], { detached: true, log });
    const url = `postgres://drill@127.0.0.1:${port}/postgres`;
    const text = readDump(dump);
    const result = await restore(url, text, { env, expect });
    let secondRestoreRefused = false;
    try {
      await restore(url, text, { env, expect });
    } catch (e) {
      secondRestoreRefused = e instanceof DrillError && /not empty/.test(e.message);
    }
    if (inspect) await inspect(url);
    return { ...result, target: "throwaway local Postgres", secondRestoreRefused, ok: result.ok && secondRestoreRefused };
  } finally {
    if (existsSync(join(data, "postmaster.pid"))) spawnSync(join(bin, exe("pg_ctl")), ["-D", data, "-m", "fast", "-w", "-t", "60", "stop"], { stdio: "ignore", timeout: 90_000 });
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

function flag(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  args.splice(i, 1);
  return true;
}
function option(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}

if (import.meta.main) {
  const [cmd, ...args] = process.argv.slice(2);
  const expectFile = option(args, "--expect");
  const psql = flag(args, "--psql") ?? false;
  const keepGoing = flag(args, "--keep-going") ?? false;
  const target = process.env.RESTORE_DRILL_URL;
  try {
    const expect = expectFile ? JSON.parse(readFileSync(expectFile, "utf8")) : undefined;
    let r;
    if (cmd === "local") r = await localDrill({ bin: findPgBin(), ...(expect ? { expect } : {}) });
    else if (cmd === "restore" && args[0]) r = await restore(target, readDump(args[0]), { psql, keepGoing, ...(expect ? { expect } : {}) });
    else if (cmd === "verify") r = await verifyOnly(target, expect ? { expect } : {});
    else {
      console.error("usage: bun scripts/restore-drill/drill.mjs local | restore <dump.sql[.gz]> | verify  [--expect f.json] [--psql [--keep-going]]");
      process.exit(2);
    }
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error(`[restore-drill] ${e instanceof DrillError ? e.message : scrub(e?.message ?? e)}`);
    process.exit(e instanceof DrillError ? 3 : 1);
  }
}
