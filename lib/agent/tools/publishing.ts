import "server-only";
import { z } from "zod";
import { db } from "../../db";
import { HttpError } from "../../http";
import { ownedMedia, ownedPost } from "../../services";
import { savePost, schedulePost, unschedulePost } from "../../posts/compose";
import { checkPostSchedule } from "../../posts/guard-server";
import { postRoom } from "../../schedule/calendar-server";
import { launchReadiness } from "../../posts/readiness-server";
import { copyLimitIssues } from "../../posts/limits";
import { FORMAT_LABEL, formatIssues, isImageMime, supportsFormat, type PostFormat } from "../../formats";
import { checkPostLimit, periodKey, postUsage } from "../../billing/entitlements";
import { isPlatform, PLATFORM_META, type Platform } from "../../domain";
import { isPracticeAccount, publisherForAccount } from "../../social/registry";
import { fmtHandle } from "../../handle";
import type { SessionUser } from "../../auth";
import { accountCapabilities } from "../capabilities";
import { CAPABILITY_LABEL, publishCapFor } from "../capabilities-core";
import { CAPABILITIES, type AccountCapsView } from "../views";
import type { AgentTool, ApprovalKind, Availability, ToolCtx, ToolResult } from "../types";
import { allowedAccount, always, asCreator, depCaptions, depHashtags, depPostId, depStory, fromError, idInput, platformsInput } from "./common";
import { approvalSummary, listNames, postPayload, samePayload, statusReport, whenLabel, type PostActionPayload, type PostSnapshot } from "./publishing-core";

/** R1410: the publishing tools. Every write goes through lib/posts/compose.ts, the same code the composer runs. */

const name = (p: Platform) => PLATFORM_META[p].name;

const needsPublishing = async (ctx: Pick<ToolCtx, "settings">): Promise<Availability> =>
  ctx.settings.permissions.publishing ? { ok: true } : { ok: false, outcome: "permission_required", reason: "Your agent settings don't let it prepare posts." };

const needsDrafts = async (ctx: Pick<ToolCtx, "settings">): Promise<Availability> =>
  ctx.settings.permissions.drafts ? { ok: true } : { ok: false, outcome: "permission_required", reason: "Your agent settings don't let it create drafts." };

async function capsFor(ctx: ToolCtx): Promise<AccountCapsView[]> {
  return (await accountCapabilities(ctx.ownerId, ctx.scope, ctx.settings, ctx.now)).filter((a) => allowedAccount(ctx, { id: a.accountId, platform: a.platform }));
}

const listAccounts: AgentTool<Record<string, never>> = {
  name: "list_connected_accounts",
  category: "publishing",
  title: "Check connected accounts",
  description: "Lists the social accounts the agent may use, with practice accounts marked.",
  input: z.object({}).strict() as unknown as z.ZodType<Record<string, never>>,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx) {
    try {
      const accts = await capsFor(ctx);
      const accounts = accts.map((a) => ({ accountId: a.accountId, platform: a.platform, handle: a.handle, displayName: a.displayName, practice: a.practice, status: a.status }));
      if (!accounts.length) return { outcome: "permission_required", output: { accounts }, message: "No connected accounts the agent may use. Connect one in Accounts, or check your agent settings." };
      const words = accounts.map((a) => `${name(a.platform)}${shown(a.handle, a.displayName)}${a.practice ? " (practice)" : ""}${a.status !== "connected" ? " (needs reconnecting)" : ""}`);
      return { outcome: "ok", output: { accounts }, message: `Accounts the agent may use: ${listNames(words)}.` };
    } catch (e) {
      return fromError(e, "The accounts could not be read.");
    }
  },
};

const shown = (handle: string | null, displayName: string | null) => {
  const v = fmtHandle(handle) || (displayName ?? "").trim();
  return v ? ` ${v}` : "";
};

const capsInput = z.object({ platforms: platformsInput.optional(), capability: z.enum(CAPABILITIES).optional() });

