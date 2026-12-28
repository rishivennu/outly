import { z } from "zod";
import { CAPTION_ASKS, PIP_ASKS } from "./ai/pip-asks";
import { PLATFORM_META, PLATFORMS, type Platform } from "./domain";
import { MAX_SLIDES, POST_FORMATS } from "./formats";
import { DISPOSABLE_MESSAGE, isDisposableEmail } from "./disposable-email";
import { optionsSchema } from "./target-options";
import { CAPTION_LANGUAGES } from "./ai/adapt-core";

export const platformSchema = z.enum(PLATFORMS);

/** R1438: a destination's platform choices (lib/target-options.ts). Not sent = keep what is stored; null = all defaults. */
export const targetOptionsField = z.record(z.string(), z.unknown()).nullish();

/**
 * R1438: every sent option held to its platform's own rules (one rule set for the app, the public API and MCP).
 * `strict` (public API, MCP): options for a platform that has none are refused instead of dropped.
 */
export function checkTargetOptions(t: { platform: Platform; options?: Record<string, unknown> | null }, ctx: Pick<z.RefinementCtx, "addIssue">, strict = false) {
  if (!t.options) return;
  const s = optionsSchema(t.platform);
  if (!s) {
    if (strict) ctx.addIssue({ code: "custom", path: ["options"], message: `${PLATFORM_META[t.platform].name} takes no options. Only YouTube and Threads do.` });
    return;
  }
  const r = s.safeParse(t.options);
  for (const i of r.success ? [] : r.error.issues) ctx.addIssue({ code: "custom", path: ["options", ...i.path.map(String)], message: i.message });
}

export const signupSchema = z.object({
  name: z.string().trim().min(1, "What should we call you?").max(80),
  email: z.string().trim().toLowerCase().email("That email doesn't look quite right").refine((e) => !isDisposableEmail(e), DISPOSABLE_MESSAGE),
  password: z.string().min(8, "Use at least 8 characters").max(200),
  /** 1058: Outlly is 18+ (Terms; India's DPDP Act treats under-18s as children). Checked here, not just in the form. */
  adult: z.literal(true, { error: "Please confirm you're 18 or older to create an account." }),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("That email doesn't look quite right"),
  password: z.string().min(1, "Password, please").max(200),
  remember: z.boolean().optional(), // "Remember this device" (1053)
});

export const mediaMetaSchema = z.object({
  duration: z.number().nonnegative().max(60 * 60 * 3).optional(),
  width: z.number().int().positive().max(16384).optional(),
  height: z.number().int().positive().max(16384).optional(),
});

/** A text field that also accepts a list of strings (joined with spaces), so a stray array from AI copy never blocks a save. */
const textish = (max: number) =>
  z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" || typeof x === "number").join(" ") : v), z.string().max(max).optional().nullable());

/** R1492: the most accounts one platform of one post can go to. */
export const MAX_ACCOUNTS_PER_PLATFORM = 25;

export const targetDraftSchema = z.object({
  platform: platformSchema,
  title: textish(200),
  caption: textish(5000),
  description: textish(5000),
  hashtags: textish(1000),
  /** Per-platform limits (FIRST_COMMENT_LIMIT) are checked in the editor; this is only the outer bound so autosave never fails mid-typing. */
  firstComment: textish(10000),
  /** R1446: Threads only: the thread's parts after the first reply (each up to 500 as Threads counts, checked in the editor). Ignored while threads are paused. */
  thread: z.array(z.string().max(1000)).max(9).optional().nullable(),
  options: targetOptionsField,
  /** Multi-account plans (1037): send this destination from a specific connected account. */
  accountId: z.string().cuid().optional().nullable(),
  /**
   * R1492: every account this place goes out on, several on one platform allowed (3 Instagram accounts = 3
   * destinations, each its own job and result). The same words go to each. Left out = the one account as before.
   */
  accountIds: z
    .array(z.string().cuid())
    .max(MAX_ACCOUNTS_PER_PLATFORM, `Up to ${MAX_ACCOUNTS_PER_PLATFORM} accounts on one platform.`)
    .refine((xs) => new Set(xs).size === xs.length, "The same account is in there twice.")
    .optional(),
}).superRefine((t, ctx) => checkTargetOptions(t, ctx));

