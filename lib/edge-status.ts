/**
 * R1537: Cloudflare proxies outlly.com, and it swaps any 502 or 504 the app sends for its own "Bad gateway" page.
 * The reason in our JSON never reached the person: a refund Dodo refused showed only "Something got in the way."
 * API routes therefore send those two as 500, which Cloudflare passes through untouched, and keep the status they
 * meant in the X-Outlly-Status header; the web client puts it back (lib/client/api.ts, admin-api.ts). It is still a
 * 5xx on the wire, so every "server side, may be worth a retry" rule (uploads, draft sync, bulk posts) holds.
 * No server-only import: the client reads the same names.
 */
export const STATUS_HEADER = "x-outlly-status";
/** The statuses Cloudflare replaces with its own page. */
export const EDGE_SWAPPED: ReadonlySet<number> = new Set([502, 504]);
export const WIRE_STATUS = 500;

/** The same response, sent as a 500 with the real status in the header when Cloudflare would swap it. */
export function edgeSafe(res: Response): Response {
  if (!EDGE_SWAPPED.has(res.status)) return res;
  const headers = new Headers(res.headers);
  headers.set(STATUS_HEADER, String(res.status));
  return new Response(res.body, { status: WIRE_STATUS, headers });
}

/** The status the server meant: the header when edgeSafe set it, otherwise the one on the wire. */
export function realStatus(res: { status: number; headers: { get(name: string): string | null } }): number {
  const meant = Number(res.headers.get(STATUS_HEADER));
  return res.status === WIRE_STATUS && EDGE_SWAPPED.has(meant) ? meant : res.status;
}
