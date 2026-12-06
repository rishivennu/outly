// R1387: studio media is shown through same-origin preview paths that answer with a redirect to a short-lived
// signed link (app/api/media/[id]/preview). These helpers are for the browser code that needs to know that.

const PREVIEW = /^\/api\/(?:media\/[^/?#]+\/preview|posts\/[^/?#]+\/cover|review\/[^/?#]+\/media)(?:\?|$)/;

/** A preview path, relative or absolute on `origin` (a media element's currentSrc is absolute). */
export function isPreviewPath(src: string | null | undefined, origin?: string): boolean {
  if (!src) return false;
  if (src.startsWith("/")) return !src.startsWith("//") && PREVIEW.test(src);
  if (!origin) return false;
  try {
    const u = new URL(src);
    return u.origin === origin && PREVIEW.test(u.pathname + u.search);
  } catch {
    return false;
  }
}

/**
 * The signed link behind a preview path, for code that draws the video on a canvas or reads its bytes: a CORS
 * request that follows a redirect to another origin is sent with `Origin: null`, which the bucket refuses. Anything
 * that is not a preview path (a blob: URL, a signed link) comes back as it is, and so does the path itself when
 * the link can't be had, so the caller's own error message still applies.
 */
export async function directSrc(src: string, signal?: AbortSignal): Promise<string> {
  if (typeof window === "undefined" || !isPreviewPath(src, window.location.origin)) return src;
  const u = new URL(src, window.location.origin);
  u.searchParams.set("as", "json");
  try {
    const res = await fetch(u.pathname + u.search, { credentials: "same-origin", cache: "no-store", signal });
    const j = res.ok ? ((await res.json().catch(() => null)) as { url?: unknown } | null) : null;
    return typeof j?.url === "string" && j.url ? j.url : src;
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    return src;
  }
}

/** One reload per element at most this often: an expired link heals, a file that is really gone does not loop. */
export const RELOAD_GAP_MS = 30_000;
export const shouldReload = (lastAt: number | undefined, now: number, gap = RELOAD_GAP_MS) => lastAt === undefined || now - lastAt >= gap;