const checkCapabilities: AgentTool<z.infer<typeof capsInput>> = {
  name: "check_platform_capabilities",
  category: "publishing",
  title: "Check what each platform allows",
  description: "Says, per account, what the agent can do there (post, schedule, read or reply to comments and messages, analytics) and why not.",
  input: capsInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    try {
      const accts = (await capsFor(ctx)).filter((a) => !input.platforms || input.platforms.includes(a.platform));
      const missing = (input.platforms ?? []).filter((p) => !accts.some((a) => a.platform === p));
      const caps = input.capability ? [input.capability] : [...CAPABILITIES];
      const accounts = accts.map((a) => ({ accountId: a.accountId, platform: a.platform, handle: a.handle, practice: a.practice, caps: Object.fromEntries(caps.map((c) => [c, a.caps[c]])) }));
      const blocked = accts.flatMap((a) => caps.filter((c) => a.caps[c].state !== "enabled").map((c) => `${name(a.platform)} can't ${CAPABILITY_LABEL[c]}: ${a.caps[c].reason}`));
      const lines = [
        missing.length ? `No connected ${listNames(missing.map(name))} account the agent may use.` : "",
        input.capability ? blocked.join(" ") : blocked.length ? `${blocked.length} things are not possible right now; see the list.` : "",
      ].filter(Boolean);
      const ok = accts.length > 0 && (!input.capability || accts.some((a) => a.caps[input.capability!].state === "enabled"));
      return { outcome: ok ? "ok" : "not_supported", output: { accounts, missing }, message: lines.join(" ") || "Checked what each account allows." };
    } catch (e) {
      return fromError(e, "The platform checks could not be run.");
    }
  },
};

type Copy = { platform: Platform; title: string | null; caption: string | null; description: string | null; hashtags: string | null };

function copyFromDeps(ctx: ToolCtx, platforms: Platform[]): Copy[] {
  const caps = depCaptions(ctx);
  const tags = depHashtags(ctx);
  return platforms.map((p) => {
    const it = caps?.items.find((i) => i.platform === p);
    return { platform: p, title: it?.title ?? null, caption: it?.caption ?? caps?.core ?? null, description: it?.description ?? null, hashtags: tags[p] ?? it?.hashtags ?? null };
  });
}

const validateInput = z.object({ postId: idInput.optional(), mediaId: idInput.optional(), platforms: platformsInput.optional(), when: z.string().datetime().optional() });

