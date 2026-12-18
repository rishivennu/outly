/**
 * R1514: which Analytics sections someone opened or closed, kept in one small cookie so the server draws the page the
 * way it was left (no flash of the defaults, no hydration mismatch). Only explicit choices are stored; a section
 * nobody touched follows its default. Pure, so the layout (server) and the provider (client) parse it the same way.
 */
export const FOLD_COOKIE = "an_fold";
export type FoldMap = Record<string, boolean>;

const ID = /^[a-z][a-z.-]{0,23}$/;
const MAX = 48;

export const isFoldId = (id: string) => ID.test(id);

/** "ov.trend:0,aud:1" to { "ov.trend": false, aud: true }. Anything malformed is skipped, never thrown. */
export function parseFolds(raw: string | null | undefined): FoldMap {
  const out: FoldMap = {};
  // 48 ids of up to 24 characters, encoded: a full cookie still fits (and is still far under the 4 KB limit).
  if (!raw || raw.length > 2000) return out;
  let s = raw;
  try {
    s = decodeURIComponent(raw);
  } catch {
    return out;
  }
  for (const part of s.split(",").slice(0, MAX)) {
    const [id, v] = part.split(":");
    if (id && isFoldId(id) && (v === "0" || v === "1")) out[id] = v === "1";
  }
  return out;
}

export function serializeFolds(m: FoldMap): string {
  return Object.entries(m)
    .filter(([id, v]) => isFoldId(id) && typeof v === "boolean")
    .slice(-MAX)
    .map(([id, v]) => `${id}:${v ? 1 : 0}`)
    .join(",");
}

/** The defaults (R1514 brief): the numbers that answer "how am I doing" open, details closed. */
export const FOLD_DEFAULTS: FoldMap = {
  // Overview page groups
  ov: true,
  perf: true,
  aud: false,
  content: true,
  time: false,
  plat: true,
  adv: false,
  // Platform dashboards
  "p.trend": true,
  "p.coach": true,
  "p.posts": true,
  "p.where": false,
  "p.hours": false,
  "p.formats": false,
  "p.when": false,
};

/** Open or closed: the saved choice, else the default, else open. */
export const isOpen = (m: FoldMap, id: string, fallback?: boolean) => (Object.hasOwn(m, id) ? m[id] : (fallback ?? (Object.hasOwn(FOLD_DEFAULTS, id) ? FOLD_DEFAULTS[id] : true)));