/** Phase 2: the post's updatedAt the device's edit was made on top of (a newer stored edit is a conflict). */
const baseUpdatedAt = z.string().datetime({ offset: true }).optional();
/** Phase 2: the device's id for a draft it created, so a sync that retries never makes a second draft. */
export const clientKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Bad draft id.");

export const savePostSchema = z.object({
  postId: z.string().cuid().optional(),
  clientKey: clientKeySchema.optional(),
  baseUpdatedAt,
  /** R1425: required for every format but "text", which has no file (send format "text" and leave this out). */
  mediaId: z.string().cuid().nullish(),
  title: z.string().max(200).optional().nullable(),
  story: z.string().max(4000).optional().nullable(),
  /** R1209 A1: Your Story's modes and boxes, one JSON string (components/create/story-meta). */
  storyMeta: z.string().max(20_000).optional().nullable(),
  hook: z.string().max(500).optional().nullable(),
  // R1492: one entry per platform, or one per account (each naming its accountId) when their words differ.
  targets: z.array(targetDraftSchema).max(PLATFORMS.length * MAX_ACCOUNTS_PER_PLATFORM),
  /** R1234: the post this new draft was adapted from (Content Memory lineage). Only read when a post is created. */
  adaptedFromPostId: z.string().regex(/^[A-Za-z0-9]{1,40}$/, "Bad post id.").max(40).optional().nullable(),
  /** R1241: the recommendation this new draft was started from (/create?rec=). Only read when a post is created;
   *  a malformed one becomes null, so it can never fail the save. */
  recommendationId: z.string().regex(/^[A-Za-z0-9]{1,40}$/).max(40).nullish().catch(null),
  /** R1323: the Shorts Clipper clip this draft posts (/create?clip=). Only read when a post is created; never fails the save. */
  clipId: z.string().regex(/^[A-Za-z0-9]{1,40}$/).max(40).nullish().catch(null),
  /** 1131: video (the default, one clip) | photo | carousel | story | text (R1425). Not sent = keep what the post is. */
  format: z.enum(POST_FORMATS).optional(),
  /** 1131: the slides in order, for every format but video. The first one is also mediaId. */
  items: z
    .array(z.object({ mediaId: z.string().cuid(), altText: z.string().trim().max(1000).optional().nullable() }))
    .max(MAX_SLIDES, `A carousel takes up to ${MAX_SLIDES} slides.`)
    .refine((xs) => new Set(xs.map((x) => x.mediaId)).size === xs.length, "The same photo is in this post twice.")
    .optional(),
}).superRefine((b, ctx) => {
  if (b.format === "text") return textPostRules(b, ctx);
  // R1425: with no file and no format the post reads as a video. A text post must say format "text" on every save.
  if (!b.mediaId) return void ctx.addIssue({ code: "custom", path: ["mediaId"], message: b.format === "document" ? "Add a PDF first." : b.format ? "Add a photo or video first." : "Send format: text for a text post." });
  if (!b.format || b.format === "video") return;
  // R1445: a LinkedIn document is one PDF, sent as mediaId (items may repeat it, or be left out).
  if (b.format === "document") {
    const n = b.items?.length ?? 0;
    if (n > 1 || (n === 1 && b.items![0].mediaId !== b.mediaId)) ctx.addIssue({ code: "custom", path: ["items"], message: "A document post is one PDF." });
    return;
  }
  const n = b.items?.length ?? 0;
  if (n === 0) return void ctx.addIssue({ code: "custom", path: ["items"], message: "Add a photo or video first." });
  if (b.items![0].mediaId !== b.mediaId) ctx.addIssue({ code: "custom", path: ["items"], message: "The first slide must be the post's media." });
  if ((b.format === "photo" || b.format === "story") && n !== 1) ctx.addIssue({ code: "custom", path: ["items"], message: b.format === "story" ? "A Story is one photo or one video." : "A photo post is one image." });
  if (b.format === "carousel" && n < 2) ctx.addIssue({ code: "custom", path: ["items"], message: "A carousel needs at least 2 slides." });
});

