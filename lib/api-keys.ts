import "server-only";
import { randomBytes } from "node:crypto";
import type { ApiKey } from "@prisma/client";
import { db } from "./db";
import { HttpError } from "./http";
import { safeEqual, sha256 } from "./crypto";
import { entitlements, type Entitlements } from "./billing/entitlements";

/*
 * R1424: personal API keys for /api/v1. A key is "outl_" + 32 random bytes (base64url) and is shown once, when it is
 * made. Only its SHA-256 is stored, so a database copy can't be used to call the API. Each key works in one studio:
 * the person's own, or the team workspace they made it in.
 */
export const KEY_PREFIX = "outl_";
const KEY_SHAPE = /^outl_[A-Za-z0-9_-]{43}$/;
/** Shown in Settings so a person can tell their keys apart: "outl_" and the next 6 characters. */
const PREFIX_LEN = 11;
export const MAX_KEYS = 10;

export const hashKey = (key: string) => sha256(key);

export function newKey() {
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, prefix: key.slice(0, PREFIX_LEN), hash: hashKey(key) };
}

export const keyView = (k: Pick<ApiKey, "id" | "name" | "prefix" | "createdAt" | "lastUsedAt">) => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  createdAt: k.createdAt.toISOString(),
  lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
});
export type ApiKeyView = ReturnType<typeof keyView>;

/** Paid plans only: Free (or an account on hold, which falls to Free) has no API. Null = allowed. */
export function apiBlock(e: Pick<Entitlements, "planSlug" | "planName" | "source">): string | null {
  return e.source === "free" || e.planSlug === "free" ? `The API and webhooks aren't part of ${e.planName}. Upgrade in Billing to turn them on.` : null;
}

/** The upgrade popup (402 PLAN_LIMIT) when the studio's plan has no API. */
export async function assertApiPlan(ownerId: string) {
  const m = apiBlock(await entitlements(ownerId));
  if (m) throw new HttpError(402, m, "PLAN_LIMIT", { feature: "api", upgrade: "/billing" });
}

export async function listApiKeys(userId: string, ownerId: string) {
  const rows = await db.apiKey.findMany({ where: { userId, ownerId, revokedAt: null }, orderBy: { createdAt: "desc" } });
  return rows.map(keyView);
}

/** Makes a key. The full key is in the answer this one time only. */
export async function createApiKey(userId: string, ownerId: string, name: string) {
  await assertApiPlan(ownerId);
  const live = await db.apiKey.count({ where: { userId, ownerId, revokedAt: null } });
  if (live >= MAX_KEYS) throw new HttpError(409, `You have ${MAX_KEYS} keys already. Revoke one you no longer use, then make a new one.`, "TOO_MANY_KEYS");
  const k = newKey();
  const row = await db.apiKey.create({ data: { userId, ownerId, name: name.trim(), prefix: k.prefix, hash: k.hash } });
  return { key: k.key, apiKey: keyView(row) };
}

/** Revoked keys stay this long (Settings no longer lists them), then the housekeeping sweep removes them. */
export const REVOKED_KEEP_MS = 90 * 86_400_000;

export async function pruneRevokedKeys(now = new Date()) {
  return (await db.apiKey.deleteMany({ where: { revokedAt: { lt: new Date(now.getTime() - REVOKED_KEEP_MS) } } })).count;
}

/** Stops a key at once. Only the person who made it can. */
export async function revokeApiKey(userId: string, id: string) {
  const r = await db.apiKey.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!r.count) throw new HttpError(404, "We couldn't find that key. It may be revoked already.", "NOT_FOUND");
}

/** The live key row for a presented key, or null. The stored hash is compared in constant time. */
export async function verifyApiKey(presented: string) {
  if (!KEY_SHAPE.test(presented)) return null;
  const hash = hashKey(presented);
  const row = await db.apiKey.findUnique({ where: { hash } });
  if (!row || row.revokedAt || !safeEqual(row.hash, hash)) return null;
  // Written at most once a minute per key, so a busy integration doesn't write on every call.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) await db.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return row;
}

/** "Authorization: Bearer <key>" and nothing else. Null when the header is missing or not a bearer token. */
export function bearerKey(authorization: string | null): string | null {
  const m = /^Bearer[ ]+(\S+)\s*$/.exec(authorization ?? "");
  return m ? m[1] : null;
}
