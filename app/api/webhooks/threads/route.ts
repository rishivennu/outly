import { type NextRequest } from "next/server";
import { readTextCapped } from "@/lib/body-cap";
import { json } from "@/lib/http";
import { creds, loadKeys } from "@/lib/social/keys";
import { safeEqual } from "@/lib/crypto";
import { verifySignature, webhookVerifyToken } from "@/lib/messages/webhook";
import { parseThreadsWebhook } from "@/lib/threads/webhook";
import { ingestThreadsReplies, recordDelivery } from "@/lib/threads/ingest";

export const dynamic = "force-dynamic";

/**
 * R1481 Threads webhooks. Dashboard: Threads use case > Get real-time notifications with Threads Webhooks, field
 * "replies". Callback {APP_URL}/api/webhooks/threads, the same verify token as the Meta webhook (Admin > Social platforms).
 * Not wrapped in route(): Meta has no session and no Origin header; the signature is the credential.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const token = q.get("hub.verify_token") ?? "";
  const challenge = q.get("hub.challenge") ?? "";
  if (q.get("hub.mode") !== "subscribe" || !token || !safeEqual(token, webhookVerifyToken()) || !/^[\w-]{1,200}$/.test(challenge))
    return new Response("Forbidden", { status: 403 });
  return new Response(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
}

const MAX_BODY = 1_000_000;
const MAX_EVENTS = 200;

export async function POST(req: NextRequest) {
  const raw = await readTextCapped(req, MAX_BODY);
  if (raw === null || raw.length > MAX_BODY) return json({ error: "too large" }, { status: 413 });
  await loadKeys();
  // Threads apps have their own secret; a Threads use case on the Meta app may sign with the Meta app secret.
  const secrets = [creds("threads").clientSecret, creds("facebook").clientSecret];
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), secrets)) return json({ error: "bad signature" }, { status: 403 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad json" }, { status: 400 });
  }
  const parsed = parseThreadsWebhook(body);
  console.info("[threads webhook] shape", parsed.shape, "fields", parsed.fields.join(",") || "none"); // key names only, no PII
  try {
    const done = await ingestThreadsReplies(parsed.replies.slice(0, MAX_EVENTS));
    await recordDelivery(parsed, done.notified > 0);
  } catch (e) {
    console.error("[threads webhook]", e);
    return json({ error: "retry" }, { status: 500 }); // Meta retries; a notice is keyed by reply id
  }
  return json({ received: true });
}