/** R1425: a text post is its words: no file, no slides, and something written for every place it goes. */
function textPostRules(b: { mediaId?: string | null; items?: unknown[]; targets: { caption?: string | null }[] }, ctx: z.RefinementCtx) {
  if (b.mediaId || b.items?.length) ctx.addIssue({ code: "custom", path: ["mediaId"], message: "A text post has no files. Make it a photo or video post to add one." });
  if (!b.targets.length) ctx.addIssue({ code: "custom", path: ["targets"], message: "Pick at least one place for this text post." });
  else if (b.targets.some((t) => !(t.caption ?? "").trim())) ctx.addIssue({ code: "custom", path: ["targets"], message: "Write something for the post." });
}

export const launchSchema = z.object({
  mode: z.enum(["now", "schedule"]),
  scheduledAt: z.string().datetime().optional(),
  confirmed: z.literal(true, { error: "Please review the content before sending." }),
  /** R1431: the time came from the queue. The server books it, or the next open slot if it was taken meanwhile. */
  queue: z.boolean().optional(),
  /** R1571: the post's updatedAt the readiness check ran on. Named, the launch re-runs the check and refuses a changed post. */
  revision: z.string().datetime().optional(),
  /** R1571: run the full readiness check in this request too (the app sends it when its own check could not be reached). */
  check: z.boolean().optional(),
  /** R1589: the creator confirmed booking a day that is already at their posting limit. */
  allowConflicts: z.boolean().optional(),
});

export const updatePostSchema = z.object({
  scheduledAt: z.string().datetime().optional(),
  targets: z.array(targetDraftSchema).optional(),
  title: z.string().max(200).optional(),
  story: z.string().max(4000).optional().nullable(),
  storyMeta: z.string().max(20_000).optional().nullable(),
  hook: z.string().max(500).optional().nullable(),
  requireApproval: z.boolean().optional(),
  baseUpdatedAt,
  /** R1589: the creator confirmed moving it onto a day that is already at their posting limit. */
  allowConflicts: z.boolean().optional(),
});

