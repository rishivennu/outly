import "server-only";
import { z, ZodError } from "zod";
import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { apiJson } from "../api-v1";
import { apiMedia, apiPost, apiQueue, errorCode, POST_STATUSES, type QueueAnswer } from "../api-v1-core";
import { apiUpload, assertApiDirect } from "../api-v1-uploads";
import { storage } from "../storage";
import { assertMediaReady, completeDirectUpload, startDirectUpload } from "../media/upload-server";
import { db } from "../db";
import { HttpError } from "../http";
import { sha256 } from "../crypto";
import { realUserId, type SessionUser } from "../auth";
import { idempotent, REPLAYED_HEADER } from "../idempotency";
import { composerChoices, postFilter } from "../profiles";
import { accountView, ownedMedia, ownedPost } from "../services";
import { mediaLibrary } from "../media/library";
import { savePost, schedulePost, unschedulePost } from "../posts/compose";
import { nextSlotWithReason } from "../slots-server";
import { limitShared } from "../rate-limit";
import { memberBlock } from "../team/roles";
import { checkTargetOptions, platformSchema, targetOptionsField } from "../validation";
import { OPTIONS_HELP } from "../api-v1-schemas";
import { MAX_SLIDES, POST_FORMATS } from "../formats";
import { withoutPlatforms } from "../domain";

/*
 * R1428: the tools the MCP endpoint offers. Each one runs the same code as its /api/v1 twin (and so as the studio):
 * composerChoices, mediaLibrary, ownedPost, savePost, schedulePost, unschedulePost and nextSlotFor, as the key's
 * person, with the same team role rules. A refusal (plan, role, platform rule, rate limit) comes back as a tool
 * result with isError, so the model reads the reason and can put it right.
 */

const cuid = z.string().regex(/^[A-Za-z0-9]{1,40}$/, "Bad id.");
const when = z.string().datetime({ offset: true });
const text = (max: number) => z.string().max(max).optional().nullable();

const schemas = {
  list_accounts: z.object({}).strict(),
  list_media: z
    .object({
      kind: z.enum(["image", "video", "document"]).optional().describe("Only images, only videos or only PDF documents."),
      query: z.string().max(200).optional().describe("Words to look for in the file name."),
      cursor: cuid.optional().describe("nextCursor from the page before."),
    })
    .strict(),
  list_posts: z
    .object({
      status: z.enum(POST_STATUSES as [string, ...string[]]).optional(),
      from: when.optional().describe("ISO 8601 time. Posts booked for, sent or made at or after this."),
      to: when.optional().describe("ISO 8601 time. Posts booked for, sent or made at or before this."),
      cursor: cuid.optional().describe("nextCursor from the page before."),
      limit: z.number().int().min(1).max(100).default(25),
    })
    .strict(),
  get_post: z.object({ postId: cuid }).strict(),
  create_post: z
    .object({
      mediaId: cuid.optional().describe("A file from list_media. For a carousel, the first slide. Leave it out for a text post."),
      title: text(200),
      // R1425: the same formats as POST /api/v1/posts. savePost (lib/validation.ts savePostSchema) holds each to its rules.
      format: z.enum(POST_FORMATS).optional().describe('video (the default), photo, carousel, story, text or document. A text post is words only: no mediaId, no items, a caption on every target. A document is one PDF from list_media, for LinkedIn only, while document posts are open.'),
      items: z
        .array(z.object({ mediaId: cuid, altText: text(1000) }).strict())
        .max(MAX_SLIDES)
        .optional()
        .describe("Carousel slides in order. The first one must be mediaId."),
      targets: z
        .array(
          z
            .object({
              platform: platformSchema,
              accountId: cuid.optional().describe("An id from list_accounts. Leave out to use the platform's only account."),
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
      send: z
        .enum(["draft", "schedule", "queue"])
        .default("draft")
        .describe('"draft" saves it. "schedule" books it for scheduledAt. "queue" books it into the next open queue slot, picked by Outlly. Both need idempotencyKey too.'),
      scheduledAt: when.optional().describe('ISO 8601 time with an offset. Required when send is "schedule", and only then.'),
      idempotencyKey: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,64}$/, "Use up to 64 letters, digits, - or _.")
        .optional()
        .describe('Any unique string, new for each new post. Required when send is "schedule" or "queue". Retrying with the same key never makes a second post or books a second slot.'),
    })
    .strict()
    .superRefine((b, ctx) => {
      if (b.send === "schedule" && !b.scheduledAt) ctx.addIssue({ code: "custom", path: ["scheduledAt"], message: "Give scheduledAt when send is schedule." });
      if (b.send !== "schedule" && b.scheduledAt) ctx.addIssue({ code: "custom", path: ["scheduledAt"], message: 'scheduledAt only goes with send "schedule".' });
      if (b.send !== "draft" && !b.idempotencyKey)
        ctx.addIssue({ code: "custom", path: ["idempotencyKey"], message: `Add an idempotencyKey (any new string of up to 64 letters, digits, - or _) when send is "${b.send}", so a retry never books the post twice.` });
    }),
  cancel_post: z.object({ postId: cuid }).strict(),
  start_upload: z
    .object({
      name: z.string().min(1).max(200).describe("The file name, ending in .mp4 or .mov."),
      type: z.enum(["video/mp4", "video/quicktime"]).optional().describe("Leave out to go by the name."),
      size: z.number().int().positive().describe("The exact size of the file in bytes."),
      idempotencyKey: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,64}$/, "Use up to 64 letters, digits, - or _.")
        .optional()
        .describe("Any unique string. Retrying with the same key gives back the same upload and holds no more space."),
    })
    .strict(),
  finish_upload: z.object({ mediaId: cuid.describe("data.mediaId from start_upload.") }).strict(),
  next_queue_slot: z
    .object({
      excludePostId: z
        .string()
        .cuid("excludePostId has to be a post id from list_posts or get_post. Leave it out if you are not moving a post.")
        .optional()
        .describe("The id of a post being moved, left out of the taken times."),
    })
    .strict(),
};

