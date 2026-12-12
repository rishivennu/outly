import { HITS_KEPT, MAX_PATH, cleanPath, dayKey, fingerprintOf, fromArgs, scrub, type ErrorInput } from "./core";

/**
 * R1460: the database side of Admin, Errors. recordError() only adds to a small in-memory batch; a timer writes the
 * batch every few seconds, one row per bug (ErrorGroup), a count per day (ErrorDay) and the last few occurrences
 * (ErrorHit). Saving an error can never throw, never wait on a request, and never log itself into a loop. If the
 * database is away the batch is dropped (the log line still went out as before).
 */

const FLUSH_MS = 5_000;
const MAX_GROUPS = 100; // per batch; more distinct bugs than that in 5 s are counted as dropped
/** R1460 review: anyone can report a browser error, so browser reports get their own share of a batch and never crowd out the server's. */
const MAX_BROWSER = 20;
const SAMPLES = 3; // occurrences kept per group per batch
/** New kinds of browser error per hour, counted in the database so every process and instance shares the cap. */
const NEW_BROWSER_PER_HOUR = 60;

type Hit = { at: Date; path: string | null; digest: string | null; userId: string | null };
type Pending = { input: ErrorInput; first: Date; last: Date; count: number; hits: Hit[] };
type State = { buf: Map<string, Pending>; timer: ReturnType<typeof setTimeout> | null; flushing: boolean; dropped: number; warnedAt: number; installed: boolean; orig: ((...a: unknown[]) => void) | null; nb?: number };

const g = globalThis as unknown as { __outllyErrors?: State };
const st: State = (g.__outllyErrors ??= { buf: new Map(), timer: null, flushing: false, dropped: 0, warnedAt: 0, installed: false, orig: null, nb: 0 });

/** The real console.error, so our own failures are logged without being recorded. */
const say = (...a: unknown[]) => (st.orig ?? console.error)(...a);

export function recordError(e: ErrorInput) {
  try {
    const at = e.at ?? new Date();
    const input: ErrorInput = { ...e, title: scrub(e.title || "Error", 300), stack: e.stack ? scrub(e.stack) : null, path: cleanPath(e.path), digest: e.digest ? String(e.digest).slice(0, 64) : null, source: String(e.source || "unknown").slice(0, 40) };
    const fp = fingerprintOf(input);
    let p = st.buf.get(fp);
    if (!p) {
      const browser = input.kind === "browser";
      if (st.buf.size >= MAX_GROUPS || (browser && (st.nb ?? 0) >= MAX_BROWSER)) {
        st.dropped++;
        return;
      }
      if (browser) st.nb = (st.nb ?? 0) + 1;
      p = { input, first: at, last: at, count: 0, hits: [] };
      st.buf.set(fp, p);
    }
    p.count++;
    if (at > p.last) p.last = at;
    if (p.hits.length < SAMPLES) p.hits.push({ at, path: input.path ?? null, digest: input.digest ?? null, userId: e.userId ?? null });
    if (!st.timer) {
      st.timer = setTimeout(() => void flushErrors(), FLUSH_MS);
      (st.timer as { unref?: () => void }).unref?.();
    }
  } catch {
    /* never let reporting an error become one */
  }
}

/** Write the batch now (the timer calls this; tests and shutdown may too). */
export async function flushErrors() {
  if (st.timer) clearTimeout(st.timer);
  st.timer = null;
  if (st.flushing || st.buf.size === 0) return { groups: 0 };
  st.flushing = true;
  const batch = [...st.buf];
  st.buf.clear();
  st.nb = 0;
  let groups = 0;
  try {
    const { db } = await import("../db");
    const quota: { left: number | null } = { left: null };
    // R1460 review: one bug that can't be saved (a race, a row swept a moment ago) never takes the rest of the batch with it.
    for (const [fingerprint, p] of batch) {
      try {
        if (await saveGroup(db, fingerprint, p, quota)) groups++;
      } catch (e) {
        warn(e);
      }
    }
  } catch (e) {
    warn(e);
  } finally {
    st.flushing = false;
    if (st.buf.size && !st.timer) {
      st.timer = setTimeout(() => void flushErrors(), FLUSH_MS);
      (st.timer as { unref?: () => void }).unref?.();
    }
  }
  return { groups };
}

