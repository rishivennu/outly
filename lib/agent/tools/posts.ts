import "server-only";
import { z } from "zod";
import { PLATFORMS } from "../../domain";
import { HttpError } from "../../http";
import { assertPostSchedulable } from "../../posts/guard-server";
import { buildPreview } from "../bulk";
import { LANG_RE } from "../../captions/languages";
import { CAPTION_LANGUAGES } from "../captions/caption-language-core";
import { POST_STATUSES, type Action, type Entities, type StatusFilter } from "../intent-core";
import { permOf } from "../operations-core";
import { accountNames, findPosts, getPost, lineOf, mayDo, MAX_POSTS, queryOf, type Found, type Who } from "../posts";
import { readEntities, type Risk } from "../task-core";
import { assertToolPermission } from "./permission";

/**
 * R1565 Outlly Agent 2.0: the tools that find and change EXISTING posts. Each one is a typed contract over the same
 * services the app uses (lib/agent/posts.ts to find, lib/agent/bulk.ts to change), so a tool can't do anything a
 * creator couldn't do by hand, and nothing here publishes.
 *
 *  read tools     run straight away and return posts.
 *  change tools   never change a post. They find the posts, work out every change and store it as a preview; the
 *                 creator approves that exact preview and the engine applies it (approveOperation, runOperation).
 *
 * A model never calls these with ids or dates of its own: the task layer (lib/agent/task.ts) fills the input from
 * words the creator typed and rules (lib/agent/dates-core.ts). These tools are not offered to the content planner.
 */

export type OpsCtx = { taskId: string | null; conversationId: string | null };

export type OpsTool<I = unknown, O = unknown> = {
  name: string;
  description: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  /**
   * What the person needs in this workspace: runOpsTool checks it against their role before the tool runs
   * (./permission-core.ts). Account scope (team profiles, agent permissions) is applied inside.
   */
  permission: "posts:read" | "posts:write" | "analytics:read" | "media:read" | "engagement:read" | "engagement:write" | "clips:read";
  /** The plan perk it needs. */
  plan: "agent";
  risk: Risk;
  /**
   * none: runs straight away. preview: stores a preview and waits; nothing changes until the creator approves.
   * ask (R1568): changes nothing unless called with `confirm: true`, which the caller sets only after the creator's yes.
   */
  confirmation: "none" | "preview" | "ask";
  /** The same input twice gives the same result and no second change. */
  idempotent: boolean;
  /** Error codes it can answer with (HttpError.code). */
  errors: string[];
  run(who: Who, input: I, ctx: OpsCtx): Promise<O>;
};

export const Scope = z.object({
  statuses: z.array(z.enum(POST_STATUSES)).min(1).max(4).nullish(),
  /** UTC bounds on the scheduled time, worked out by rules from the creator's date words. */
  range: z.object({ from: z.string().datetime(), to: z.string().datetime(), label: z.string().max(160) }).nullish(),
  allDates: z.boolean().nullish(),
  platforms: z.array(z.enum(PLATFORMS)).nullish(),
  accountNames: z.array(z.string().trim().min(1).max(80)).max(20).nullish(),
  batch: z.string().trim().max(100).nullish(),
  query: z.string().trim().max(100).nullish(),
  limit: z.number().int().min(1).max(500).nullish(),
  missingCaption: z.boolean().nullish(),
  /** R1568: only posts of this kind ("my best video"). */
  format: z.enum(["video"]).nullish(),
  /** The posts of an earlier operation, or everything it did not cover. Set by the task layer, never by a model. */
  fromOperationId: z.string().max(64).nullish(),
  excludeOperationId: z.string().max(64).nullish(),
});
type ScopeIn = z.infer<typeof Scope>;

export const Line = z.object({ id: z.string(), title: z.string(), status: z.string(), at: z.string().nullable(), platforms: z.array(z.string()), hasCaption: z.boolean() });
/**
 * R1588: `next` is the `offset` that reads the following lines, null on the last page. `total` counts every matching post (the engine reads
 * all pages itself), so a model that needs lines past the first page asks again with `offset: next` instead of guessing.
 */