const validateContent: AgentTool<z.infer<typeof validateInput>> = {
  name: "validate_content_for_platform",
  category: "publishing",
  title: "Check the post fits each platform",
  description: "Runs Outlly's own checks: caption and title limits, the file's format and size per platform, and clashes with booked posts.",
  input: validateInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 15_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    try {
      const postId = input.postId ?? depPostId(ctx);
      if (postId) {
        const at = input.when ? new Date(input.when) : new Date(ctx.now.getTime() + 5 * 60_000);
        const r = await asCreator(ctx, (u) => checkPostSchedule(u.id, postId, at));
        const issues = r.issues.filter((i) => input.when || (i.code !== "too_soon" && i.code !== "schedule_conflict")).map((i) => ({ platform: i.platform ?? null, code: i.code, message: i.message }));
        if (issues.length) return { outcome: "failed", output: { postId, issues }, message: `Fix before posting: ${issues.map((i) => i.message).join(" ")}` };
        return { outcome: "ok", output: { postId, issues }, message: "The post passes every platform's checks." };
      }
      const mediaId = input.mediaId;
      if (!mediaId) return { outcome: "needs_info", message: "There is nothing to check yet.", question: "Which video or photo should I check?" };
      const platforms = input.platforms ?? (depCaptions(ctx)?.items.map((i) => i.platform) ?? []);
      if (!platforms.length) return { outcome: "needs_info", message: "I need to know where this is going.", question: "Which platforms should this go to?" };
      const media = await asCreator(ctx, (u) => ownedMedia(u.id, mediaId));
      const format: PostFormat = isImageMime(media.mimeType) ? "photo" : "video";
      const accounts = await db.socialAccount.findMany({ where: { userId: ctx.ownerId, platform: { in: platforms }, status: "connected" }, select: { id: true, platform: true, platformUserId: true } });
      const issues: { platform: Platform; code: string; message: string }[] = [];
      for (const c of copyFromDeps(ctx, platforms)) {
        if (!supportsFormat(c.platform, format)) {
          issues.push({ platform: c.platform, code: "format", message: `${name(c.platform)} can't take a ${FORMAT_LABEL[format].toLowerCase()} from Outlly yet.` });
          continue;
        }
        for (const i of copyLimitIssues({ ...c, firstComment: null }, format)) issues.push({ platform: c.platform, code: "platform_limit", message: i.message });
        const acct = accounts.find((a) => a.platform === c.platform && allowedAccount(ctx, a));
        if (!acct) {
          issues.push({ platform: c.platform, code: "not_connected", message: `No connected ${name(c.platform)} account the agent may use.` });
          continue;
        }
        try {
          // The app's own split (lib/posts/guard-server.ts): validateMedia is the video check; photos use the format rules.
          const publisher = publisherForAccount(c.platform, acct);
          const checks = format === "video" ? publisher.validateMedia(media) : formatIssues(c.platform, format, [media]).filter((i) => i.level === "error");
          for (const m of checks) issues.push({ platform: c.platform, code: "media", message: m.message });
        } catch {
          issues.push({ platform: c.platform, code: "not_configured", message: `${name(c.platform)} is not set up on this server, so it can't be posted to.` });
        }
      }
      if (issues.length) return { outcome: "failed", output: { mediaId, issues }, message: `Fix before posting: ${issues.map((i) => i.message).join(" ")}` };
      return { outcome: "ok", output: { mediaId, issues }, message: `The file and captions fit ${listNames(platforms.map(name))}.` };
    } catch (e) {
      return fromError(e, "The checks could not be run.");
    }
  },
};

/** The composer's clientKey rule allows letters, digits, _ and - only, so the step id is joined with "_". */
export const draftKey = (stepId: string) => `agent_${stepId}`.slice(0, 64);

const draftInput = z.object({ mediaId: idInput, platforms: platformsInput, title: z.string().trim().max(200).optional(), accountIds: z.array(idInput).max(20).optional() });

async function pickAccounts(ctx: ToolCtx, platforms: Platform[], wanted?: string[]) {
  const rows = await db.socialAccount.findMany({ where: { userId: ctx.ownerId, platform: { in: platforms }, status: "connected" }, orderBy: { createdAt: "asc" }, select: { id: true, platform: true, platformUserId: true } });
  const out = new Map<Platform, { id: string; practice: boolean }>();
  for (const p of platforms) {
    const ok = rows.filter((a) => a.platform === p && allowedAccount(ctx, a) && (!wanted?.length || wanted.includes(a.id)));
    if (ok[0]) out.set(p, { id: ok[0].id, practice: isPracticeAccount(ok[0]) });
  }
  return out;
}

