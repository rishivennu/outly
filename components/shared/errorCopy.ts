import { humanError, PLATFORM_META, type Platform } from "@/lib/domain";
import { TOPIC_REJECTED, topicRejected } from "@/lib/target-options";

/**
 * Friendly copy for the codes the platform layer added after humanError() was written.
 * Everything else falls through to the shared map, and the raw code/detail stays on screen.
 */
export function targetErrorCopy(platform: Platform, code: string | null | undefined, options?: unknown): ReturnType<typeof humanError> {
  const name = PLATFORM_META[platform].name;
  // R1438: `options` = the place's stored choices; a refused Threads post that had a topic says so on its card.
  if (topicRejected(platform, code, options)) return { ...humanError(platform, code), title: TOPIC_REJECTED };
  switch (code) {
    case "FORBIDDEN":
      return { title: `${name} wouldn't allow this one: the account doesn't have permission for it yet.`, action: "Let's try again", kind: "retry" as const };
    case "NEEDS_APPROVAL":
      return { title: "Waiting on a teammate's approval before this goes out.", action: "Open the review", kind: "retry" as const };
    case "DUPLICATE":
      return { title: `${name} already has this one, so we didn't post it twice.`, action: "Send it anyway", kind: "retry" as const };
    case "PLATFORM_OFF":
      return { title: `${name} is switched off on Outlly right now, so this one wasn't sent there. The rest of the post is fine.`, action: "Try again later", kind: "retry" as const };
    default:
      return humanError(platform, code);
  }
}
