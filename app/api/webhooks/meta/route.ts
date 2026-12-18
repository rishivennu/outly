import { type NextRequest } from "next/server";
import { readTextCapped } from "@/lib/body-cap";
import { json } from "@/lib/http";
import { creds, loadKeys } from "@/lib/social/keys";
import { safeEqual } from "@/lib/crypto";
import { parseCommentWebhook, parseWebhook, verifySignature, webhookVerifyToken } from "@/lib/messages/webhook";
import { ingestEvents } from "@/lib/messages/service";
import { ingestComments } from "@/lib/messages/comments";
import { enqueueComments, processHits, soon } from "@/lib/auto-replies/engine";

export const dynamic = "force-dynamic";

/**
 * Meta webhooks for Instagram and Messenger direct messages (1031).
 * Dashboard: Webhooks > Instagram (fields "messages", "comments") and Webhooks > Page (fields "messages",
 * "message_echoes", "feed"). Without the comment fields subscribed no comment notification can ever arrive.
 * callback {APP_URL}/api/webhooks/meta, verify token from Admin > Social platforms.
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
/** Meta wants an answer within about 20 s; a bigger batch is cut (the conversations sync fills any gap). */
const MAX_EVENTS = 200;

export async function POST(req: NextRequest) {
  const raw = await readTextCapped(req, MAX_BODY);
  if (raw === null || raw.length > MAX_BODY) return json({ error: "too large" }, { status: 413 });
  await loadKeys();
  // The Messenger (Page) events are signed with the Meta app secret; Instagram Login apps may use their own.
  const secrets = [creds("facebook").clientSecret, creds("instagram").clientSecret];
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), secrets)) return json({ error: "bad signature" }, { status: 403 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad json" }, { status: 400 });
  }
  try {
    await ingestEvents(parseWebhook(body).slice(0, MAX_EVENTS), { profileLookups: 5 });
    // 1136: comments ride the same delivery. Kept after the messages so a comment problem never loses a DM.
    const comments = parseCommentWebhook(body).slice(0, MAX_EVENTS);
    await ingestComments(comments);
    // R1455 keyword auto-replies: matched and sent once Meta has its answer, so a slow lookup (a next-post rule asking
    // Instagram for the new post) never delays it. Never fatal (soon() catches); the 15-minute backup read finds anything
    // missed, such as a restart in between.
    if (comments.some((c) => c.platform === "instagram"))
      await soon(async () => {
        const queued = await enqueueComments(comments);
        if (queued.length) await processHits(new Date(), { ids: queued });
      });
  } catch (e) {
    console.error("[meta webhook]", e);
    return json({ error: "retry" }, { status: 500 }); // Meta retries; storing is idempotent by message id
  }
  return json({ received: true });
}
