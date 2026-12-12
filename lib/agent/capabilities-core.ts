/**
 * R1410 Outlly Agent: what each connected account can do through Outlly, right now. Pure.
 * PLATFORM_CAPS is what Outlly's own code supports per platform (audit A section 2). capabilityCell() then folds in
 * the account's state, the plan, the admin's switches and the creator's agent permissions, in that order of
 * blame: a platform that cannot do it at all says so first, before any setting the creator could change.
 */
import { PLATFORM_META, type Platform } from "../domain";
import type { AgentPermissions } from "./types";
import { CAPABILITIES, type Capability, type CapabilityCell } from "./views";

export type CapSupport = { level: "yes" | "partial" | "no"; note: string };

const yes = (note = ""): CapSupport => ({ level: "yes", note });
const partial = (note: string): CapSupport => ({ level: "partial", note });
const no = (note: string): CapSupport => ({ level: "no", note });

// R1436: text posts exist in New post (R1425); the agent still prepares posts only from a file in the library.
const NO_TEXT = no("The agent prepares posts from a photo or a video. Write a text post in New post.");
const OUTLLY_SCHEDULE = partial("Outlly holds the post and publishes it at the time you pick.");
/** R1436: Bluesky and Telegram (R1426/R1427) came after the agent; it does nothing there. */
const agentAbsent = (name: string): Record<Capability, CapSupport> => {
  const n = no(`The agent doesn't work on ${name} yet. Post there from New post.`);
  return { publish_video: n, publish_image: n, publish_text: n, schedule: n, read_comments: n, reply_comments: n, read_dms: n, reply_dms: n, analytics: n };
};

export const PLATFORM_CAPS: Record<Platform, Record<Capability, CapSupport>> = {
  instagram: {
    publish_video: yes("Reels."),
    publish_image: yes("Photos and carousels. JPEG only."),
    publish_text: NO_TEXT,
    schedule: OUTLLY_SCHEDULE,
    read_comments: yes(),
    reply_comments: yes(),
    read_dms: yes(),
    reply_dms: yes("Within 24 hours of their last message."),
    analytics: yes(),
  },
  facebook: {
    publish_video: yes("Page videos."),
    publish_image: yes("Page photos."),
    publish_text: NO_TEXT,
    schedule: OUTLLY_SCHEDULE,
    read_comments: no("Outlly can't read Facebook comments yet. Open the post on Facebook to see them."),
    reply_comments: no("Outlly can't reply to Facebook comments yet. Reply on Facebook."),
    read_dms: yes("Messenger."),
    reply_dms: yes("Within 24 hours of their last message."),
    analytics: yes(),
  },
  youtube: {
    publish_video: yes("Shorts."),
    publish_image: no("YouTube only takes videos."),
    publish_text: NO_TEXT,
    schedule: OUTLLY_SCHEDULE,
    read_comments: yes(),
    reply_comments: yes(),
    read_dms: no("YouTube has no direct messages."),
    reply_dms: no("YouTube has no direct messages."),
    analytics: yes(),
  },
  tiktok: {
    publish_video: yes(),
    publish_image: no("Outlly posts videos to TikTok, not photos."),
    publish_text: NO_TEXT,
    schedule: OUTLLY_SCHEDULE,
    read_comments: no("TikTok doesn't let Outlly read comments. Open the TikTok app to see them."),
    reply_comments: no("TikTok doesn't let Outlly reply to comments. Reply in the TikTok app."),
    read_dms: no("TikTok doesn't let Outlly read messages."),
    reply_dms: no("TikTok doesn't let Outlly send messages."),
    analytics: yes(),
  },
  x: {
    publish_video: yes(),
    publish_image: yes("Up to 4 photos."),
    publish_text: NO_TEXT,
    schedule: OUTLLY_SCHEDULE,
    read_comments: partial("Reading replies on X uses paid API credits."),
    reply_comments: yes(),
    read_dms: no("Outlly doesn't read X messages."),
    reply_dms: no("Outlly doesn't send X messages."),
    analytics: partial("Account totals only. X doesn't give Outlly numbers per post."),
  },
  threads: {
    publish_video: yes(),
    publish_image: yes("Photos and carousels."),
    publish_text: NO_TEXT,
    schedule: OUTLLY_SCHEDULE,
    read_comments: yes(),
    reply_comments: yes("Up to 500 characters."),
    read_dms: no("Threads has no messages Outlly can read."),
    reply_dms: no("Threads has no messages Outlly can send."),
    analytics: yes(),
  },
  linkedin: {
    publish_video: yes(),
    publish_image: yes("Photos."),
    publish_text: NO_TEXT,
    schedule: OUTLLY_SCHEDULE,
    read_comments: no("Outlly can't read LinkedIn comments yet. Open the post on LinkedIn."),
    reply_comments: no("Outlly can't reply to LinkedIn comments yet. Reply on LinkedIn."),
    read_dms: no("Outlly doesn't read LinkedIn messages."),
    reply_dms: no("Outlly doesn't send LinkedIn messages."),
    // R1463: LinkedIn post numbers exist behind an admin switch (off). Change this line only when the switch goes on for everyone.
    analytics: partial("Only what Outlly recorded itself. LinkedIn doesn't share post numbers with Outlly."),
  },
  bluesky: agentAbsent("Bluesky"),
  telegram: agentAbsent("Telegram"),
};