export type ToolName = keyof typeof schemas;
type Args<N extends ToolName> = z.infer<(typeof schemas)[N]>;
type Annotations = { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint: boolean; openWorldHint: boolean };
type Ctx = { user: SessionUser; keyId: string; req: NextRequest };

type Tool<N extends ToolName> = {
  title: string;
  description: string;
  annotations: Annotations;
  /** The studio route it does the same work as, so a team member's role is checked by the same rules. */
  as: (a: Args<N>) => { method: string; path: string } | null;
  /** Shares the bucket of its /api/v1 twin, so a key can't double its allowance by switching between the two. */
  limit?: { name: string; per: [number, number] };
  run: (a: Args<N>, ctx: Ctx) => Promise<Record<string, unknown>>;
};

const READ: Annotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const load = (id: string) => db.post.findUniqueOrThrow({ where: { id }, include: { targets: true, items: true } });

function timeRange(from?: Date, to?: Date): Prisma.PostWhereInput {
  if (!from && !to) return {};
  const r = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
  return { OR: [{ scheduledAt: r }, { scheduledAt: null, publishedAt: r }, { scheduledAt: null, publishedAt: null, createdAt: r }] };
}

const TOOLS: { [N in ToolName]: Tool<N> } = {
  list_accounts: {
    title: "List accounts",
    description: "Lists the social accounts connected to Outlly that this key can post to. Use an account id as accountId in create_post.",
    annotations: READ,
    as: () => null,
    run: async (_a, { user }) => {
      const rows = (await composerChoices(user)).filter((a) => a.status !== "disconnected");
      return {
        data: rows.map((a) => {
          const v = accountView(a);
          return { id: v.id, platform: v.platform, username: v.username, displayName: v.displayName, avatar: v.avatar, status: v.status, practice: v.mock, connectedAt: v.connectedAt };
        }),
      };
    },
  },
  list_media: {
    title: "List media",
    description: "Lists videos and images in the Outlly media library, newest first. Use a file id as mediaId in create_post.",
    annotations: READ,
    as: () => ({ method: "GET", path: "/api/library" }),
    run: async (a, { user }) => {
      const lib = await mediaLibrary(user, { kind: a.kind, q: a.query, cursor: a.cursor });
      return {
        data: lib.files.map((f) => ({ id: f.id, name: f.name, kind: f.kind, bytes: f.bytes, duration: f.duration, width: f.width, height: f.height, pages: f.pages, createdAt: f.createdAt, thumbnailUrl: f.thumbnailUrl, uses: f.uses })),
        nextCursor: lib.nextCursor,
      };
    },
  },
  list_posts: {
    title: "List posts",
    description: "Lists posts, newest first, with their status, time and per platform captions. Filter by status or by a time range.",
    annotations: READ,
    as: () => ({ method: "GET", path: "/api/posts" }),
    run: async (a, { user }) => {
      const base: Prisma.PostWhereInput = { userId: user.id, archivedAt: null, ...(await postFilter(user)).where };
      const and: Prisma.PostWhereInput[] = [timeRange(a.from ? new Date(a.from) : undefined, a.to ? new Date(a.to) : undefined)];
      if (a.status) and.push({ status: a.status });
      if (a.cursor) {
        const c = await db.post.findFirst({ where: { ...base, id: a.cursor }, select: { id: true, createdAt: true } });
        if (!c) throw new HttpError(400, "That cursor isn't valid. Start again without it.", "BAD_CURSOR");
        and.push({ OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, id: { lt: c.id } }] });
      }
      const rows = await db.post.findMany({ where: { ...base, AND: and }, include: { targets: true, items: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: a.limit + 1 });
      const page = rows.slice(0, a.limit);
      return { data: page.map(apiPost), nextCursor: rows.length > a.limit ? page[page.length - 1]!.id : null };
    },
  },
  get_post: {
    title: "Get post",
    description: "Gets one post by id: its status, time, media and each platform's caption, link and any error.",
    annotations: READ,
    as: (a) => ({ method: "GET", path: `/api/posts/${a.postId}` }),
    run: async (a, { user }) => ({ data: apiPost(await load((await ownedPost(user.id, a.postId)).id)) }),
  },
  create_post: {
    title: "Create post",
    description:
      'Makes a post from a library file, or a text post (format "text", words only, for X, Threads, Facebook and LinkedIn), with a caption per platform. send "draft" (the default) saves a draft. send "schedule" books it to go out at scheduledAt, and then scheduledAt and idempotencyKey are both required. ' +
      'send "queue" books it into the next open queue slot and needs idempotencyKey; Outlly picks the slot and holds it, so two posts never share one, and data.scheduledAt says when it goes out. ' +
      "Before scheduling, confirm the account, the time and the caption with the person: a scheduled post goes public at that time. Plan limits and platform rules apply as in the app.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    as: () => ({ method: "POST", path: "/api/posts" }),
    limit: { name: "posts.create", per: [30, 60_000] },
    run: async (a, { user, req }) => {
      const { send, scheduledAt, idempotencyKey, ...draft } = a;
      if (send !== "draft") {
        const blocked = memberBlock(user.role, "POST", "/api/posts/new/launch");
        if (blocked) throw new HttpError(403, blocked, "ROLE");
      }
      // The same Idempotency-Key store as the REST API, in its own scope: a retry gets the first answer back.
      const keyed = new NextRequest(req.url, { headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {} });
      const res = await idempotent(
        keyed,
        realUserId(user),
        "mcp:posts",
        async () => {
          const clientKey = idempotencyKey ? `mcp-${sha256(`${user.id}:${idempotencyKey}`).slice(0, 40)}` : undefined;
          await assertMediaReady(user, [draft.mediaId, ...(draft.items ?? []).map((i) => i.mediaId)]);
          const saved = await savePost(user, { ...draft, clientKey });
          const id = saved.post.id;
          let queue: QueueAnswer | undefined;
          if (send !== "draft") {
            try {
              const r = await schedulePost(user, id, send === "queue" ? { mode: "schedule", queue: true, confirmed: true } : { mode: "schedule", scheduledAt: new Date(scheduledAt!).toISOString(), confirmed: true }, "realistic");
              queue = r.queue;
            } catch (e) {
              if (e instanceof HttpError) throw new HttpError(e.status, e.message, e.code, { ...e.extra, draftId: id });
              throw e;
            }
          }
          return apiJson({ data: apiPost(await load(id)), ...(queue ? { queue: apiQueue(queue) } : {}) }, 201);
        },
        { fingerprint: sha256(JSON.stringify(a)) },
      );
      const body = (await res.json()) as { data: unknown; queue?: QueueAnswer };
      return { data: body.data, ...(body.queue ? { queue: body.queue } : {}), replayed: res.headers.get(REPLAYED_HEADER) === "true" };
    },
  },
  cancel_post: {
    title: "Cancel post",
    description: "Takes a scheduled post off the schedule (it goes back to a draft), or stops a post that is being sent on every platform it hasn't reached yet.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    as: (a) => ({ method: "POST", path: `/api/posts/${a.postId}/cancel` }),
    limit: { name: "posts.cancel", per: [20, 60_000] },
    run: async (a, { user }) => {
      const r = await unschedulePost(user, a.postId);
      return { data: apiPost(await load(r.post.id)), stopped: r.stopped, unscheduled: !!r.unscheduled };
    },
  },
  start_upload: {
    title: "Start upload",
    description:
      "Starts a video upload to the media library and gives a short lived address: PUT the file's bytes to data.url with the headers in data.headers, using your own HTTP client, then call finish_upload. " +
      "Only for a client that can send a file over HTTP; the bytes never go through this tool. One PUT takes the whole file, so very big files go through the HTTP API (POST /api/v1/media/uploads) instead. " +
      "data.url lasts about 15 minutes (data.urlExpiresAt) and can't be renewed: if it runs out, cancel the upload (DELETE /api/v1/media/uploads/{id}) and call start_upload again with a new idempotencyKey.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    as: () => ({ method: "POST", path: "/api/media/direct" }),
    limit: { name: "media.uploads", per: [20, 60_000] },
    run: async (a, { user, req }) => {
      assertApiDirect();
      const one = storage.multipart!.partSizeFor(a.size);
      if (a.size > one)
        throw new HttpError(413, `start_upload takes a file of up to ${Math.floor(one / (1024 * 1024))} MB in one PUT. Send a bigger one with POST /api/v1/media/uploads, which uses parts.`, "TOO_BIG_FOR_ONE_PUT");
      const keyed = new NextRequest(req.url, { headers: a.idempotencyKey ? { "idempotency-key": a.idempotencyKey } : {} });
      const res = await idempotent(
        keyed,
        realUserId(user),
        "mcp:uploads",
        async () => apiJson({ data: apiUpload(await startDirectUpload(user, { name: a.name, type: a.type ?? "", size: a.size }), a.size) }, 201),
        { fingerprint: sha256(JSON.stringify(a)) },
      );
      const body = (await res.json()) as { data: unknown };
      return { data: body.data, replayed: res.headers.get(REPLAYED_HEADER) === "true" };
    },
  },
  finish_upload: {
    title: "Finish upload",
    description:
      "After the PUT, checks that the whole file arrived and is a real MP4 or MOV, then starts processing. Call it again to see the status: when data.status is ready, use data.id as mediaId in create_post.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    as: () => ({ method: "POST", path: "/api/media/direct/complete" }),
    limit: { name: "media.uploads.complete", per: [60, 60_000] },
    run: async (a, { user }) => {
      const m = await ownedMedia(user.id, a.mediaId);
      if (m.status === "uploading") await completeDirectUpload(user, { mediaId: m.id, done: [] });
      return { data: apiMedia(await db.media.findUniqueOrThrow({ where: { id: m.id } })) };
    },
  },
  next_queue_slot: {
    title: "Next queue slot",
    description:
      "Finds the earliest open time in the posting queue set in Outlly, as an ISO 8601 time in data.at, without holding it. To book a post into the queue, use create_post with send \"queue\" instead. When data.at is null, data.reason says why: no queue times are set, or every one in the next weeks is taken.",
    annotations: READ,
    as: () => ({ method: "GET", path: "/api/queue/next" }),
    limit: { name: "queue.next", per: [60, 60_000] },
    run: async (a, { user }) => ({ data: await nextSlotWithReason(user, new Date(), a.excludePostId ?? null) }),
  },
};