const HeldOut = z.object({ posts: z.number().int(), outside: z.boolean(), picked: z.array(z.string()), accounts: z.array(z.object({ id: z.string(), name: z.string(), platform: z.string(), allowed: z.boolean() })), unlinked: z.object({ posts: z.number().int(), platforms: z.array(z.string()) }) });
type Held = z.infer<typeof HeldOut>;
const ListOut = z.object({ lines: z.array(Line), total: z.number().int(), truncated: z.boolean(), notAllowed: z.number().int(), unknownAccounts: z.array(z.string()), next: z.number().int().nullable(), held: HeldOut.optional() });
type ListOut = z.infer<typeof ListOut>;
const PreviewOut = z.object({
  /** Null when no post matched: there is nothing to approve. */
  operationId: z.string().nullable(),
  posts: z.number().int(),
  toChange: z.number().int(),
  truncated: z.boolean(),
  notAllowed: z.number().int(),
  unknownAccounts: z.array(z.string()),
  accounts: z.array(z.object({ id: z.string(), platform: z.string(), name: z.string() })),
  /** R1568: `say` replaces the usual preview line, `note` follows it, `ask` is a question the creator answers first. */
  say: z.string().optional(),
  note: z.string().optional(),
  ask: z.object({ question: z.string(), chips: z.array(z.string()) }).optional(),
});
type PreviewOut = z.infer<typeof PreviewOut>;

/**
 * How many lines a list answers with per page; `total` always says how many there are and `next` reads the following
 * page (R1595: the card pages 30 at a time with Show more, nothing past the first page is dropped).
 */
export const LIST_LINES = 30;
export const entitiesOf = (action: Action, input: object, fixed: Partial<Entities> = {}): Entities => ({ ...readEntities({ ...input, action }), ...fixed });

async function list(who: Who, e: Entities, offset = 0): Promise<ListOut> {
  const { query, unknownAccounts } = await queryOf(who, e);
  const found = await findPosts(who, query);
  const end = offset + LIST_LINES;
  const held = found.posts.length ? null : await heldOf(who, found, query.platforms ?? null);
  return { lines: found.posts.slice(offset, end).map(lineOf), total: found.total, truncated: found.truncated, notAllowed: found.notAllowed, unknownAccounts, next: end < found.posts.length ? end : null, ...(held ? { held } : {}) };
}

/**
 * R1598: nothing listed, but posts matched: where they go, so the answer leads with them (never "found none").
 * `outside` = they match once the chat's accounts are set aside; else they are on accounts the agent may not use.
 */
async function heldOf(who: Who, found: Found, platforms: string[] | null): Promise<Held | null> {
  const src = found.outside ?? (found.notAllowed ? found : null);
  if (!src) return null;
  const all = [...src.posts, ...src.blocked];
  const targets = all.flatMap((p) => p.targets.filter((t) => !platforms?.length || platforms.includes(t.platform)));
  const names = await accountNames(who.ownerId, targets.map((t) => t.socialAccountId));
  const pick = new Set(found.outside ? (who.pick ?? []) : []);
  const accounts = new Map<string, { id: string; name: string; platform: string; allowed: boolean }>();
  for (const t of targets) if (t.socialAccountId && !pick.has(t.socialAccountId) && names.get(t.socialAccountId)) accounts.set(t.socialAccountId, { id: t.socialAccountId, name: names.get(t.socialAccountId)!, platform: t.platform, allowed: mayDo(who, { id: t.socialAccountId, platform: t.platform }) });
  const unlinked = all.filter((p) => p.targets.some((t) => !t.socialAccountId && (!platforms?.length || platforms.includes(t.platform))));
  const picked = found.outside ? [...(await accountNames(who.ownerId, who.pick ?? [])).values()].filter(Boolean) : [];
  return {
    posts: src.posts.length + src.notAllowed,
    outside: !!found.outside,
    picked,
    accounts: [...accounts.values()].slice(0, 8),
    unlinked: { posts: unlinked.length, platforms: [...new Set(unlinked.flatMap((p) => p.targets.filter((t) => !t.socialAccountId).map((t) => t.platform)))] },
  };
}

/** R1588: a list reads later pages with `offset` (the `next` of the page before). */
const ListScope = Scope.extend({ offset: z.number().int().min(0).max(MAX_POSTS).nullish() });
type ListScopeIn = z.infer<typeof ListScope>;

function reader(name: string, description: string, fixed: Partial<Entities> = {}): OpsTool<ListScopeIn, ListOut> {
  return {
    name,
    description,
    input: ListScope,
    output: ListOut,
    permission: "posts:read",
    plan: "agent",
    risk: "read",
    confirmation: "none",
    idempotent: true,
    errors: [],
    run: (who, { offset, ...input }) => list(who, entitiesOf("list", input, fixed), offset ?? 0),
  };
}

export function changer<X extends z.ZodRawShape>(name: string, action: Action, description: string, extra: X, risk: Risk = "reversible"): OpsTool<ScopeIn & z.infer<z.ZodObject<X>>, PreviewOut> {
  return {
    name,
    description: `${description} Stores a preview of every change; nothing changes until the creator approves it.`,
    input: Scope.extend(extra) as unknown as z.ZodType<ScopeIn & z.infer<z.ZodObject<X>>>,
    output: PreviewOut,
    permission: "posts:write",
    plan: "agent",
    risk,
    confirmation: "preview",
    idempotent: true,
    errors: [],
    run: (who, input, ctx) => buildPreview(who, { taskId: ctx.taskId, conversationId: ctx.conversationId, entities: entitiesOf(action, input) }),
  };
}

