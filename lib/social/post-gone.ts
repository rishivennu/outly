import "server-only";
import type { SocialAccount } from "@prisma/client";
import type { Platform } from "../domain";
import { liveAccount } from "../live/account";
import { publisherForAccount } from "./registry";

/**
 * R1454: a post its platform no longer has (deleted, archived or taken down there) used to look like any other
 * refused read. Instagram answers it with a plain HTTP 400 (Graph code 100, subcode 33), which httpFailure can only
 * call MEDIA_REJECTED, the same code as a media type with no insights. So its comments and numbers kept being asked
 * for, the post stayed "published" in Outlly, and the creator was told "MEDIA_REJECTED".
 *
 * postState asks the platform's own existence check (SocialPublisher.exists): "gone" only when that check says the
 * post is not there, "up" when it says it is. A platform with no such check, a practice account, or a check that
 * could not answer are all "unknown". Never a guess. stateAfter is the same question after a failed read, asked
 * only for the codes a missing post can hide behind.
 */
export const MAYBE_GONE: readonly string[] = ["MEDIA_REJECTED", "UNKNOWN"];

export type PostState = "gone" | "up" | "unknown";

export async function postState(platform: Platform, account: SocialAccount, platformPostId: string): Promise<PostState> {
  try {
    const publisher = publisherForAccount(platform, account);
    if (!publisher.exists) return "unknown";
    return (await publisher.exists(await liveAccount(account), platformPostId)) ? "up" : "gone";
  } catch {
    return "unknown";
  }
}

export async function stateAfter(platform: Platform, account: SocialAccount, platformPostId: string, code: string): Promise<PostState> {
  return MAYBE_GONE.includes(code) ? postState(platform, account, platformPostId) : "unknown";
}

/** The platform's own error numbers from a failed call, for a log line ("100/33"). Never the response body. */
export function platformErrorRef(technical: string | null | undefined): string | null {
  if (!technical) return null;
  const code = /"code"\s*:\s*(\d{1,6})\b/.exec(technical)?.[1];
  if (!code) return null;
  const sub = /"error_subcode"\s*:\s*(\d{1,9})\b/.exec(technical)?.[1];
  return sub ? `${code}/${sub}` : code;
}
