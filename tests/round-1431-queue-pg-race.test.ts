/**
 * R1431, opt in: the settle's Serializable guarantee on a real Postgres. SQLite has one writer at a time, so the main
 * suite (round-1431-queue-booking) can't show that the isolation level is what keeps two queued posts off one slot.
 * This runs the settle's statement shapes (a write of the post's own row first, its time, a read of every other post
 * that holds a time, a conditional move) from two connections at once, many rounds over: at SERIALIZABLE no round may
 * end with both posts on one slot.
 *
 * Skipped unless R1431_PG_URL names a Postgres database you can create and drop a scratch table in, for example
 * R1431_PG_URL=postgres://user:pass@localhost:5432/scratch. Only a database on this machine (localhost or 127.0.0.1)
 * is accepted. It makes one table, named r1431_race_<time>, and drops it.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";

const URL_ = process.env.R1431_PG_URL;
const BASE = Date.parse("2030-01-01T00:00:00Z");
const HOUR = 3_600_000;
const TAKEN_WITHIN = 150_000;
const slot = (k: number) => new Date(BASE + k * HOUR);
const nextOpen = (taken: number[]) => {
  for (let k = 0; k < 100; k++) if (!taken.some((t) => Math.abs(t - slot(k).getTime()) < TAKEN_WITHIN)) return slot(k);
  throw new Error("no open slot");
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const conflict = (e: unknown) => {
  const x = e as { errno?: string; code?: string; message?: string };
  return x.errno === "40001" || x.errno === "40P01" || x.code === "40001" || x.code === "40P01" || /could not serialize|deadlock/i.test(String(x.message));
};

function localOnly(url: string) {
  const host = new URL(url).hostname;
  if (host !== "localhost" && host !== "127.0.0.1")
    throw new Error(`R1431_PG_URL must point at a scratch database on this machine (localhost or 127.0.0.1), not "${host}".`);
  return url;
}

describe.skipIf(!URL_)("R1431 settle on Postgres (opt in: R1431_PG_URL)", () => {
  const sql = URL_ ? new SQL(localOnly(URL_), { max: 10 }) : (null as unknown as SQL);
  const table = `r1431_race_${Date.now()}`;
  afterAll(async () => {
    if (!URL_) return;
    try {
      await sql.unsafe(`drop table if exists ${table}`);
    } finally {
      await sql.close();
    }
  });

  async function settle(id: string, owner: string, level: string, stats: { aborts: number }) {
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        await sql.begin(`isolation level ${level}`, async (tx) => {
          const mine = await tx.unsafe(`update ${table} set status = 'scheduled' where id = $1 and owner = $2 and status = 'scheduled' returning id`, [id, owner]);
          if (!mine.length) throw new Error("lost the row");
          const [{ at }] = await tx.unsafe(`select at from ${table} where id = $1`, [id]);
          await pause(Math.random() * 15);
          const taken = (await tx.unsafe(`select at from ${table} where owner = $1 and id <> $2 and status in ('scheduled', 'publishing')`, [owner, id])).map((r: { at: Date }) => new Date(r.at).getTime());
          const cur = new Date(at).getTime();
          if (taken.some((t: number) => Math.abs(t - cur) < TAKEN_WITHIN)) await tx.unsafe(`update ${table} set at = $1 where id = $2`, [nextOpen(taken), id]);
          await pause(Math.random() * 15);
        });
        return;
      } catch (e) {
        if (!conflict(e)) throw e;
        stats.aborts++;
        await pause(5 + Math.random() * 30);
      }
    }
    throw new Error("settle gave up");
  }

  async function rounds(level: string, n: number) {
    const stats = { aborts: 0, shared: 0 };
    for (let i = 0; i < n; i++) {
      const owner = `${level.replace(/\s/g, "-")}-${i}`;
      await sql.unsafe(`insert into ${table} (id, owner, status, at) values ($1, $3, 'scheduled', $4), ($2, $3, 'scheduled', $4)`, [`${owner}-a`, `${owner}-b`, owner, slot(0)]);
      await Promise.all([settle(`${owner}-a`, owner, level, stats), settle(`${owner}-b`, owner, level, stats)]);
      const [x, y] = (await sql.unsafe(`select at from ${table} where owner = $1`, [owner])).map((r: { at: Date }) => new Date(r.at).getTime());
      if (Math.abs(x - y) < TAKEN_WITHIN) stats.shared++;
    }
    return stats;
  }

  test("SERIALIZABLE: two settles at once never leave both posts on one slot (READ COMMITTED shown for contrast)", async () => {
    await sql.unsafe(`create table ${table} (id text primary key, owner text not null, status text not null, at timestamptz not null)`);
    const serializable = await rounds("serializable", 100);
    const readCommitted = await rounds("read committed", 100);
    console.log("[r1431 pg race]", { serializable, readCommitted });
    expect(serializable.shared).toBe(0);
    // Timing based, so only noted: with no abort at all the two settles never overlapped and this round proved little.
    if (serializable.aborts === 0) console.log("[r1431 pg race] note: no serialization abort happened; rerun for a real overlap.");
  }, 300_000);
});