/* R1589: the shared calendar service (lib/schedule/calendar-core.ts). */
const civilDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31.");
const timeOfDay = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, "Use a time like 18:30.");
const holdIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/);
/** A posting rhythm: one or more a day, one every few days, or so many a week; optionally weekdays or weekends only. */
export const frequencySchema = z.object({
  perDay: z.number().int().min(1).max(10).nullable().optional(),
  everyDays: z.number().int().min(2).max(14).nullable().optional(),
  perWeek: z.number().int().min(1).max(21).nullable().optional(),
  days: z.enum(["weekdays", "weekends"]).nullable().optional(),
});
/** R1601: "times" = keep the dates, pick free times on them (lib/schedule/calendar-core suggestTimes). */
export const schedulePolicySchema = z.enum(["times", "find", "keep", "custom"]);
export const limitScopeSchema = z.enum(["workspace", "account"]);
/** How a batch was placed on the calendar, so the server checks it the same way again right before it books. */
export const batchPlacementSchema = z.object({
  policy: schedulePolicySchema,
  /** The batch's rhythm. Null = one a day. */
  frequency: frequencySchema.nullable().optional(),
  /** "Keep selected dates": the conflict days the creator confirmed (YYYY-MM-DD in their time zone). */
  confirmedDays: z.array(civilDay).max(400).optional(),
  /** The preview's reservation: booked or let go with this request. */
  holdId: holdIdSchema.nullable().optional(),
  scope: limitScopeSchema.optional(),
  /** R1601: "separate" = each place of an item has its own time (items[].times), "same" (default) = one time for all. */
  timing: z.enum(["same", "separate"]).optional(),
});
/** R1601: the rules "keep dates, adjust times" works by (Settings > Scheduling and the conflict dialog). */
const timeRangeSchema = z.object({ from: timeOfDay, to: timeOfDay }).refine((r) => {
  const m = (t: string) => Number(t.split(":")[0]) * 60 + Number(t.split(":")[1]);
  return m(r.to) - m(r.from) >= 30;
}, "Leave at least 30 minutes between the start and the end.");
const platformTimesSchema = z.record(z.string().regex(/^[a-z]{1,20}$/), z.array(timeOfDay).max(6, "Six times per place, please."));
/** POST /api/schedule/preview: where new items would go, and what is already on those days. */
export const schedulePreviewSchema = z.object({
  platforms: z.array(platformSchema).max(PLATFORMS.length).optional(),
  accountIds: z.array(z.string().cuid()).max(10).optional(),
  items: z
    .array(
      z.object({
        id: z.string().regex(/^[A-Za-z0-9:_-]{1,64}$/),
        title: z.string().max(200).nullable().optional(),
        at: z.string().datetime().nullable().optional(),
        /** R1601: this item goes only to these places (a "separate times" part); not sent = every place of the batch. */
        platforms: z.array(platformSchema).max(PLATFORMS.length).optional(),
      }),
    )
    .min(1, "Add at least one post.")
    .max(120, "120 posts at a time, please."),
  policy: schedulePolicySchema,
  frequency: frequencySchema.nullable().optional(),
  time: timeOfDay.nullable().optional(),
  start: civilDay.nullable().optional(),
  scope: limitScopeSchema.optional(),
  /** Reserve the proposed times for 30 minutes (other flows count them as taken). */
  hold: z.boolean().optional(),
  holdId: holdIdSchema.nullable().optional(),
  gridDays: z.number().int().min(7).max(120).optional(),
  /** R1601: rules tried in the dialog before they are saved; not sent = the saved ones. */
  intervalMin: z.number().int().min(15).max(720).nullable().optional(),
  range: timeRangeSchema.nullable().optional(),
  maxPerDay: z.number().int().min(1).max(10).nullable().optional(),
});
/** PATCH /api/schedule/prefs. A field not sent keeps its value; limit null = no limit. */
export const schedulePrefsSchema = z.object({
  limit: frequencySchema.nullable().optional(),
  scope: limitScopeSchema.optional(),
  time: timeOfDay.nullable().optional(),
  /** R1601: minimum gap between posts on one account, minutes. Null = the default when suggesting times. */
  intervalMin: z.number().int().min(15, "At least 15 minutes between posts.").max(720, "Up to 12 hours between posts.").nullable().optional(),
  range: timeRangeSchema.nullable().optional(),
  platformTimes: platformTimesSchema.optional(),
});
/** POST /api/schedule/move: booked posts moved to new times together (Calendar drag and drop, a batch's board). */
export const rescheduleSchema = z.object({
  moves: z
    .array(z.object({ postId: z.string().cuid(), scheduledAt: z.string().datetime(), expectedUpdatedAt: z.string().datetime().optional() }))
    .min(1, "Pick a post to move.")
    .max(60, "Sixty posts at a time, please."),
  /** Days over the posting limit or gap the person saw and said yes to (YYYY-MM-DD in their time zone). */
  confirmedDays: z.array(civilDay).max(120).optional(),
  /** R1603: check everything, write nothing (the Calendar shows the proposed times and any conflict first). */
  dryRun: z.boolean().optional(),
});
export const undoMoveSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/) });

/** Bulk scheduling: up to 10 posts of one kind, the same destinations, each with its own time. */
export const BULK_FORMATS = ["video", "photo", "text"] as const;
export type BulkFormat = (typeof BULK_FORMATS)[number];
const BULK_NOUN: Record<BulkFormat, string> = { video: "video", photo: "photo", text: "post" };