export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
export const isToolName = (n: string): n is ToolName => Object.prototype.hasOwnProperty.call(TOOLS, n);

function inputSchema(schema: z.ZodType) {
  // MCP wants an object schema; the $schema dialect (2020-12) is also the one MCP assumes when it is left out.
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { unrepresentable: "any", io: "input" }) as Record<string, unknown>;
  void _drop;
  return { type: "object", ...rest };
}

export const toolList = (off: readonly string[] = []) =>
  TOOL_NAMES.map((name) => {
    const t = TOOLS[name];
    const schema = inputSchema(schemas[name]);
    return { name, title: t.title, description: t.description, inputSchema: off.length ? (withoutPlatforms(schema, off) as typeof schema) : schema, annotations: { title: t.title, ...t.annotations } };
  });

const ok = (data: Record<string, unknown>) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false });
const refused = (code: string, message: string, extra: Record<string, unknown> = {}) => {
  const error = { code, message, ...extra };
  return { content: [{ type: "text", text: message }], structuredContent: { error }, isError: true };
};
const zodMessage = (e: ZodError) => {
  const i = e.issues[0];
  return i ? `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}` : "The arguments didn't pass validation.";
};

export async function callTool(name: ToolName, rawArgs: unknown, ctx: Ctx) {
  const tool = TOOLS[name] as unknown as Tool<ToolName>;
  const parsed = schemas[name].safeParse(rawArgs ?? {});
  if (!parsed.success) return refused("validation", zodMessage(parsed.error), { issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  const args = parsed.data as Args<ToolName>;
  const a = tool.as(args);
  const blocked = a && memberBlock(ctx.user.role, a.method, a.path);
  if (blocked) return refused("role", blocked);
  if (tool.limit) {
    const r = await limitShared(`v1:${ctx.keyId}:${tool.limit.name}`, ...tool.limit.per);
    if (!r.ok) return refused("rate_limited", `Too many ${name} calls. Wait ${r.retryAfter} seconds and try again.`, { retryAfter: r.retryAfter });
  }
  try {
    return ok(await tool.run(args, ctx));
  } catch (e) {
    if (e instanceof HttpError) {
      const { feature, upgrade, ...rest } = e.extra ?? {};
      void feature;
      void upgrade;
      return refused(errorCode(e.status, e.code), e.message, rest);
    }
    if (e instanceof ZodError) return refused("validation", zodMessage(e));
    throw e;
  }
}
