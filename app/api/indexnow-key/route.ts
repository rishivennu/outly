import { env } from "@/lib/env";

/**
 * The IndexNow key file: engines fetch it from the keyLocation we send, to prove we own the host.
 * R1357: that location is /<key>.txt at the site root (a rewrite in next.config.mjs sends it here with ?key=),
 * and any other name is a plain 404, so this never answers for a file that is not ours. The bare route
 * (/api/indexnow-key with no ?key=) is a 404 too: the key is only ever handed to someone who already has it.
 */
export function GET(req?: Request) {
  const key = env.INDEXNOW_KEY.trim();
  const asked = req ? new URL(req.url).searchParams.get("key") : null;
  if (!key || asked !== key) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(key, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