export const bulkScheduleSchema = z
  .object({
    platforms: z.array(platformSchema).min(1, "Pick at least one place to send them.").max(PLATFORMS.length),
    // 1037: specific accounts (several per platform for a manager). When set, these decide where it goes.
    accountIds: z.array(z.string().cuid()).max(10, "Ten accounts at a time, please.").optional(),
    /** Not sent = video, so older clients keep working. A photo batch is one image per post; a text batch has no files. */
    format: z.enum(BULK_FORMATS).optional(),
    items: z
      .array(
        z.object({
          mediaId: z.string().cuid().optional().nullable(),
          title: z.string().trim().max(200).optional().nullable(),
          caption: z.string().max(5000).optional().nullable(),
          hashtags: z.string().max(1000).optional().nullable(),
          scheduledAt: z.string().datetime(),
          /** R1601: with schedule.timing "separate", each place's own time (a place not listed uses scheduledAt). */
          times: z
            .array(z.object({ platform: platformSchema, scheduledAt: z.string().datetime() }))
            .max(PLATFORMS.length)
            .optional()
            .nullable(),
          /** R1557: words written for each place (the batch's AI captions, as reviewed). A place listed here uses these instead of the shared caption. */
          copy: z
            .array(
              z.object({
                platform: platformSchema,
                title: z.string().trim().max(200).optional().nullable(),
                caption: z.string().max(5000).optional().nullable(),
                hashtags: z.string().max(1000).optional().nullable(),
              }),
            )
            .max(PLATFORMS.length)
            .optional()
            .nullable(),
          /** R1557: what the assistant understood the video to be about, kept on the post as its story. */
          story: z.string().max(4000).optional().nullable(),
          /** R1602: the caption's languages as Create keeps them (components/create/story-meta "ml"); unreadable = dropped. */
          storyMeta: z.string().max(20_000).optional().nullable(),
        }),
      )
      .min(1, "Add at least one post.")
      .max(30, "Thirty videos at a time, please."),
    /** R1558: the batch these posts belong to: one id for every booking the planner makes for it, and its name. */
    batch: z
      .object({ id: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/), name: z.string().trim().min(1).max(80) })
      .optional()
      .nullable(),
    /** R1589: how the times were placed (preview + conflict choice). Not sent (older apps) = the creator's own limit only. */
    schedule: batchPlacementSchema.optional().nullable(),
  })
  .superRefine((b, ctx) => {
    const format = b.format ?? "video";
    // R1558: videos go 30 at a time; photos and text posts, written row by row, stay at ten.
    if (format !== "video" && b.items.length > 10) ctx.addIssue({ code: "custom", path: ["items"], message: "Ten posts at a time, please." });
    const noun = BULK_NOUN[format];
    const label = noun[0].toUpperCase() + noun.slice(1);
    b.items.forEach((it, i) => {
      if (format === "text") {
        if (it.mediaId) ctx.addIssue({ code: "custom", path: ["items", i, "mediaId"], message: `${label} ${i + 1}: a text post has no files.` });
        if (!(it.caption ?? "").trim()) ctx.addIssue({ code: "custom", path: ["items", i, "caption"], message: `${label} ${i + 1}: write something for it.` });
      } else if (!it.mediaId) ctx.addIssue({ code: "custom", path: ["items", i, "mediaId"], message: `${label} ${i + 1}: add the ${noun} first.` });
      const places = (it.copy ?? []).map((c) => c.platform);
      if (new Set(places).size !== places.length) ctx.addIssue({ code: "custom", path: ["items", i, "copy"], message: `${label} ${i + 1}: one set of words per place, please.` });
    });
    const files = b.items.map((x) => x.mediaId).filter(Boolean);
    if (new Set(files).size !== files.length) ctx.addIssue({ code: "custom", path: ["items"], message: `The same ${noun} is in the batch twice.` });
    // Two posts with the same words go out as duplicates, which X and Threads turn down.
    const words = format === "text" ? b.items.map((x) => (x.caption ?? "").trim()).filter(Boolean) : [];
    if (new Set(words).size !== words.length) ctx.addIssue({ code: "custom", path: ["items"], message: "Two posts in the batch have the same words." });
  });

export const reviewDecisionSchema = z
  .object({
    reviewerName: z.string().trim().min(1, "Please add your name so they know who looked.").max(80),
    decision: z.enum(["approved", "changes_requested"]),
    note: z.string().trim().max(2000).optional(),
  })
  .refine((v) => v.decision !== "changes_requested" || !!v.note, { message: "Tell them what to change.", path: ["note"] });

