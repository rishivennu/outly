/*
 * Pure Telegram helpers (no network): limits, the post text, links, ids and token redaction.
 * Limits are from https://core.telegram.org/bots/api (sendMessage, sendPhoto, sendVideo, sendMediaGroup, "Sending files").
 */

/** sendMessage text: "1-4096 characters after entities parsing". Outlly sends plain text (no parse_mode). */
export const TG_MESSAGE_MAX = 4096;
/** Photo and video caption: "0-1024 characters after entities parsing". */
export const TG_CAPTION_MAX = 1024;
/** Uploads with multipart/form-data: "10 MB max size for photos, 50 MB for other files". */
export const TG_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const TG_FILE_MAX_BYTES = 50 * 1024 * 1024;
/** sendPhoto: "width and height must not exceed 10000 in total. Width and height ratio must be at most 20." */
export const TG_PHOTO_MAX_SIDES = 10_000;
export const TG_PHOTO_MAX_RATIO = 20;
/** sendMediaGroup: "must include 2-10 items". */
export const TG_ALBUM_MIN = 2;
export const TG_ALBUM_MAX = 10;
/** deleteMessage: "A message can only be deleted if it was sent less than 48 hours ago". */
export const TG_DELETE_WINDOW_MS = 48 * 3600_000;

/**
 * Telegram counts characters in UTF-16 code units (its entity offsets are UTF-16), which is what String.length
 * gives. An emoji outside the basic plane counts 2, so this never lets a too-long text through.
 */
export const tgLength = (s: string) => s.length;

export function telegramText(content: { caption?: string | null; description?: string | null; hashtags?: string | null }) {
  return [content.caption || content.description, content.hashtags]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Why this text can't go as it is, or null. Never cut: a caption over 1024 is refused, not trimmed. */
export function telegramTextIssue(text: string, kind: "text" | "media"): string | null {
  const n = tgLength(text);
  if (kind === "text") {
    if (!n) return "Write something for Telegram: a text post can't be empty.";
    if (n > TG_MESSAGE_MAX) return `Telegram takes up to ${TG_MESSAGE_MAX} characters in a text post. This one has ${n}.`;
    return null;
  }
  if (n > TG_CAPTION_MAX) return `Telegram takes up to ${TG_CAPTION_MAX} characters under a photo or video. This caption has ${n}.`;
  return null;
}

/** A bot token as BotFather gives it: "<bot id>:<secret>" (docs example 123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11). */
export const BOT_TOKEN = /^\d{3,20}:[A-Za-z0-9_-]{30,64}$/;
export const isBotToken = (s: string) => BOT_TOKEN.test(s.trim());
export const botIdOf = (token: string) => token.trim().split(":")[0];

/** The colon may come back percent-encoded once (%3A) or twice (%253A) when a body echoes the request URL. */
const TOKEN_ANYWHERE = /\d{3,20}(?::|%3A|%253A)[A-Za-z0-9_-]{30,64}/gi;

/** A token cut short anywhere (a length cap, a log line) still leaves no 12+ character start of the secret behind. */
function cutSecretPrefixes(s: string, secret: string) {
  const head = secret.slice(0, 12);
  let out = "";
  let from = 0;
  for (let at = s.indexOf(head); at >= 0; at = s.indexOf(head, from)) {
    let end = at + head.length;
    while (end < s.length && end - at < secret.length && s[end] === secret[end - at]) end++;
    out += s.slice(from, at) + "<token>";
    from = end;
  }
  return out + s.slice(from);
}

/**
 * The token rides in every request URL. Take it out of any text that could be stored, logged or shown.
 * R1427 S5: the secret half is cut on its own too, so an echo that encoded the colon (or anything else) can't carry it.
 * A short "secret" is no real token and is left alone, so ordinary words are never cut.
 */
export function redactToken(s: string, token?: string | null) {
  let out = s;
  if (token) {
    out = out.split(token).join("<token>");
    const colon = token.indexOf(":");
    const secret = colon >= 0 ? token.slice(colon + 1) : "";
    if (secret.length >= 16) {
      out = out.split(secret).join("<token>");
      out = cutSecretPrefixes(out, secret);
    }
  }
  return out.replace(TOKEN_ANYWHERE, "<token>");
}

/** What a person typed for their channel: "@name", "name", "t.me/name", "https://t.me/name" or a numeric id. */
export function parseChat(raw: string): string | null {
  const s = raw.trim();
  if (/^-?\d{1,16}$/.test(s)) return s;
  const m = /^(?:(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/)?@?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(s);
  return m ? `@${m[1]}` : null;
}

/**
 * Post link. Public channel: https://t.me/<username>/<id>. Private: https://t.me/c/<channel>/<id>, where <channel> is
 * the MTProto id: "$channelId = -$botApiChannelId - 1000000000000" (https://core.telegram.org/api/bots/ids).
 */
export function telegramPostUrl(chatUsername: string | null | undefined, chatId: string, messageId: number) {
  const name = chatUsername?.replace(/^@/, "");
  if (name) return `https://t.me/${name}/${messageId}`;
  const id = BigInt(chatId);
  const channel = -id - 1_000_000_000_000n;
  return channel > 0n ? `https://t.me/c/${channel}/${messageId}` : undefined;
}

/**
 * platformPostId: "<message ids, comma separated>@<unix seconds sent>". The send time is kept because a bot can
 * only delete a message for 48 hours; an album is several messages.
 */
export function telegramPostId(messageIds: number[], sentAt: number) {
  return `${messageIds.join(",")}@${sentAt}`;
}

export function parseTelegramPostId(id: string): { messageIds: number[]; sentAt: number | null } | null {
  const m = /^(\d+(?:,\d+)*)(?:@(\d+))?$/.exec(id.trim());
  if (!m) return null;
  return { messageIds: m[1].split(",").map(Number), sentAt: m[2] ? Number(m[2]) : null };
}