const PUBLISHING: readonly Capability[] = ["publish_video", "publish_image", "publish_text", "schedule"];
const X_BILLED: readonly Capability[] = ["publish_video", "publish_image", "schedule", "read_comments", "reply_comments", "analytics"];
const DM_CAPS: readonly Capability[] = ["read_dms", "reply_dms"];

export type CapAccount = {
  id: string;
  platform: Platform;
  status: string;
  /** The token ran out and there is no refresh token to renew it. */
  tokenExpired: boolean;
  practice: boolean;
};

export type CapEnv = {
  /** The platform's API credit is known to be out (Setting platform-credits:<p>). */
  creditsOut: boolean;
  /** The admin left direct messages on for this platform (only Instagram and Facebook have them). */
  dmsOn: boolean;
  /** The plan posts to this platform (Free has no X: xPostLimit -1). */
  onPlan: boolean;
  planName?: string | null;
};

export function capabilityCell(cap: Capability, acct: CapAccount, env: CapEnv, perms: AgentPermissions): CapabilityCell {
  const name = PLATFORM_META[acct.platform].name;
  const support = PLATFORM_CAPS[acct.platform][cap];
  if (support.level === "no") return { state: "unavailable", reason: support.note };
  if (perms.accounts.length && !perms.accounts.includes(acct.id))
    return { state: "blocked_by_settings", reason: "Your agent settings don't include this account." };
  if (perms.platforms.length && !perms.platforms.includes(acct.platform))
    return { state: "blocked_by_settings", reason: `Your agent settings don't include ${name}.` };
  if (PUBLISHING.includes(cap) && !perms.publishing)
    return { state: "blocked_by_settings", reason: "Your agent settings don't let it prepare posts." };
  if (cap === "reply_comments" && !perms.commentReplies)
    return { state: "blocked_by_settings", reason: "Your agent settings don't let it reply to comments." };
  if (cap === "reply_dms" && !perms.dmReplies)
    return { state: "blocked_by_settings", reason: "Your agent settings don't let it reply to messages." };
  if (acct.status === "disconnected") return { state: "reconnect", reason: `This ${name} account is disconnected. Connect it again in Accounts.` };
  if (acct.status !== "connected" || acct.tokenExpired)
    return { state: "reconnect", reason: `${name} needs you to reconnect this account in Accounts.` };
  if (PUBLISHING.includes(cap) && !env.onPlan)
    return { state: "not_on_plan", reason: `Posting to ${name} isn't part of ${env.planName || "your plan"}.` };
  if (DM_CAPS.includes(cap) && !env.dmsOn) return { state: "permission_required", reason: `${name} messages are switched off in Outlly for now.` };
  // A practice account never calls the platform, so the platform's credit does not matter for it.
  if (!acct.practice && env.creditsOut && X_BILLED.includes(cap))
    return { state: "out_of_credits", reason: `${name}'s API credits have run out, so Outlly can't use ${name} until they are topped up.` };
  const practice = acct.practice ? "Practice account: nothing reaches the real platform." : "";
  return { state: "enabled", reason: [practice, support.level === "partial" ? support.note : ""].filter(Boolean).join(" ") };
}

export function capabilityRow(acct: CapAccount, env: CapEnv, perms: AgentPermissions): Record<Capability, CapabilityCell> {
  return Object.fromEntries(CAPABILITIES.map((c) => [c, capabilityCell(c, acct, env, perms)])) as Record<Capability, CapabilityCell>;
}

/** The capability a post of this kind needs. */
export const publishCapFor = (kind: "video" | "image"): Capability => (kind === "image" ? "publish_image" : "publish_video");

/** Plain words for a capability, for the planner prompt and the UI. */
export const CAPABILITY_LABEL: Record<Capability, string> = {
  publish_video: "post videos",
  publish_image: "post photos",
  publish_text: "post text only",
  schedule: "schedule posts",
  read_comments: "read comments",
  reply_comments: "reply to comments",
  read_dms: "read messages",
  reply_dms: "reply to messages",
  analytics: "read post numbers",
};
