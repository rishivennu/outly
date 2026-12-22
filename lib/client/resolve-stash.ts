/**
 * R1571: a fix that has to leave the page (connecting an account goes to the platform and back) keeps where the person
 * was: which workflow, that the fix popup was open, and what it was about. The draft itself is already saved before
 * the redirect (server and this device), so only this small note rides along, in this tab's session storage.
 * Closing the platform's window or coming back with an error never counts as connected: the popup opens again and
 * the same checks, run on the accounts as the server now has them, say what is still open.
 */
const KEY = "outlly-resolve";
const TTL_MS = 30 * 60_000;

export interface ResolveNote {
  /** The workflow: "create:<postId>", "agent:<taskId>", "bulk". */
  scope: string;
  /** Where to land: a step, a section. */
  at?: string;
  /** The platform whose account was being connected, to say how it went. */
  platform?: string;
  /** Anything small the workflow needs back (the mode, a time). */
  data?: Record<string, string | number | boolean | null>;
  savedAt: number;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
const store = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

export function stashResolve(note: Omit<ResolveNote, "savedAt">, s: Storage | null = store(), now = Date.now()) {
  try {
    s?.setItem(KEY, JSON.stringify({ ...note, savedAt: now }));
  } catch {
    /* storage full or off: the popup simply doesn't reopen by itself */
  }
}

/** The note for this scope, read once (it is removed), or null. A stale or foreign note is dropped. */
export function takeResolve(scope: string, s: Storage | null = store(), now = Date.now()): ResolveNote | null {
  try {
    const raw = s?.getItem(KEY);
    if (!raw) return null;
    const n = JSON.parse(raw) as ResolveNote;
    if (n.scope !== scope) return null;
    s?.removeItem(KEY);
    return now - n.savedAt > TTL_MS ? null : n;
  } catch {
    return null;
  }
}

/**
 * How a connect round trip ended, from the query the callback adds: `connected=<p>` or `connect_error=<p>`.
 * Anything else (the window closed, Back pressed) is "unknown": nothing is assumed, the checks decide.
 */
export function connectOutcome(note: Pick<ResolveNote, "platform"> | null, q: { connected?: string | null; connectError?: string | null }): "connected" | "failed" | "unknown" {
  if (!note?.platform) return "unknown";
  if (q.connectError === note.platform) return "failed";
  if (q.connected === note.platform) return "connected";
  return "unknown";
}
