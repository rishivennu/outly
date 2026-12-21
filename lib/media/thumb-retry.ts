// R1558: small pure helpers the browser uses to send and recover thumbnails (no DOM, no server imports).

/** Wait before retry `attempt + 1` (0-based): base, 2x base, 4x base..., with up to 25% added jitter. */
export function backoffMs(attempt: number, baseMs = 800, rand: () => number = Math.random): number {
  return Math.round(baseMs * 2 ** Math.max(0, attempt) * (1 + rand() * 0.25));
}

/** Worth sending again: no answer, a timeout, a throttle or a server error. A refusal (4xx) is final. */
export function retryableError(e: unknown): boolean {
  const status = (e as { status?: unknown })?.status;
  if (typeof status !== "number") return (e as { name?: string })?.name !== "AbortError";
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export type BackoffOpts = { tries?: number; baseMs?: number; sleep?: (ms: number) => Promise<void>; retryable?: (e: unknown) => boolean; rand?: () => number };

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs `fn` up to `tries` times, waiting backoffMs between tries; the last error is thrown. */
export async function withBackoff<T>(fn: (attempt: number) => Promise<T>, opts: BackoffOpts = {}): Promise<T> {
  const { tries = 3, baseMs = 800, sleep = wait, retryable = retryableError, rand } = opts;
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn(i);
    } catch (e) {
      last = e;
      if (i === tries - 1 || !retryable(e)) break;
      await sleep(backoffMs(i, baseMs, rand));
    }
  }
  throw last;
}

/** At most `n` tasks at once; the rest wait their turn in order. */
export function createLimiter(n: number) {
  let running = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    if (running >= n) return;
    const go = queue.shift();
    if (go) go();
  };
  return function limit<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        running++;
        task().then(resolve, reject).finally(() => {
          running--;
          next();
        });
      });
      next();
    });
  };
}

type SessionLike = Pick<Storage, "getItem" | "setItem">;
export const RECOVER_KEY = (mediaId: string) => `outlly:thumb-recover:${mediaId}`;

/** True the first time for this media in this tab session; false after (or when storage is unavailable and it was seen). */
export function claimOnce(store: SessionLike | null | undefined, mediaId: string, seen: Set<string>): boolean {
  if (seen.has(mediaId)) return false;
  seen.add(mediaId);
  try {
    if (store?.getItem(RECOVER_KEY(mediaId))) return false;
    store?.setItem(RECOVER_KEY(mediaId), "1");
  } catch {
    /* private mode: the in-memory set still holds it to once per page */
  }
  return true;
}

/**
 * The same URL asked for again past any cache (one retry of a picture that failed to load). Only our own paths get
 * the extra parameter: the preview gateway signs a fresh link on every load, and a signed bucket link would no
 * longer match its signature.
 */
export function bustUrl(url: string, now = Date.now()): string {
  const hash = url.indexOf("#");
  const head = hash < 0 ? url : url.slice(0, hash);
  const tail = hash < 0 ? "" : url.slice(hash);
  if (!head.startsWith("/") || head.startsWith("//")) return url;
  return `${head}${head.includes("?") ? "&" : "?"}r=${now.toString(36)}${tail}`;
}