function warn(e: unknown) {
  if (Date.now() - st.warnedAt > 60_000) {
    st.warnedAt = Date.now();
    say("[errors] could not save the error batch:", e instanceof Error ? e.message : String(e));
  }
}

/** R1460 review: an upsert that lost a race with another process (P2002, the row was made a moment ago) finds the row the second time. */
async function upsertOnce<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if ((e as { code?: string } | null)?.code === "P2002") return run();
    throw e;
  }
}

type Db = (typeof import("../db"))["db"];
async function saveGroup(db: Db, fingerprint: string, p: Pending, quota: { left: number | null }) {
      const { input } = p;
      const had = await db.errorGroup.findUnique({ where: { fingerprint }, select: { id: true, resolvedAt: true } });
      // A bug marked fixed that happens again after that is open again, flagged "Back again".
      const back = !!had?.resolvedAt && p.last > had.resolvedAt;
      if (!had && input.kind === "browser") {
        quota.left ??= NEW_BROWSER_PER_HOUR - (await db.errorGroup.count({ where: { kind: "browser", firstSeen: { gt: new Date(Date.now() - 3_600_000) } } }));
        if (quota.left <= 0) {
          st.dropped++;
          return false;
        }
        quota.left--;
      }
      const row = had
        ? await db.errorGroup.update({
            where: { id: had.id },
            data: { count: { increment: p.count }, lastSeen: p.last, title: input.title, ...(input.stack ? { stack: input.stack } : {}), ...(input.path ? { path: input.path } : {}), ...(back ? { resolvedAt: null, resolvedBy: null, reopenedAt: p.last } : {}) },
            select: { id: true },
          })
        : await upsertOnce(() =>
            db.errorGroup.upsert({
              where: { fingerprint },
              create: { fingerprint, kind: input.kind, source: input.source, title: input.title, stack: input.stack ?? null, path: input.path ?? null, count: p.count, firstSeen: p.first, lastSeen: p.last },
              update: { count: { increment: p.count }, lastSeen: p.last },
              select: { id: true },
            }),
          );
      const day = dayKey(p.last);
      await upsertOnce(() => db.errorDay.upsert({ where: { groupId_day: { groupId: row.id, day } }, create: { groupId: row.id, day, count: p.count }, update: { count: { increment: p.count } } }));
      const users = [...new Set(p.hits.map((h) => h.userId).filter((x): x is string => !!x))];
      const known = users.length ? new Set((await db.user.findMany({ where: { id: { in: users } }, select: { id: true } })).map((u) => u.id)) : new Set<string>();
      await db.errorHit.createMany({ data: p.hits.map((h) => ({ groupId: row.id, at: h.at, path: h.path?.slice(0, MAX_PATH) ?? null, digest: h.digest, userId: h.userId && known.has(h.userId) ? h.userId : null })) });
      const edge = await db.errorHit.findFirst({ where: { groupId: row.id }, orderBy: { at: "desc" }, skip: HITS_KEPT - 1, select: { at: true } });
      if (edge) await db.errorHit.deleteMany({ where: { groupId: row.id, at: { lt: edge.at } } });
      return true;
}

/** How many distinct bugs did not fit a batch since start (shown on the page if any). */
export const droppedErrors = () => st.dropped;

/**
 * Every console.error("[tag]", ...) on this server is also recorded. Installed once per process by
 * instrumentation-node.ts (the web server) and workers/index.ts. Untagged calls (React, libraries) are left alone,
 * "[request-error]" is recorded with its path by onRequestError itself, and ERRORS_CAPTURE=0 turns it off.
 */
export function installErrorCapture() {
  if (st.installed || process.env.ERRORS_CAPTURE === "0") return false;
  st.installed = true;
  const orig = console.error.bind(console);
  st.orig = orig;
  console.error = (...args: unknown[]) => {
    orig(...args);
    // R1460 review: lines logged while a batch is being saved are recorded too (they join the next batch). The save
    // itself only logs through say(), and an "[errors]" line is never recorded, so this can't loop.
    try {
      const x = fromArgs(args);
      if (x && x.source !== "request-error" && x.source !== "errors") recordError({ kind: "server", ...x });
    } catch {
      /* ignore */
    }
  };
  return true;
}