const words = z.string().min(1).max(2000);
const Day = z.object({ y: z.number().int(), m: z.number().int().min(1).max(12), d: z.number().int().min(1).max(31), name: z.string().nullable() });
const Time = z.object({ h: z.number().int().min(0).max(23), min: z.number().int().min(0).max(59) });
const only = (s: StatusFilter): Partial<Entities> => ({ statuses: [s] });

const getPostTool: OpsTool<{ id: string }, { post: z.infer<typeof Line> | null }> = {
  name: "get_post",
  description: "One post by its id (an id that came from a list, never one a model wrote).",
  input: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
  output: z.object({ post: Line.nullable() }),
  permission: "posts:read",
  plan: "agent",
  risk: "read",
  confirmation: "none",
  idempotent: true,
  errors: [],
  run: async (who, input) => {
    const p = await getPost(who, input.id);
    return { post: p ? lineOf(p) : null };
  },
};

const validateSchedule: OpsTool<{ postId: string; at: string }, { ok: boolean; problem: string | null }> = {
  name: "validate_schedule",
  description: "Checks one post against a new time with the Calendar's own rules (a clash on the same account, a platform rule, the creator's posting limit). Changes nothing.",
  input: z.object({ postId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), at: z.string().datetime() }),
  output: z.object({ ok: z.boolean(), problem: z.string().nullable() }),
  permission: "posts:read",
  plan: "agent",
  risk: "read",
  confirmation: "none",
  idempotent: true,
  errors: ["NOT_FOUND"],
  run: async (who, input) => {
    if (!(await getPost(who, input.postId))) throw new HttpError(404, "That post wasn't found.", "NOT_FOUND");
    const at = new Date(input.at);
    if (at.getTime() < who.now.getTime() + 60_000) return { ok: false, problem: "That time has already passed. Pick a later one." };
    return assertPostSchedulable(who.ownerId, input.postId, at, undefined, { tz: who.tz }).then(
      () => ({ ok: true, problem: null }),
      (e: unknown) => ({ ok: false, problem: e instanceof HttpError ? e.message : "This time couldn't be checked. Try again." }),
    );
  },
};

