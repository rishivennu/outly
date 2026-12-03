import { env } from "@/lib/env";

/**
 * The IndexNow key file: engines fetch it from the keyLocation we send, to prove we own the host.
 * R1357: that location is /<key>.txt at the site root (a rewrite in next.config.mjs sends it here with ?key=),
 * and any other name is a plain 404, so this never answers for a file that is not ours. The bare route
 * (/api/indexnow-key with no ?key=) is a 404 too: the key is only ever handed to someone who already has it.
 *
 * R1357c: a route handler sees the address the visitor asked for, not the rewritten one. For /<key>.txt the name is
 * in the path and the rewrite's ?key= never arrives, so the first live version answered 404 for the real key file
 * (and would have answered for any other .txt name that carried the key in its own query). The name is read from the
 * path whenever the path is a root .txt file; ?key= counts only on a direct call to this route.
 */
export function GET(req: Request) {
  const key = env.INDEXNOW_KEY.trim();
  const url = new URL(req.url);
  const file = url.pathname.match(/^\/([^/]+)\.txt$/);
  const asked = file ? file[1] : url.searchParams.get("key");
  if (!key || asked !== key) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(key, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