const createDraft: AgentTool<z.infer<typeof draftInput>> = {
  name: "create_post_draft",
  category: "publishing",
  title: "Save the draft",
  description: "Saves the post as a draft in Create with the captions written, one destination per platform. Nothing is sent.",
  input: draftInput,
  risk: "low",
  sideEffect: "internal",
  approval: "settings",
  timeoutMs: 20_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: needsDrafts,
  async run(ctx, input) {
    try {
      const accounts = await pickAccounts(ctx, input.platforms, input.accountIds);
      const platforms = input.platforms.filter((p) => accounts.has(p));
      const dropped = input.platforms.filter((p) => !accounts.has(p));
      if (!platforms.length) return { outcome: "permission_required", message: `No connected ${listNames(input.platforms.map(name))} account the agent may use. Connect one in Accounts.` };
      const s = depStory(ctx);
      const out = await asCreator(ctx, async (u) => {
        const media = await ownedMedia(u.id, input.mediaId);
        const format: PostFormat = isImageMime(media.mimeType) ? "photo" : "video";
        const targets = copyFromDeps(ctx, platforms).map((c) => ({ ...c, accountId: accounts.get(c.platform)!.id }));
        return savePost(u, {
          mediaId: input.mediaId,
          title: input.title ?? s?.hook?.slice(0, 200) ?? null,
          story: s?.story?.slice(0, 4000) ?? null,
          hook: s?.hook?.slice(0, 500) ?? null,
          format,
          ...(format === "video" ? {} : { items: [{ mediaId: input.mediaId }] }),
          targets,
          clientKey: draftKey(ctx.stepId),
        });
      });
      const practice = platforms.filter((p) => accounts.get(p)!.practice);
      const notes = [
        dropped.length ? `Left out ${listNames(dropped.map(name))}: no connected account the agent may use.` : "",
        practice.length ? `${listNames(practice.map(name))} ${practice.length === 1 ? "is a practice account" : "are practice accounts"}: nothing will reach the real platform.` : "",
      ].filter(Boolean);
      return {
        outcome: "ok",
        output: { postId: out.post.id, platforms, practice, dropped, link: `/create?post=${out.post.id}` },
        message: `Saved a draft for ${listNames(platforms.map(name))}. Nothing has been sent.${notes.length ? ` ${notes.join(" ")}` : ""}`,
      };
    } catch (e) {
      return fromError(e, "The draft could not be saved.");
    }
  },
};

