import "server-only";
import { db } from "../db";
import type { PageResult } from "./page-check";

/** R1370: the last "Run check" result, one JSON row in the Setting table (not a config key: nothing to merge or default). */
export type FileStatus = { path: string; status: number; bytes: number; urls?: number; error?: string };
export type Snapshot = { ranAt: string; base: string; ms: number; pages: PageResult[]; files: FileStatus[]; capped: boolean; stopped?: boolean };

const KEY = "seo:snapshot";

export async function readSnapshot(): Promise<Snapshot | null> {
  const row = await db.setting.findUnique({ where: { key: KEY } }).catch(() => null);
  if (!row) return null;
  try {
    const s = JSON.parse(row.value) as Snapshot;
    return Array.isArray(s.pages) ? s : null;
  } catch {
    return null;
  }
}

export async function writeSnapshot(s: Snapshot) {
  const value = JSON.stringify(s);
  await db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
}

/** Raw JSON rows for small caches (Search Console answers). */
export async function readJson<T>(key: string): Promise<T | null> {
  const row = await db.setting.findUnique({ where: { key } }).catch(() => null);
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}
export async function writeJson(key: string, v: unknown) {
  const value = JSON.stringify(v);
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}
