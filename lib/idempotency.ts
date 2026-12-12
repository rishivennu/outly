import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "./db";
import { HttpError } from "./http";

/*
 * R1294: Idempotency-Key for the calls the app may retry after a lost answer (launch, bulk booking). The first
 * request with a key claims a Setting row (the same short-lived store as app holds and connect choices); its 2xx
 * answer is saved there for 24 hours and a repeat gets that answer back with Idempotent-Replayed: true. A failed
 * answer is not kept, so a retry after a refusal runs again. No key: exactly as before.
 * R1424: a caller may pass a `fingerprint` (the public API sends a hash of the body). It is kept with the claim, and
 * the same key with another fingerprint is refused (422) instead of answered with the first request's result.
 */
const PREFIX = "idem:";
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;
// A claim whose request died before it answered (a crashed function) stops blocking retries after this long.
const PENDING_MS = 2 * 60_000;
const PENDING = "pending";
const KEY = /^[A-Za-z0-9_-]{1,64}$/;
export const REPLAYED_HEADER = "Idempotent-Replayed";

// R1478: the expired-answer sweep is a range delete, so it runs at most once a minute per process instead of on
// every call. An expired row it hasn't reached yet is treated as gone where it is read (see `stale` below).
const SWEEP_EVERY_MS = 60_000;
let lastSweep = 0;
const sweep = async () => {
  const now = Date.now();
  if (now - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = now;
  await db.setting.deleteMany({ where: { key: { startsWith: PREFIX }, updatedAt: { lt: new Date(now - IDEMPOTENCY_TTL_MS) } } }).catch(() => {});
};
const isPending = (v: string) => v === PENDING || v.startsWith(`${PENDING}:`);
const release = (key: string) => db.setting.deleteMany({ where: { key, value: { startsWith: PENDING } } }).catch(() => {});
const claim = (key: string, value: string) => db.setting.create({ data: { key, value }, select: { key: true } }).then(() => true, () => false);
/** The fingerprint a claim was made with: after "pending:" while it runs, `fp` in the saved answer after. */
function fingerprintOf(value: string): string | undefined {
  if (isPending(value)) return value.slice(PENDING.length + 1) || undefined;
  return (JSON.parse(value) as { fp?: string }).fp;
}

export async function idempotent(req: NextRequest, userId: string, scope: string, run: () => Promise<Response>, opts: { fingerprint?: string } = {}): Promise<Response> {
  const raw = req.headers.get("idempotency-key");
  if (raw === null) return run();
  const k = raw.trim();
  if (!KEY.test(k)) throw new HttpError(400, "That Idempotency-Key can't be used. Send a UUID of up to 64 characters.", "BAD_IDEMPOTENCY_KEY");
  const key = `${PREFIX}${userId}:${scope}:${k}`;
  await sweep();
  const fp = opts.fingerprint;
  const pending = fp ? `${PENDING}:${fp}` : PENDING;
  if (!(await claim(key, pending))) {
    const row = await db.setting.findUnique({ where: { key } });
    const age = row ? Date.now() - row.updatedAt.getTime() : 0;
    const stale = !!row && ((isPending(row.value) && age > PENDING_MS) || age > IDEMPOTENCY_TTL_MS);
    if (stale) await db.setting.deleteMany({ where: { key, updatedAt: row.updatedAt } });
    if (!stale || !(await claim(key, pending))) {
      if (row && fp && fingerprintOf(row.value) !== fp)
        throw new HttpError(422, "That Idempotency-Key was already used for a different request. Use a new key for a new request.", "IDEMPOTENCY_KEY_REUSED");
      if (!row || isPending(row.value)) throw new HttpError(409, "That request is still being handled. Give it a moment.", "IDEMPOTENCY_IN_PROGRESS");
      const saved = JSON.parse(row.value) as { status: number; body: unknown };
      return NextResponse.json(saved.body, { status: saved.status, headers: { [REPLAYED_HEADER]: "true", "cache-control": "no-store" } });
    }
  }
  let res: Response;
  try {
    res = await run();
  } catch (e) {
    await release(key);
    throw e;
  }
  if (!res.ok) {
    await release(key);
    return res;
  }
  const body = await res.clone().json().catch(() => null);
  await db.setting.update({ where: { key }, data: { value: JSON.stringify({ status: res.status, body, ...(fp ? { fp } : {}) }) } }).catch(() => release(key));
  return res;
}