async function snapshot(ctx: ToolCtx, postId: string): Promise<PostSnapshot | null> {
  try {
    return await asCreator(ctx, async (u) => {
      const p = await ownedPost(u.id, postId);
      const ids = p.targets.map((t) => t.socialAccountId).filter((x): x is string => !!x);
      const accts = ids.length ? await db.socialAccount.findMany({ where: { id: { in: ids }, userId: ctx.ownerId }, select: { id: true, platformUserId: true } }) : [];
      return {
        id: p.id,
        mediaId: p.mediaId,
        format: p.format,
        status: p.status,
        scheduledAt: p.scheduledAt,
        itemIds: p.items.map((i) => i.mediaId),
        targets: p.targets.map((t) => {
          const a = accts.find((x) => x.id === t.socialAccountId);
          return { platform: t.platform, title: t.title, caption: t.caption, description: t.description, hashtags: t.hashtags, firstComment: t.firstComment, accountId: t.socialAccountId, practice: t.practice || (!!a && isPracticeAccount(a)), platformStatus: t.platformStatus };
        }),
      };
    });
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

const launchInput = z.object({ postId: idInput.optional(), when: z.string().datetime().optional() });
type LaunchInput = z.infer<typeof launchInput>;

/** The browser's edited payload is untrusted: only the text fields are read; ids, accounts, media and time come from the DB. */
const CopyChanges = z.object({
  targets: z
    .array(z.object({ platform: z.string(), title: z.string().max(200).nullish(), caption: z.string().max(5000).nullish(), description: z.string().max(5000).nullish(), hashtags: z.string().max(1000).nullish(), firstComment: z.string().max(10_000).nullish() }))
    .min(1)
    .max(12),
});

const claimKey = (ownerId: string, approvalId: string) => `idem:${ownerId}:agent-launch:${approvalId}`.slice(0, 190);

const CLAIM_PENDING = "pending";
/**
 * 10 minutes. A claim left "pending" this long belongs to a runner that died; it may be taken over. The claim is not
 * heartbeated, so this must stay well above LEASE_MS (90 s, state-core.ts): the engine caps every tool call below the
 * lease, so a slow but live sender always finishes long before its claim can look dead and be sent a second time.
 */
export const CLAIM_STALE_MS = 600_000;
const LIVE_STATES = new Set(["queued", "uploading", "processing", "published"]);

/**
 * One send per approval. claimed = this call owns it; reclaimed = it took over a dead runner's claim; busy = another
 * runner is on it right now; finished = this approval already sent.
 */
export async function claimLaunch(key: string): Promise<"claimed" | "reclaimed" | "busy" | "finished"> {
  let tookOver = false;
  for (let i = 0; i < 2; i++) {
    const made = await db.setting.create({ data: { key, value: CLAIM_PENDING }, select: { key: true } }).then(
      () => true,
      () => false,
    );
    if (made) return tookOver ? "reclaimed" : "claimed";
    const row = await db.setting.findUnique({ where: { key } });
    if (!row) continue;
    if (row.value !== CLAIM_PENDING) return "finished";
    if (Date.now() - row.updatedAt.getTime() <= CLAIM_STALE_MS || i > 0) return "busy";
    await db.setting.deleteMany({ where: { key, value: CLAIM_PENDING, updatedAt: row.updatedAt } });
    tookOver = true;
  }
  return "busy";
}

const finishClaim = (key: string, postId: string) => db.setting.updateMany({ where: { key }, data: { value: JSON.stringify({ status: 202, body: { postId } }) } }).catch(() => {});

/** The post shows exactly the send this approval asked for: booked at that time, or every approved destination picked up. */
function inApprovedState(snap: PostSnapshot, p: PostActionPayload, mode: "now" | "schedule") {
  if (mode === "schedule") return snap.status === "scheduled" && !!p.when && snap.scheduledAt?.toISOString() === p.when;
  // R1492: a platform going to several accounts is picked up once every one of its destinations is.
  return p.targets.length > 0 && p.targets.every((t) => { const mine = snap.targets.filter((x) => x.platform === t.platform); return mine.length > 0 && mine.every((x) => LIVE_STATES.has(x.platformStatus ?? "")); });
}

const alreadyUsed = (postId: string): ToolResult => ({
  outcome: "failed",
  output: { postId },
  message: "This approval was already used, and the post was changed afterwards. Nothing more was sent. Approve it again if you want it sent.",
});

function launchTool(mode: "now" | "schedule"): AgentTool<LaunchInput> {
  const kind: ApprovalKind = mode === "now" ? "publish" : "schedule";
  const verb = mode === "now" ? "publish" : "schedule";

  async function payloadFor(ctx: ToolCtx, input: LaunchInput): Promise<{ payload: PostActionPayload; snap: PostSnapshot } | ToolResult> {
    const postId = input.postId ?? depPostId(ctx);
    if (!postId) return { outcome: "failed", message: `There is no draft to ${verb}.` };
    const snap = await snapshot(ctx, postId);
    if (!snap) return { outcome: "failed", message: "That post is gone." };
    let when: Date | null = null;
    if (mode === "schedule") {
      if (!input.when) return { outcome: "needs_info", message: "I need a time to book it for.", question: "When should it go out?" };
      when = new Date(input.when);
    }
    return { payload: postPayload(snap, mode, when), snap };
  }

  /**
   * The plan's post limit, read-only, the way launchPost takes the slot (lib/services.ts holdPostSlot): a booked post
   * moving time, or a post already counted this period, costs nothing. Run before asking, so no pointless approval.
   */
  /**
   * R1571: the same authoritative account check Create's Final approval runs (lib/posts/readiness-server), for what
   * launchPost doesn't check on its own: a token that ran out with nothing to refresh it, and posting not allowed by
   * the grants the platform gave. Asked before the approval is requested and again right before it goes, so an agent
   * never asks to approve, or sends, a post one of its accounts can't take. The step waits for a reconnect, then retries.
   */
  const accountBlock = (ctx: ToolCtx, postId: string): Promise<ToolResult | null> =>
    asCreator(ctx, async (u) => {
      const r = await launchReadiness(u.id, postId, "now", null);
      const held = r.issues.filter((i) => i.area === "account" && (i.code === "token_expired" || i.code === "missing_permission"));
      if (!held.length) return null;
      return { outcome: "permission_required", output: { postId, issues: held, reconnect: "/accounts" }, message: held.map((i) => i.message).join(" ") } satisfies ToolResult;
    });
  const planBlock = (ctx: ToolCtx, postId: string): Promise<ToolResult | null> =>
    asCreator(ctx, async (u) => {
      const post = await db.post.findFirst({ where: { id: postId, userId: u.id }, select: { status: true, launchedAt: true } });
      if (!post || (post.status === "scheduled" && post.launchedAt)) return null;
      const usage = await postUsage(u.id);
      if (usage.postLimit <= 0) return null;
      if (await db.featureUse.findFirst({ where: { userId: u.id, feature: "post", period: periodKey(usage.postPeriod), ref: postId.slice(0, 120) }, select: { id: true } })) return null;
      try {
        checkPostLimit(usage, usage.used);
        return null;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        return { outcome: "permission_required", output: { postId, feature: "posts", upgrade: "/billing" }, message: e.message };
      }
    });

  const approvalFor = (ctx: ToolCtx, payload: PostActionPayload): ToolResult => ({
    outcome: "needs_approval",
    output: { postId: payload.postId, link: `/create?post=${payload.postId}` },
    message: `Waiting for your approval to ${verb} this post.`,
    approval: {
      kind,
      platform: payload.targets.length === 1 ? payload.targets[0].platform : null,
      accountId: payload.targets.length === 1 ? payload.targets[0].accountId : null,
      summary: approvalSummary(payload, ctx.tz),
      payload,
      risk: "high",
      reason: "Posting to your accounts always needs your approval.",
      context: { link: `/create?post=${payload.postId}`, practice: payload.targets.filter((t) => t.practice).map((t) => t.platform) },
    },
  });

  return {
    name: mode === "now" ? "publish_approved_post" : "schedule_post",
    category: "publishing",
    title: mode === "now" ? "Publish (after your approval)" : "Schedule (after your approval)",
    description:
      mode === "now"
        ? "Asks you to approve the exact captions and destinations, then sends the post now. Never sends without your approval."
        : "Asks you to approve the exact captions, destinations and time, then books the post. Never books without your approval.",
    input: launchInput,
    risk: "high",
    sideEffect: "external",
    approval: "always",
    timeoutMs: 30_000,
    maxAttempts: 2,
    idempotent: true,
    cancellable: true,
    available: needsPublishing,
    async run(ctx, input) {
      try {
        const got = await payloadFor(ctx, input);
        if (!("payload" in got)) return got;
        const { payload, snap } = got;
        const approved = ctx.approved ? (ctx.approved.payload as PostActionPayload) : null;
        const key = ctx.approved ? claimKey(ctx.ownerId, ctx.approved.approvalId) : null;
        // A finished claim: this approval already sent. Report it, never send a second time.
        if (approved && key) {
          const row = await db.setting.findUnique({ where: { key } });
          if (row && row.value !== CLAIM_PENDING) return inApprovedState(snap, approved, mode) ? sent(ctx, snap.id, mode, approved, true) : alreadyUsed(snap.id);
        }
        if (!payload.targets.length) return { outcome: "failed", output: { postId: snap.id }, message: "Every destination of this post is already live, so there is nothing to send." };
        if (mode === "schedule" && new Date(payload.when!).getTime() < ctx.now.getTime() + 60_000) return { outcome: "needs_info", message: "That time has already passed.", question: "When should it go out instead?" };

        if (!approved || !key) {
          if (["publishing", "published"].includes(snap.status)) return { outcome: "failed", output: { postId: snap.id }, message: "This post has already gone out." };
          if (mode === "schedule") {
            const r = await asCreator(ctx, (u) => checkPostSchedule(u.id, snap.id, new Date(payload.when!)));
            if (r.issues.length) return { outcome: "failed", output: { postId: snap.id, issues: r.issues }, message: `It can't be booked yet: ${r.issues.map((i) => i.message).join(" ")}` };
            // R1589: the creator's posting limit, the same check Launch makes, before asking for an approval it would refuse.
            const room = await postRoom(ctx.ownerId, snap.id, new Date(payload.when!), { tz: ctx.tz, now: ctx.now });
            if (!room.ok) return { outcome: "failed", output: { postId: snap.id, issues: [{ code: "calendar_conflict", message: room.message }], next: room.next?.toISOString() ?? null }, message: `It can't be booked then: ${room.message}` };
          }
          const blocked = (await accountBlock(ctx, snap.id)) ?? (await planBlock(ctx, snap.id));
          if (blocked) return blocked;
          return approvalFor(ctx, payload);
        }

        // Only the payload the creator approved, never anything newer.
        if (!samePayload(approved, payload)) return { outcome: "failed", output: { postId: snap.id }, message: "The post changed after you approved it, so nothing was sent. Approve the new version." };
        // Already sent as approved (a retry): the claim below answers with that send, whatever the token says now.
        const held = inApprovedState(snap, approved, mode) ? null : await accountBlock(ctx, snap.id);
        if (held) return held;
        const claim = await claimLaunch(key);
        if (claim === "busy") return { outcome: "waiting", output: { postId: snap.id }, retryAfterMs: 30_000, message: "This post is already being sent. Checking again shortly." };
        if (claim === "finished") return inApprovedState(snap, approved, mode) ? sent(ctx, snap.id, mode, approved, true) : alreadyUsed(snap.id);
        // Reclaimed after a crash: if the post already shows this send, do not send it again.
        if (claim === "reclaimed" && inApprovedState(snap, approved, mode)) {
          await finishClaim(key, snap.id);
          return sent(ctx, snap.id, mode, approved, true);
        }
        try {
          await asCreator(ctx, (u: SessionUser) => schedulePost(u, snap.id, { mode, ...(payload.when ? { scheduledAt: payload.when } : {}), confirmed: true }, "realistic"));
        } catch (e) {
          await db.setting.deleteMany({ where: { key, value: CLAIM_PENDING } }).catch(() => {});
          throw e;
        }
        await finishClaim(key, snap.id);
        return sent(ctx, snap.id, mode, payload, false);
      } catch (e) {
        if (e instanceof HttpError && e.code === "PLAN_LIMIT") return { outcome: "permission_required", output: { ...(e.extra ?? {}), upgrade: "/billing" }, message: e.message };
        return fromError(e, `The post could not be ${mode === "now" ? "sent" : "booked"}.`);
      }
    },
    async current(ctx, input) {
      const got = await payloadFor(ctx, input);
      if (!("payload" in got)) return null;
      const p = got.payload;
      return { kind, accountId: p.targets.length === 1 ? p.targets[0].accountId : null, platform: p.targets.length === 1 ? p.targets[0].platform : null, payload: p };
    },
    async edit(ctx, input, _approval, changes) {
      try {
        const c = CopyChanges.safeParse(changes);
        if (!c.success) return { outcome: "failed", message: "Those changes could not be read." };
        const postId = input.postId ?? depPostId(ctx);
        if (!postId) return { outcome: "failed", message: "That post is gone." };
        await asCreator(ctx, async (u) => {
          const p = await ownedPost(u.id, postId);
          const targets = p.targets
            .filter((t) => isPlatform(t.platform))
            .map((t) => {
              const ch = c.data.targets.find((x) => x.platform === t.platform);
              const pick = (k: "title" | "caption" | "description" | "hashtags" | "firstComment") => (ch && ch[k] !== undefined ? (ch[k] ?? null) : t[k]);
              return { platform: t.platform, title: pick("title"), caption: pick("caption"), description: pick("description"), hashtags: pick("hashtags"), firstComment: pick("firstComment"), accountId: t.socialAccountId };
            });
          await savePost(u, {
            postId: p.id,
            mediaId: p.mediaId,
            title: p.title,
            story: p.story,
            storyMeta: p.storyMeta,
            hook: p.hook,
            format: p.format,
            ...(p.format === "video" ? {} : { items: p.items.map((i) => ({ mediaId: i.mediaId, altText: i.altText })) }),
            targets,
          });
        });
        const got = await payloadFor(ctx, { ...input, postId });
        if (!("payload" in got)) return got;
        return approvalFor(ctx, got.payload);
      } catch (e) {
        return fromError(e, "Your changes could not be saved.");
      }
    },
  };
}

function sent(ctx: ToolCtx, postId: string, mode: "now" | "schedule", p: PostActionPayload, again: boolean): ToolResult {
  const real = p.targets.filter((t) => !t.practice).map((t) => name(t.platform));
  const practice = p.targets.filter((t) => t.practice).map((t) => name(t.platform));
  const practiceLine = practice.length ? ` ${listNames(practice)} ${practice.length === 1 ? "is a practice account" : "are practice accounts"}: nothing reaches the real platform there.` : "";
  const where = listNames([...real, ...practice]);
  const output = { postId, mode, when: p.when, platforms: p.targets.map((t) => t.platform), practice: p.targets.filter((t) => t.practice).map((t) => t.platform), link: `/create?post=${postId}` };
  if (mode === "schedule") return { outcome: "ok", output, message: `${again ? "Already booked" : "Booked"} for ${whenLabel(p.when!, ctx.tz)} on ${where}. Not sent yet.${practiceLine}` };
  return { outcome: "ok", output, message: `${again ? "Already handed" : "Handed"} to Outlly's publisher for ${where}. Not live until each platform confirms; the next step checks.${practiceLine}` };
}

const postInput = z.object({ postId: idInput.optional() });

const postStatus: AgentTool<z.infer<typeof postInput>> = {
  name: "get_post_status",
  category: "publishing",
  title: "Check it went out",
  description: "Waits until every destination of the post has settled, then reports each platform: live (with link), failed (why), or practice.",
  input: postInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 3,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    try {
      const postId = input.postId ?? depPostId(ctx);
      if (!postId) return { outcome: "failed", message: "There is no post to check." };
      const p = await asCreator(ctx, (u) => ownedPost(u.id, postId));
      const r = statusReport(p, p.targets.map((t) => ({ platform: t.platform, platformStatus: t.platformStatus, practice: t.practice, errorCode: t.errorCode, url: t.platformUrl, publishedAt: t.publishedAt })), ctx.now);
      return { outcome: r.outcome, output: r.output, message: r.message, ...(r.retryAfterMs ? { retryAfterMs: r.retryAfterMs } : {}) };
    } catch (e) {
      return fromError(e, "The post's status could not be read.");
    }
  },
};

const cancelPost: AgentTool<z.infer<typeof postInput>> = {
  name: "cancel_scheduled_post",
  category: "publishing",
  title: "Take it off the schedule",
  description: "Takes a booked post off the schedule (back to a draft), or stops destinations not sent yet. Live posts stay live.",
  input: postInput,
  risk: "low",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 15_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: false,
  available: always,
  async run(ctx, input) {
    try {
      const postId = input.postId ?? depPostId(ctx);
      if (!postId) return { outcome: "failed", message: "There is no post to take off the schedule." };
      const r = await asCreator(ctx, (u) => unschedulePost(u, postId));
      if ("unscheduled" in r && r.unscheduled) return { outcome: "ok", output: { postId, unscheduled: true, stopped: 0 }, message: "Took the post off the schedule. It is a draft again." };
      if (r.stopped > 0) return { outcome: "ok", output: { postId, unscheduled: false, stopped: r.stopped }, message: `Stopped ${r.stopped} ${r.stopped === 1 ? "destination" : "destinations"} that had not been sent. Anything already live stays live.` };
      return { outcome: "failed", output: { postId, unscheduled: false, stopped: 0 }, message: "Nothing was stopped: the post was not booked, or it had already gone out." };
    } catch (e) {
      return fromError(e, "The post could not be taken off the schedule.");
    }
  },
};

export const publishingTools: AgentTool<any, any>[] = [listAccounts, checkCapabilities, validateContent, createDraft, launchTool("schedule"), launchTool("now"), postStatus, cancelPost];

export { publishCapFor };
