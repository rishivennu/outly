import { randomBytes } from "node:crypto";
import type { Platform } from "../domain";
import {
  parseTelegramPostId,
  redactToken,
  telegramPostId,
  telegramPostUrl,
  telegramText,
  telegramTextIssue,
  TG_ALBUM_MAX,
  TG_ALBUM_MIN,
  TG_DELETE_WINDOW_MS,
  TG_FILE_MAX_BYTES,
  TG_PHOTO_MAX_BYTES,
  TG_PHOTO_MAX_RATIO,
  TG_PHOTO_MAX_SIDES,
} from "./telegram-text";
import { notConfirmed, PublisherError, type AccountContext, type MediaContext, type MediaIssue, type PublishContext, type RemoteState, type SocialPublisher } from "./types";
import { StreamedForm, type FormPart } from "./media-io";

export const TELEGRAM = "telegram" satisfies Platform;

/*
 * A Telegram channel through the creator's own bot (BotFather token, bot added as channel admin with Post messages).
 * https://core.telegram.org/bots/api: requests go to https://api.telegram.org/bot<token>/METHOD_NAME, so the token
 * is in every URL: no URL is ever logged or kept, and every error text goes through redactToken.
 * Telegram has no way to look a sent message up, so there is no findExisting: once a send may have gone out and
 * the answer is lost, Outlly never sends again (notConfirmed). Only a 429 (a definite "not sent") is retried.
 */
const API = "https://api.telegram.org";
const READ_MS = 15_000;
const SEND_MS = 120_000;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
/** Outlly's own cap, not Telegram's: an album is read into memory to send in one request. */
export const TG_ALBUM_MAX_TOTAL_BYTES = 100 * 1024 * 1024;

