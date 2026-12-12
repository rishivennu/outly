import { z } from "zod";
import { POST_STATUSES } from "./api-v1-core";
import { checkTargetOptions, platformSchema, targetOptionsField } from "./validation";
import { PLATFORMS } from "./domain";
import { MAX_SLIDES, POST_FORMATS } from "./formats";
import { directCompleteBody, directPartsBody, directStartBody } from "./media/upload-server";

/*
 * R1433: every query and body the /api/v1 routes parse, in one place. The routes parse with these and
 * lib/openapi.ts describes them with z.toJSONSchema, so the OpenAPI file can't miss a field a route takes
 * (tests/round-1433-openapi.test.ts also checks that no v1 route defines a schema of its own).
 */

/**
 * R1433: the most POST /api/v1/media takes in one request. On api.outlly.com Next runs the middleware on every path
 * (lib/hosts.ts), and a body it hands to middleware is cut off after 10 MB (Next's middlewareClientMaxBodySize
 * default); the R2/S3 drivers also hold a one-call upload in memory (Render runs with a 320 MB heap). 8 MB stays
 * clear of both. Anything bigger goes straight to the bucket through POST /api/v1/media/uploads.
 */
export const SMALL_UPLOAD_BYTES = 8 * 1024 * 1024;
/** Room for the multipart/form-data boundary and part headers around the file. */
export const FORM_SLACK_BYTES = 64 * 1024;

const cuid = z.string().regex(/^[A-Za-z0-9]{1,40}$/, "Bad id.");
const when = z.string().datetime({ offset: true });
const text = (max: number) => z.string().max(max).optional().nullable();
/** R1438: what a target's `options` takes (lib/target-options.ts holds the rules). */
export const OPTIONS_HELP = "YouTube: visibility (public, unlisted, private), madeForKids, notifySubscribers. Threads: topicTag (1 to 50 characters, no period or &), linkAttachment (an https link, text posts only). Left out: the stored choices stay. null: back to the defaults. Other platforms take none.";

export const postListQuery = z.object({
  status: z.enum(POST_STATUSES as [string, ...string[]]).optional(),
  from: when.optional(),
  to: when.optional(),
  cursor: cuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// R1425: mediaId is left out for a text post; savePostSchema (lib/validation.ts) holds every format to its own rules.
export const postCreateBody = z
  .object({
    mediaId: cuid.optional(),
    title: text(200),
    format: z.enum(POST_FORMATS).optional(),
    items: z.array(z.object({ mediaId: cuid, altText: text(1000) }).strict()).max(MAX_SLIDES).optional(),
    targets: z
      .array(
        z
          .object({
            platform: platformSchema,
            accountId: cuid.optional(),
            title: text(200),
            caption: text(5000),
            description: text(5000),
            hashtags: text(1000),
            firstComment: text(10000),
            thread: z.array(z.string().max(1000)).max(9).optional().describe("Threads only: the replies after the first reply, in order, each sent as a reply to the one before it once the post is live (up to 10 parts with the post and the first reply, 500 characters each). Ignored while thread posting is paused."),
            options: targetOptionsField.describe(OPTIONS_HELP),
          })
          .strict()
          .superRefine((t, ctx) => checkTargetOptions(t, ctx, true)),
      )
      .min(1, "Add at least one target.")
      .refine((ts) => new Set(ts.map((t) => t.platform)).size === ts.length, "One target per platform."),
    scheduledAt: when.optional(),
    schedule: z.literal("queue", { error: 'schedule can only be "queue".' }).optional(),
  })
  .strict()
  .refine((b) => !(b.scheduledAt && b.schedule), { path: ["schedule"], message: 'Send scheduledAt or "schedule": "queue", not both.' });

/**
 * R1431: PATCH /api/v1/posts/{id} books a draft, or moves a booked post, to a time or into the queue.
 * R1438: and/or changes a destination's options, merged key by key onto the stored ones (null resets them).
 */
export const postPatchBody = z
  .object({
    scheduledAt: when.optional(),
    schedule: z.literal("queue", { error: 'schedule can only be "queue".' }).optional(),
    targets: z
      .array(z.object({ platform: platformSchema, options: targetOptionsField.describe(OPTIONS_HELP) }).strict().superRefine((t, ctx) => checkTargetOptions(t, ctx, true)))
      .min(1)
      .max(PLATFORMS.length)
      .refine((ts) => new Set(ts.map((t) => t.platform)).size === ts.length, "One target per platform.")
      .optional(),
  })
  .strict()
  .refine((b) => !(b.scheduledAt && b.schedule), { path: ["schedule"], message: 'Send scheduledAt or "schedule": "queue", not both.' })
  .refine((b) => b.scheduledAt || b.schedule || b.targets, { path: ["scheduledAt"], message: 'Send scheduledAt, or "schedule": "queue" for the next open queue slot, or targets with options.' });

export const mediaListQuery = z.object({
  kind: z.enum(["image", "video", "document"]).optional(),
  q: z.string().max(200).optional(),
  cursor: z.string().regex(/^[A-Za-z0-9]{1,40}$/, "Bad cursor.").optional(),
});

export const mediaUploadQuery = z.object({ name: z.string().min(1).max(200).optional() });

export const queueNextQuery = z.object({ exclude: z.string().optional() });
/** exclude is optional and forgiving: anything that isn't a post id is ignored, as before. */
export const queueExcludeId = z.string().cuid();

/** The studio's direct-upload bodies, with the media id taken from the path. */
export const uploadCreateBody = directStartBody.strict();
export const uploadPartsBody = directPartsBody.omit({ mediaId: true }).strict();
export const uploadCompleteBody = directCompleteBody.omit({ mediaId: true }).strict();
