/**
 * R1555: Home's dashboard plays its entrance (cards rising in, numbers rolling up from zero, lines drawing) once per
 * browser tab and account. Coming back to Home within HOME_CALM_MS shows the numbers where they are, at once: the
 * entrance replayed on every return read as the page loading again, and its frame loops were most of the work a
 * phone did on the way back. The page's own move between tabs (lib/motion/route.ts) still plays; a new account,
 * a new tab or a long break plays the full entrance again. The Replay button always plays it.
 *
 * Kept in sessionStorage (one tab, survives a reload), with this module's memory when storage is unavailable.
 */
export const HOME_CALM_MS = 30 * 60_000;
const KEY = "outlly:home-played";

type Store = Pick<Storage, "getItem" | "setItem">;
let mem: { who: string; at: number } | null = null;

function session(): Store | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null; // storage blocked (private mode, a sandboxed frame)
  }
}

function read(store: Store | null): { who: string; at: number } | null {
  if (store) {
    try {
      const v = JSON.parse(store.getItem(KEY) ?? "null") as { who?: unknown; at?: unknown } | null;
      if (v && typeof v.who === "string" && typeof v.at === "number") return { who: v.who, at: v.at };
    } catch {
      /* a broken value counts as none */
    }
  }
  return mem;
}

/** True when this account's Home already played its entrance in this tab, recently enough to skip it. */
export function playedRecently(who: string | null, now = Date.now(), store: Store | null = session()): boolean {
  if (!who) return false;
  const v = read(store);
  return !!v && v.who === who && now >= v.at && now - v.at < HOME_CALM_MS;
}

/** Note that this account's Home is on screen (its entrance played, or it was shown calm). */
export function notePlayed(who: string | null, now = Date.now(), store: Store | null = session()) {
  if (!who) return;
  mem = { who, at: now };
  try {
    store?.setItem(KEY, JSON.stringify(mem));
  } catch {
    /* full or blocked: the module's memory still holds it for this page */
  }
}

/** Test hook. */
export function resetHomeMotion() {
  mem = null;
}