export const inboxReplySchema = z.object({
  // A published Outlly target (cuid) or a post on the creator's own account (a:<accountId>:<mediaId>).
  targetId: z.string().refine((v) => /^c[a-z0-9]{20,}$/.test(v) || /^a:c[a-z0-9]{20,}:[\w.-]{1,120}$/.test(v), "Unknown post"),
  commentId: z.string().min(1).max(200),
  /** R1483: the top-level comment, when commentId is a reply under it (Threads). */
  rootId: z.string().min(1).max(200).optional(),
  // R1505: each platform's own limit is checked where the platform is known (replyToComment); this is the longest (YouTube).
  text: z.string().trim().min(1, "Write something first.").max(10000, "That reply is too long for any platform."),
});

/** A direct message reply (1031). Instagram caps a message at 1000 characters. */
export const dmReplySchema = z.object({
  text: z.string().trim().min(1, "Write something first.").max(1000, "Keep it under 1000 characters."),
  /** 1090: the browser's id for this send, so a double click or retry never messages the person twice. */
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Bad message id.").optional(),
});

export const hookRequestSchema = z.object({
  story: z.string().trim().min(3, "Tell me a little more about it").max(4000),
  tone: z.enum(["default", "punchier", "professional", "genz"]).default("default"),
  exclude: z.array(z.string().max(500)).max(30).default([]),
});

export const platformCopyRequestSchema = z.object({
  story: z.string().trim().min(3).max(4000),
  hook: z.string().trim().min(3).max(500),
  platforms: z.array(platformSchema).min(1),
  // Phase 3: "Rewrite this one" on copy the creator already has is metered as caption rewriting.
  intent: z.enum(["write", "rewrite"]).default("write"),
  // R1198: one of Pip's one-tap asks for ONE place, with the words that place has now. The answer is a suggestion.
  ask: z.enum(PIP_ASKS).optional(),
  current: z
    .object({ title: z.string().max(400).default(""), caption: z.string().max(6000).default(""), description: z.string().max(6000).default(""), hashtags: z.string().max(1200).default("") })
    .optional(),
});

/** R1206: one of Pip's asks on the creator's own caption, on Your Story. The answer is a suggestion for the one editor. */
export const captionAskRequestSchema = z.object({
  text: z.string().trim().min(3).max(4000),
  ask: z.enum(CAPTION_ASKS),
  /** R1209 A1: what Outlly saw in the video, read once already, so a refinement stays true to it. */
  seen: z.string().max(1500).optional(),
});

/** 1190 "Write once": one message in, every place's caption out. The same words asked again within 30 minutes cost nothing. */
export const adaptRequestSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  platforms: z.array(platformSchema).min(1),
  longForm: z.boolean().optional(),
  duration: z.number().nonnegative().max(86_400).nullable().optional(),
  seen: z.string().max(1500).optional(),
  transcript: z.string().max(6000).optional(),
  tone: z.enum(["default", "takeaway", "hook", "professional", "conversational", "shorter"]).optional(),
  /** Regenerate: skip the 30-minute memory and really write again. */
  fresh: z.boolean().optional(),
  /** The creator chose to go ahead with a short message after Pip asked for more. */
  noClarify: z.boolean().optional(),
  /** R1600: the language these places are written in (a place set to publish the English version: "en"). */
  language: z.enum(CAPTION_LANGUAGES).optional(),
});

export const replySuggestRequestSchema = z.object({
  comment: z.string().trim().min(1).max(2000),
  author: z.string().trim().max(120).default(""),
  platform: platformSchema,
  postTitle: z.string().max(300).nullish(),
  /** R1505: the voice the creator picked in the composer. */
  tone: z.enum(["friendly", "professional", "funny", "short", "helpful"]).optional(),
  /** R1505: the post's caption, so an answer can lean on what the post said. */
  caption: z.string().max(1200).nullish(),
});
