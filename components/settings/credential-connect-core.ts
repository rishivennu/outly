import type { CredentialPlatform } from "@/lib/domain";
import { isAppPasswordShape, normalizeIdentifier } from "@/lib/social/bluesky-text";
import { isBotToken, parseChat } from "@/lib/social/telegram-text";

/*
 * R1426/R1427: the pure half of the Bluesky and Telegram connect form, so the fields, the body it sends and where
 * each server code is shown can be tested without a browser. The body follows POST /api/accounts/{id}/credentials.
 */

export type CredentialField = "identifier" | "appPassword" | "service" | "botToken" | "chat";
export type CredentialValues = Record<CredentialField, string>;

export const CREDENTIAL_FIELDS: Record<CredentialPlatform, readonly CredentialField[]> = {
  bluesky: ["identifier", "appPassword", "service"],
  telegram: ["botToken", "chat"],
};

/** Cleared after a success and never sent anywhere but the credentials route. */
export const SECRET_FIELDS: ReadonlySet<CredentialField> = new Set<CredentialField>(["appPassword", "botToken"]);

export const EMPTY_VALUES: CredentialValues = { identifier: "", appPassword: "", service: "", botToken: "", chat: "" };

/** Which field a server code is about. A code not listed here (busy, down, plan limits, replace) belongs to the whole form. */
export const CODE_FIELD: Record<CredentialPlatform, Partial<Record<string, CredentialField>>> = {
  bluesky: { BAD_CREDENTIALS: "appPassword", TWO_FACTOR_REQUIRED: "appPassword", SUSPENDED: "identifier", SERVER_NOT_ALLOWED: "service" },
  telegram: { BAD_CREDENTIALS: "botToken", NOT_ADMIN: "chat", NOT_A_CHANNEL: "chat", CHAT_NOT_FOUND: "chat" },
};

export function credentialBody(p: CredentialPlatform, v: CredentialValues, replace = false) {
  const again = replace ? { replace: true as const } : {};
  if (p === "bluesky") {
    const service = v.service.trim();
    return { identifier: v.identifier.trim(), appPassword: v.appPassword.trim(), ...(service ? { service } : {}), ...again };
  }
  return { botToken: v.botToken.trim(), chat: v.chat.trim(), ...again };
}

/** The checks the server makes before it calls the platform, in the server's words, so nothing obvious goes out. */
export function credentialIssue(p: CredentialPlatform, v: CredentialValues): { field: CredentialField; message: string } | null {
  if (p === "bluesky") {
    if (!normalizeIdentifier(v.identifier)) return { field: "identifier", message: "Enter your Bluesky handle or email." };
    if (!v.appPassword.trim()) return { field: "appPassword", message: "Enter the app password you made for Outlly." };
    if (!isAppPasswordShape(v.appPassword))
      return { field: "appPassword", message: "That isn't an app password. In Bluesky open Settings, Privacy and security, App passwords, and make one for Outlly." };
    const why = serviceIssue(v.service);
    return why ? { field: "service", message: why } : null;
  }
  if (!v.botToken.trim()) return { field: "botToken", message: "Paste the bot token BotFather sent you." };
  if (!isBotToken(v.botToken)) return { field: "botToken", message: "That doesn't look like a bot token. Copy the whole token BotFather sent you." };
  if (!parseChat(v.chat)) return { field: "chat", message: "Type the channel as @name or its link, like t.me/name." };
  return null;
}

/** Same words as publicHttpsOrigin on the server; whether the host is public is only the server's to say. */
function serviceIssue(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return "That server address isn't a valid URL.";
  }
  if (u.protocol !== "https:") return "The server address has to start with https://.";
  if (u.username || u.password) return "Take the user name and password out of the server address.";
  return null;
}
