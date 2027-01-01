import "server-only";
import { env } from "../env";
import { storage } from "../storage";
import { ASR_VERSION, asrFiles, asrKey, asrLang, type DeviceHint } from "../captions/asr-pack";
import { LOW_LOGPROB } from "../captions/multilingual-core";

/**
 * R1633: who may have captions heard on their own device. ON_DEVICE_CAPTIONS: "" = nobody (Whisper for everyone, the
 * default), a comma separated list of sign-in emails = only those people, "all" = everyone. The email is the signed-in
 * person's own, so a team member is matched by theirs, not the workspace owner's.
 */
export function onDeviceFor(user: { email?: string | null; actor?: { email?: string | null } | null }, setting: string = env.ON_DEVICE_CAPTIONS): boolean {
  const list = setting.toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  if (list.includes("all")) return true;
  const email = (user.actor ? user.actor.email : user.email)?.trim().toLowerCase();
  return !!email && list.includes(email);
}

/** Long enough for the download to start on a slow phone; a finished download is kept, so the link is needed once. */
const LINK_TTL = 30 * 60;

/**
 * The links a browser needs to hear this video itself, or null. Only for a language the engine was measured on, and
 * only when that language is sure: the engine hears everything as the language it is told.
 */
export async function deviceHint(picked: string, heard: { language: string; logprob?: number }): Promise<DeviceHint | null> {
  const lang = picked ? asrLang(picked) : (heard.logprob ?? 0) >= LOW_LOGPROB ? asrLang(heard.language) : "";
  if (!lang) return null;
  const files = [...new Set([true, false].flatMap((fast) => Object.values(asrFiles(lang, fast))))];
  try {
    const urls = await Promise.all(files.map(async (f) => [f.name, await storage.signedUrl(asrKey(f), LINK_TTL)] as const));
    return { v: ASR_VERSION, lang, urls: Object.fromEntries(urls) };
  } catch (e) {
    console.warn("[transcribe] on-device links:", (e as Error).message);
    return null;
  }
}