type TgResponse<T> = { ok?: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
export type TgChat = { id: number; type: string; title?: string; username?: string };
export type TgUser = { id: number; is_bot: boolean; first_name: string; username?: string };
export type TgMember = { status: string; can_post_messages?: boolean; user?: { id: number } };
type TgMessage = { message_id: number; date: number; chat: TgChat };

const RECONNECT = "The bot can't post in this channel any more. Add it back as an admin with Post messages, or paste a new token.";
const UNCONFIRMED = "Telegram didn't confirm the post. Check your channel before you send it again.";

/**
 * Bot API failures ({ok:false, error_code, description, parameters}). `sent` = the call publishes something, so an
 * unclear outcome (5xx) may already be in the channel and must never be retried.
 * A lost admin right or a removed bot (403, or a 400 about rights) is AUTH_EXPIRED on purpose: that is the code
 * the queue turns into "needs reconnect", and reconnecting (bot back as admin, or a new token) is the fix.
 */
export function telegramFailure(status: number, body: TgResponse<unknown> | null, raw: string, what: string, token: string, sent: boolean): PublisherError {
  const said = redactToken(body?.description ?? "", token);
  // Redact the whole body, then cut: a cut first could split the token and leave its start behind.
  const technical = redactToken(`telegram ${what}: HTTP ${status}\n${redactToken(raw, token).slice(0, 2000)}`, token);
  const code = body?.error_code ?? status;
  if (code === 429) {
    const e = new PublisherError("RATE_LIMITED", "Telegram asked us to slow down.", technical, true);
    const s = body?.parameters?.retry_after;
    if (typeof s === "number" && s >= 0) e.retryAfterMs = s * 1000;
    return e;
  }
  if (code === 401 || code === 404) return new PublisherError("AUTH_EXPIRED", "Telegram no longer accepts the bot token. Paste a new token from BotFather.", technical, false);
  if (code === 403 || /not enough rights|need administrator rights|have no rights|CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|bot was kicked|bot is not a member/i.test(said))
    return new PublisherError("AUTH_EXPIRED", RECONNECT, technical, false);
  if (/chat not found/i.test(said)) return new PublisherError("NOT_CONNECTED", "Telegram can't find the channel. Check the bot is still in it.", technical, false);
  if (code >= 500) return sent ? new PublisherError("UNKNOWN", UNCONFIRMED, technical, false) : new PublisherError("PLATFORM_DOWN", "Telegram isn't answering right now.", technical);
  if (code === 400 || code === 413) return new PublisherError("MEDIA_REJECTED", said ? `Telegram refused it: ${said.slice(0, 200)}` : "Telegram refused it.", technical, false);
  return new PublisherError("UNKNOWN", sent ? UNCONFIRMED : "Unexpected answer from Telegram.", technical, false);
}

/** One Bot API call. JSON or multipart in (R1506: a file goes as a StreamedForm); the result out, or a PublisherError with the token taken out. */
export async function tgCall<T>(token: string, method: string, body: Record<string, unknown> | FormData | StreamedForm, opts: { sent?: boolean; timeoutMs?: number } = {}): Promise<T> {
  const form = body instanceof FormData;
  const streamed = body instanceof StreamedForm;
  let res: Response;
  try {
    res = await fetch(`${API}/bot${token}/${method}`, {
      method: "POST",
      cache: "no-store",
      ...(streamed ? { headers: body.headers, ...body.init } : { headers: form ? undefined : { "content-type": "application/json" }, body: form ? body : JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs ?? READ_MS),
    } as RequestInit);
  } catch (e) {
    const err = e as Error & { cause?: { message?: string } };
    const detail = redactToken(`telegram ${method}: ${err.name}: ${err.message}${err.cause?.message ? ` (${err.cause.message})` : ""}`, token);
    // R1506: the file stopped coming from storage mid-form. Telegram never got a whole request, so it posted nothing.
    if (streamed && body.cut) throw new PublisherError("NETWORK", "Connection problem", redactToken(`telegram ${method}: storage read failed mid-send: ${body.cut.message}`, token));
    // The request may have reached Telegram before the line dropped: a send is never repeated after this.
    if (opts.sent) throw new PublisherError("UNKNOWN", UNCONFIRMED, detail, false);
    throw new PublisherError("NETWORK", "Connection problem", detail);
  }
  const raw = await res.text().catch(() => "");
  let j: TgResponse<T> | null = null;
  try {
    j = JSON.parse(raw) as TgResponse<T>;
  } catch {}
  if (res.ok && j?.ok) return j.result as T;
  throw telegramFailure(res.ok ? (j?.error_code ?? 500) : res.status, j, raw, method, token, !!opts.sent);
}

export const tgGetMe = (token: string) => tgCall<TgUser>(token, "getMe", {});
export const tgGetChat = (token: string, chat: string) => tgCall<TgChat>(token, "getChat", { chat_id: chat });
export const tgGetChatMember = (token: string, chat: string | number, userId: number) => tgCall<TgMember>(token, "getChatMember", { chat_id: chat, user_id: userId });

const REF_RE = /^tg(text|photo|video|album):[0-9a-f]{16}$/;
type Kind = "text" | "photo" | "video" | "album";
const newRef = (kind: Kind) => `tg${kind}:${randomBytes(8).toString("hex")}`;

const ext = (mime: string) => ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov" })[mime] ?? "bin";

export class TelegramPublisher implements SocialPublisher {
  readonly platform = TELEGRAM;

  async connect(): Promise<never> {
    throw new PublisherError("NOT_CONNECTED", "Telegram connects with a bot token, not a sign-in page.", "telegram has no OAuth start", false);
  }

  async completeConnect(): Promise<never> {
    throw new PublisherError("NOT_CONNECTED", "Telegram connects with a bot token, not a sign-in page.", "telegram has no OAuth callback", false);
  }

  /** Bot tokens don't expire: this only proves the token still works (getMe) and hands it back. */
  async refreshToken(account: AccountContext) {
    await tgGetMe(account.accessToken);
    return { accessToken: account.accessToken };
  }

  validateMedia(m: Parameters<SocialPublisher["validateMedia"]>[0]): MediaIssue[] {
    const out: MediaIssue[] = [];
    if (m.mimeType.startsWith("image/")) {
      if (!PHOTO_TYPES.includes(m.mimeType)) out.push({ level: "error", message: "Telegram takes JPEG, PNG or WebP photos." });
      if (m.size > TG_PHOTO_MAX_BYTES) out.push({ level: "error", message: "Telegram takes photos up to 10 MB." });
      if (m.width && m.height) {
        if (m.width + m.height > TG_PHOTO_MAX_SIDES) out.push({ level: "error", message: "Telegram needs a photo's width and height to add up to 10000 pixels or less." });
        if (Math.max(m.width, m.height) / Math.min(m.width, m.height) > TG_PHOTO_MAX_RATIO) out.push({ level: "error", message: "This photo is too long and thin for Telegram (20 to 1 at most)." });
      }
      return out;
    }
    if (!m.mimeType.startsWith("video/")) return [{ level: "error", message: "Telegram posts take photos or videos." }];
    if (m.size > TG_FILE_MAX_BYTES) out.push({ level: "error", message: "Bots can send videos up to 50 MB on Telegram. Make this one smaller." });
    if (m.mimeType !== "video/mp4") out.push({ level: "warning", message: "Telegram plays MP4 best. Other videos may show as a file." });
    return out;
  }

  /** Nothing goes to Telegram before the post itself: the files travel with the send. This only checks. */
  async upload(ctx: PublishContext): Promise<string> {
    const format = ctx.format ?? "video";
    if (format === "story") throw new PublisherError("MEDIA_REJECTED", "Telegram channels have no stories here.", "telegram: story format", false);
    const text = telegramText(ctx.content);
    if (format === "text" || !ctx.media) {
      const issue = telegramTextIssue(text, "text");
      if (issue) throw new PublisherError("MEDIA_REJECTED", issue, issue, false);
      return newRef("text");
    }
    const issue = telegramTextIssue(text, "media");
    if (issue) throw new PublisherError("MEDIA_REJECTED", issue, issue, false);
    const items = files(ctx);
    if (items.length > TG_ALBUM_MAX) throw new PublisherError("MEDIA_REJECTED", `Telegram albums take up to ${TG_ALBUM_MAX} photos or videos.`, `telegram: ${items.length} items`, false);
    const bad = items.flatMap((m) => this.validateMedia(m)).find((i) => i.level === "error");
    if (bad) throw new PublisherError("MEDIA_REJECTED", bad.message, bad.message, false);
    if (items.length >= TG_ALBUM_MIN) {
      const total = items.reduce((n, m) => n + m.size, 0);
      if (total > TG_ALBUM_MAX_TOTAL_BYTES) throw new PublisherError("MEDIA_REJECTED", "This album is over 100 MB in all. Use fewer or smaller files for Telegram.", `telegram album ${total} bytes`, false);
      return newRef("album");
    }
    return newRef(items[0].mimeType.startsWith("image/") ? "photo" : "video");
  }

  async publish(ctx: PublishContext, uploadRef: string): Promise<RemoteState> {
    const m = REF_RE.exec(uploadRef);
    if (!m) throw new PublisherError("UNKNOWN", "Missing upload", `telegram: unreadable upload ref ${uploadRef.slice(0, 40)}`, false);
    // An earlier run asked Telegram to post and never heard back. There's no lookup, so never a second send.
    if (ctx.publishUnconfirmed) return notConfirmed("Telegram", "channel");
    const kind = m[1] as Kind;
    const token = ctx.account.accessToken;
    const chat = ctx.account.platformUserId;
    const text = telegramText(ctx.content);
    // R1506: files stream from storage inside the form (an album can be 100 MB); none is held whole in memory.
    let sent: TgMessage[];
    if (kind === "text") {
      sent = [await tgCall<TgMessage>(token, "sendMessage", { chat_id: chat, text }, { sent: true })];
    } else if (kind === "album") {
      const parts: FormPart[] = [{ name: "chat_id", value: chat }];
      const media: Record<string, unknown>[] = [];
      for (const [i, f] of files(ctx).entries()) {
        const name = `f${i}`;
        parts.push({ name, file: f, filename: `${name}.${ext(f.mimeType)}` });
        const photo = f.mimeType.startsWith("image/");
        // The album's caption sits on its first item, which is where Telegram shows it.
        media.push({ type: photo ? "photo" : "video", media: `attach://${name}`, ...(i === 0 && text ? { caption: text } : {}), ...(photo ? {} : videoFields(f)) });
      }
      parts.push({ name: "media", value: JSON.stringify(media) });
      sent = await tgCall<TgMessage[]>(token, "sendMediaGroup", new StreamedForm(parts), { sent: true, timeoutMs: SEND_MS });
    } else {
      const f = files(ctx)[0];
      if (!f) throw new PublisherError("MEDIA_REJECTED", "No photo or video", "telegram: media post without media", false);
      const parts: FormPart[] = [{ name: "chat_id", value: chat }];
      if (text) parts.push({ name: "caption", value: text });
      parts.push({ name: kind === "photo" ? "photo" : "video", file: f, filename: `${f.id}.${ext(f.mimeType)}` });
      if (kind === "video") for (const [k, v] of Object.entries(videoFields(f))) parts.push({ name: k, value: String(v) });
      sent = [await tgCall<TgMessage>(token, kind === "photo" ? "sendPhoto" : "sendVideo", new StreamedForm(parts), { sent: true, timeoutMs: SEND_MS })];
    }
    const first = sent[0];
    if (!first?.message_id) return notConfirmed("Telegram", "channel");
    return {
      state: "published",
      platformPostId: telegramPostId(sent.map((s) => s.message_id), first.date),
      url: telegramPostUrl(first.chat?.username, String(first.chat?.id ?? chat), first.message_id),
    };
  }

  /** publish never answers "processing", so a status check only follows a lost answer: never resend. */
  async getStatus(): Promise<RemoteState> {
    return notConfirmed("Telegram", "channel");
  }

  async delete(account: AccountContext, platformPostId: string) {
    const p = parseTelegramPostId(platformPostId);
    if (!p) throw new PublisherError("UNKNOWN", "This isn't a Telegram post id.", `telegram delete: ${platformPostId.slice(0, 80)}`, false);
    if (p.sentAt !== null && Date.now() - p.sentAt * 1000 >= TG_DELETE_WINDOW_MS)
      throw new PublisherError("FORBIDDEN", "Telegram lets a bot delete a post only in its first 48 hours. Delete it in Telegram instead.", "telegram delete: older than 48 hours", false);
    const token = account.accessToken;
    try {
      if (p.messageIds.length === 1) await tgCall<boolean>(token, "deleteMessage", { chat_id: account.platformUserId, message_id: p.messageIds[0] });
      else await tgCall<boolean>(token, "deleteMessages", { chat_id: account.platformUserId, message_ids: p.messageIds });
    } catch (e) {
      // Already gone is the outcome we wanted.
      if (e instanceof PublisherError && /message to delete not found/i.test(e.technical ?? "")) return;
      throw e;
    }
  }
}

function videoFields(f: MediaContext) {
  return {
    supports_streaming: true,
    ...(f.width ? { width: Math.round(f.width) } : {}),
    ...(f.height ? { height: Math.round(f.height) } : {}),
    ...(f.duration ? { duration: Math.round(f.duration) } : {}),
  };
}

/** The post's files in order, read defensively: a text post has none, and media may be null. */
function files(ctx: PublishContext): MediaContext[] {
  const all = ctx.format === "photo" || ctx.format === "video" ? [ctx.media] : ctx.items?.length ? ctx.items : [ctx.media];
  return all.filter((m): m is MediaContext => !!m);
}
