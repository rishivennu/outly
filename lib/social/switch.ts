import "server-only";
import { HttpError } from "../http";
import { CREDENTIAL_PLATFORMS, isCredentialPlatform, PLATFORM_META, type CredentialPlatform } from "../domain";
import { credentialPlatformUsable } from "./keys";

/*
 * R1426/R1427: what the Bluesky and Telegram switch stops while it is off (credentialPlatformUsable). Connecting is
 * refused by the connect and credentials routes; this file is the rest: booking (savePost, launchPost, retry, bulk,
 * duplicate, reschedule) and the words the publish worker leaves on a destination it did not send.
 */

export const switchedOffRefusal = (p: CredentialPlatform) => `${PLATFORM_META[p].name} isn't open on Outlly yet.`;

export const switchedOffFailure = (p: CredentialPlatform) =>
  `${PLATFORM_META[p].name} is switched off on Outlly right now, so this post was not sent there. Nothing else in the post is affected.`;

/** The first of `platforms` this owner may not use right now, or null. */
export async function firstSwitchedOff(ownerUserId: string, platforms: readonly string[]): Promise<CredentialPlatform | null> {
  for (const p of new Set(platforms)) if (isCredentialPlatform(p) && !(await credentialPlatformUsable(p, ownerUserId))) return p;
  return null;
}

/** Every platform this owner may not use right now, for lists built from code (the MCP tool list). */
export async function switchedOffFor(ownerUserId: string): Promise<CredentialPlatform[]> {
  const off: CredentialPlatform[] = [];
  for (const p of CREDENTIAL_PLATFORMS) if (!(await credentialPlatformUsable(p, ownerUserId))) off.push(p);
  return off;
}

/** Refuses before anything is written. 403 like a place the person can't post to; never PLAN_LIMIT (there is nothing to buy). */
export async function assertPlatformsOpen(ownerUserId: string, platforms: readonly string[]) {
  const off = await firstSwitchedOff(ownerUserId, platforms);
  if (off) throw new HttpError(403, switchedOffRefusal(off), "PLATFORM_OFF", { platform: off });
}