export const opsTools: OpsTool<any, any>[] = [
  reader("list_posts", "Posts of any status, soonest first, narrowed by dates, platforms, accounts, a batch or search words."),
  reader("list_scheduled_posts", "Scheduled posts.", only("scheduled")),
  reader("list_drafts", "Drafts.", only("draft")),
  reader("list_published_posts", "Published posts.", only("published")),
  reader("list_failed_posts", "Posts where a destination failed.", only("failed")),
  reader("list_posts_by_batch", "The posts of one batch, by its name or id."),
  reader("search_posts", "Posts whose title, caption or hashtags contain the search words."),
  reader("get_calendar", "What is on the Calendar in a date range: scheduled posts and drafts with a time.", { statuses: ["scheduled", "draft"] }),
  reader("get_upcoming_posts", "The next scheduled posts from now on, soonest first.", only("scheduled")),
  getPostTool,
  validateSchedule,
  changer("bulk_append_caption_text", "append_caption", "Adds text to the end of the caption of every matching post, once (a post that already has it is left alone).", { text: words }),
  changer("bulk_prepend_caption_text", "prepend_caption", "Adds text to the start of the caption of every matching post, once.", { text: words }),
  changer("bulk_remove_caption_text", "remove_caption", "Removes one exact piece of text from the captions of the matching posts.", { text: words }),
  changer("bulk_replace_caption_text", "replace_caption", "Replaces one exact piece of text with another in the captions of the matching posts.", { find: words, text: words }),
  changer("bulk_update_post_caption", "set_caption", "Replaces the whole caption of every matching post.", { text: words }),
  changer("bulk_add_hashtags", "add_hashtags", "Adds hashtags to the matching posts; a hashtag already there is not added twice.", { tags: z.array(z.string().min(1).max(80)).min(1).max(30) }),
  changer("bulk_remove_hashtags", "remove_hashtags", "Removes hashtags from the matching posts.", { tags: z.array(z.string().min(1).max(80)).min(1).max(30) }),
  changer("bulk_update_post_title", "set_title", "Sets the title of the matching posts on the platforms that have one.", { title: z.string().min(1).max(300) }),
  changer("bulk_reschedule_posts", "reschedule", "Moves the matching posts to a new day, a new time, or both, after the Calendar's own checks.", { toDay: Day.nullish(), toTime: Time.nullish() }),
  changer("bulk_move_posts_to_draft", "unschedule", "Takes the matching scheduled posts off the schedule and keeps them as drafts.", {}),
  changer("bulk_retry_failed_publish", "retry_failed", "Sends the failed destinations of the matching posts again.", {}, "high"),
  // R1568
  changer("bulk_generate_captions", "generate_captions", "Writes a caption, a title where the platform has one, and hashtags for the matching posts that have no caption, in the creator's voice, from what each post already says about itself. One AI request per post. `language` (R1598) only when the creator named one. `languages` (R1602): 2-3 languages asked together (\"Telugu and English captions\"), one version each, combined per platform; \"video\" = the video's own.", { language: z.enum(CAPTION_LANGUAGES).nullish(), languages: z.array(z.string().regex(/^(?:video|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/)).min(2).max(3).nullish(), rewrite: z.boolean().nullish(), note: z.string().max(600).nullish() }),
  // R1628
  changer("bulk_rewrite_captions", "rewrite_captions", "Rewrites the captions the matching posts already have into the language or style the creator asked for, with the caption engine: the caption, what is said in the video and the media analysis go in; meaning, tone, call to action and series pointers stay. Only caption words change (hashtags when asked), never a date, a destination, a title or media. One AI request per post.", { into: z.string().regex(LANG_RE).nullish(), style: z.string().max(200).nullish(), withTags: z.boolean().nullish(), note: z.string().max(600).nullish() }),
  // R1595
  changer("bulk_generate_hashtags", "generate_hashtags" as Action, "Writes hashtags for the matching posts from what each post says about itself (its transcript, analysis or description) and adds them after the hashtags already there; no tag is ever dropped. One AI request per post.", {}),
  changer("draft_best_post_for_platform", "repurpose_best", "Finds the published post with the best numbers and prepares it as ONE new draft for other connected accounts. Never publishes or schedules.", {}),
];

const BY_NAME = new Map(opsTools.map((t) => [t.name, t]));
export const getOpsTool = (name: string): OpsTool<any, any> | null => BY_NAME.get(name) ?? null;

const FOR_ACTION: Partial<Record<Action, string>> = {
  append_caption: "bulk_append_caption_text",
  prepend_caption: "bulk_prepend_caption_text",
  remove_caption: "bulk_remove_caption_text",
  replace_caption: "bulk_replace_caption_text",
  set_caption: "bulk_update_post_caption",
  add_hashtags: "bulk_add_hashtags",
  remove_hashtags: "bulk_remove_hashtags",
  set_title: "bulk_update_post_title",
  reschedule: "bulk_reschedule_posts",
  unschedule: "bulk_move_posts_to_draft",
  retry_failed: "bulk_retry_failed_publish",
  generate_captions: "bulk_generate_captions",
  rewrite_captions: "bulk_rewrite_captions",
  ["generate_hashtags" as Action]: "bulk_generate_hashtags",
  repurpose_best: "draft_best_post_for_platform",
};

const ACTION_BY_TOOL = new Map((Object.entries(FOR_ACTION) as [Action, string][]).map(([a, t]) => [t, a] as const));
/** R1628: which kind of work a tool is, so the accounts it may look at are the ones allowed for that work (buildPreview sets it again for a change). Anything else only reads. */
export const actionOfTool = (name: string): Action => ACTION_BY_TOOL.get(name) ?? "list";

/** The tool that does what a task asks. Reading picks the narrowest list tool that says what is being read. */
export function opsToolFor(e: Entities): OpsTool<any, any> | null {
  if (e.action === "list") {
    const one = e.statuses?.length === 1 ? e.statuses[0] : null;
    const name = e.query ? "search_posts" : e.batch ? "list_posts_by_batch" : e.limit && one === "scheduled" && !e.range ? "get_upcoming_posts" : one === "scheduled" ? "list_scheduled_posts" : one === "draft" ? "list_drafts" : one === "published" ? "list_published_posts" : one === "failed" ? "list_failed_posts" : "list_posts";
    return getOpsTool(name);
  }
  const name = e.action ? FOR_ACTION[e.action] : null;
  return name ? getOpsTool(name) : null;
}

/** Runs a tool: first the person's right to use it (the permission it declares), then its input against its contract. */
export async function runOpsTool<O = unknown>(tool: OpsTool<any, O>, who: Who, input: unknown, ctx: OpsCtx): Promise<O> {
  await assertToolPermission(tool, who);
  const op = permOf(actionOfTool(tool.name));
  const parsed = tool.input.safeParse(input);
  if (!parsed.success) throw new HttpError(422, `The ${tool.name} tool was given input it can't use.`, "BAD_TOOL_INPUT");
  return tool.run({ ...who, op }, parsed.data, ctx);
}
