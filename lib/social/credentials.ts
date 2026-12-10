import { blueskyProfile, BSKY_SERVICE, createSession, publicHttpsOrigin, resolveHandleDid, resolvePds, UnsafeHostError } from "./bluesky";
import { isAppPasswordShape, isHandle, jwtExpiry, normalizeAppPassword, normalizeIdentifier } from "./bluesky-text";
import { botIdOf, isBotToken, parseChat, redactToken } from "./telegram-text";
import { tgGetChat, tgGetChatMember, tgGetMe } from "./telegram";
import { asPublisherError, type ConnectedProfile } from "./types";

/*
 * R1426/R1427: the two "connect with a form" checks behind POST /api/accounts/{bluesky|telegram}/credentials
 * (stage 2). Each proves the credentials work and describes the account to store, or refuses with a code.
 * The Bluesky app password is used once, to sign in, and is never part of the result.
 */

export type CredentialCode =
  | "BAD_CREDENTIALS"
  | "TWO_FACTOR_REQUIRED"
  | "NOT_ADMIN"
  | "NOT_A_CHANNEL"
  | "CHAT_NOT_FOUND"
  /** The person's own server address is not https, or points at a private or local host. */
  | "SERVER_NOT_ALLOWED"
  | "SUSPENDED"
  | "RATE_LIMITED"
  | "PLATFORM_DOWN";

export type CredentialResult =
  | { ok: true; profile: ConnectedProfile }
  | { ok: false; code: CredentialCode; message: string; /** Suggested HTTP status for the route. */ status: number; /** Server log only; never has a secret. */ technical?: string };

const refuse = (code: CredentialCode, message: string, technical?: string, status = 400): CredentialResult => ({ ok: false, code, message, status, technical });

function transient(e: unknown, name: string): CredentialResult | null {
  const pe = asPublisherError(e);
  if (pe.code === "RATE_LIMITED") return refuse("RATE_LIMITED", `${name} asked us to slow down. Try again in a few minutes.`, pe.technical, 429);
  if (pe.code === "PLATFORM_DOWN" || pe.code === "NETWORK") return refuse("PLATFORM_DOWN", `${name} isn't answering right now. Try again in a minute.`, pe.technical, 502);
  return null;
}

export type BlueskyCredentials = { identifier: string; appPassword: string; service?: string | null };

/** Which server to sign in at: the one the person named, else the account's own PDS (bsky.social for Bluesky-hosted ones). */
async function signInServer(identifier: string, service?: string | null): Promise<string> {
  if (service?.trim()) return publicHttpsOrigin(service);
  const did = identifier.startsWith("did:") ? identifier : isHandle(identifier) && !identifier.endsWith(".bsky.social") ? await resolveHandleDid(identifier) : null;
  if (!did) return BSKY_SERVICE;
  const pds = await resolvePds(did).catch((e) => {
    if (e instanceof UnsafeHostError) throw e;
    return null;
  });
  // Bluesky's own PDS hosts sit behind the bsky.social entryway, which takes their sign-ins.
  return !pds || new URL(pds).hostname.endsWith(".bsky.network") ? BSKY_SERVICE : pds;
}

export async function verifyBluesky(input: BlueskyCredentials): Promise<CredentialResult> {
  const identifier = normalizeIdentifier(input.identifier ?? "");
  const password = normalizeAppPassword(input.appPassword ?? "");
  if (!identifier) return refuse("BAD_CREDENTIALS", "Enter your Bluesky handle or email.");
  // Only an app password: the account password would work too, and Outlly must never hold that one.
  if (!isAppPasswordShape(password))
    return refuse("BAD_CREDENTIALS", "That isn't an app password. In Bluesky open Settings, Privacy and security, App passwords, and make one for Outlly.");
  try {
    const server = await signInServer(identifier, input.service);
    const s = await createSession(server, identifier, password);
    const shown = await blueskyProfile(s.did);
    const profile: ConnectedProfile = {
      platformUserId: s.did,
      username: s.handle && s.handle !== "handle.invalid" ? `@${s.handle}` : s.did,
      ...shown,
      accessToken: s.accessJwt,
      refreshToken: s.refreshJwt,
      expiresAt: jwtExpiry(s.accessJwt),
      metadata: { pds: s.pds, handle: s.handle, refreshExpiresAt: jwtExpiry(s.refreshJwt)?.toISOString() ?? null, emailConfirmed: s.emailConfirmed ?? null },
    };
    return { ok: true, profile };
  } catch (e) {
    if (e instanceof UnsafeHostError) return refuse("SERVER_NOT_ALLOWED", e.message, e.technical);
    const pe = asPublisherError(e);
    const t = pe.technical ?? "";
    if (/AuthFactorTokenRequired/.test(t)) return refuse("TWO_FACTOR_REQUIRED", "Bluesky asked for a sign-in code. Use an app password, which skips the code.", t);
    if (/AccountTakedown/.test(t)) return refuse("SUSPENDED", "Bluesky has suspended this account.", t, 403);
    const busy = transient(pe, "Bluesky");
    if (busy) return busy;
    if (pe.code === "AUTH_EXPIRED" || pe.code === "MEDIA_REJECTED" || pe.code === "FORBIDDEN")
      return refuse("BAD_CREDENTIALS", "Bluesky didn't accept that handle and app password. Check both and try again.", t);
    return refuse("PLATFORM_DOWN", "Couldn't reach Bluesky to check this account. Try again in a minute.", t, 502);
  }
}

export type TelegramCredentials = { botToken: string; chat: string };

export async function verifyTelegram(input: TelegramCredentials): Promise<CredentialResult> {
  const token = (input.botToken ?? "").trim();
  if (!isBotToken(token)) return refuse("BAD_CREDENTIALS", "That doesn't look like a bot token. Copy the whole token BotFather sent you.");
  const chat = parseChat(input.chat ?? "");
  if (!chat) return refuse("CHAT_NOT_FOUND", "Type the channel as @name or its link, like t.me/name.");
  const clean = (s?: string) => (s ? redactToken(s, token) : undefined);

  let me;
  try {
    me = await tgGetMe(token);
  } catch (e) {
    const pe = asPublisherError(e);
    return transient(pe, "Telegram") ?? refuse("BAD_CREDENTIALS", "Telegram didn't accept that bot token. Copy it again from BotFather.", clean(pe.technical));
  }

  let info;
  try {
    info = await tgGetChat(token, chat);
  } catch (e) {
    const pe = asPublisherError(e);
    const busy = transient(pe, "Telegram");
    if (busy) return busy;
    if (pe.code === "AUTH_EXPIRED") return refuse("NOT_ADMIN", `Add @${me.username ?? "your bot"} to the channel as an admin with Post messages.`, clean(pe.technical));
    return refuse("CHAT_NOT_FOUND", `Telegram can't find ${chat} for this bot. For a private channel, add the bot first and use the channel's numeric id.`, clean(pe.technical));
  }
  if (info.type !== "channel") return refuse("NOT_A_CHANNEL", "That's a group or a chat, not a channel. Outlly posts to Telegram channels.");

  try {
    const member = await tgGetChatMember(token, info.id, me.id);
    const ok = member.status === "creator" || (member.status === "administrator" && member.can_post_messages === true);
    if (!ok) {
      const why = member.status === "administrator" ? "The bot is an admin but can't post. Turn on Post messages for it in the channel's admin settings." : `Add @${me.username ?? "your bot"} to the channel as an admin with Post messages.`;
      return refuse("NOT_ADMIN", why, `getChatMember status ${member.status}, can_post_messages ${member.can_post_messages ?? "unset"}`);
    }
  } catch (e) {
    const pe = asPublisherError(e);
    return transient(pe, "Telegram") ?? refuse("NOT_ADMIN", `Add @${me.username ?? "your bot"} to the channel as an admin with Post messages.`, clean(pe.technical));
  }

  const title = info.title?.trim() || (info.username ? `@${info.username}` : String(info.id));
  const profile: ConnectedProfile = {
    platformUserId: String(info.id),
    username: info.username ? `@${info.username}` : title,
    displayName: title,
    accessToken: token,
    metadata: { botId: botIdOf(token), botUsername: me.username ?? null, chatType: info.type, chatUsername: info.username ?? null },
  };
  return { ok: true, profile };
}
