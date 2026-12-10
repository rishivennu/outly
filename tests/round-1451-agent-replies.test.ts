/**
 * R1451: "reply to the comments on my last post" used to end "That post isn't one of yours.": the plan named a post
 * and comments by ids nobody had read yet. Now it is ONE step with no ids in it. The step finds the newest post
 * itself, reads its comments and handles each by the reply mode, only on accounts the agent settings allow.
 * Practice accounts, a fake model and a fake fetch: nothing reaches a platform.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { z } from "zod";
import { buildPlanPrompt, keywordPlan, plainWords, replyAsk, STOP_HELP, stopAsk, usablePlan, validatePlan, type PlanAccount, type PlanCtx, type PlanTool } from "../lib/agent/planner-core";
import { ACCOUNT_OFF, agentMayUse, decideAutopilot, type AutopilotInput } from "../lib/agent/policy-core";
import { DEFAULT_PERMISSIONS, type AgentSettingsView, type AgentToolName } from "../lib/agent/types";
import { PLATFORMS } from "../lib/domain";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

/** What the fake agent model answers, set per test; null = the model is off. `plans` counts planner calls only. */
const model: { classify: unknown; draft: unknown; plan: unknown; plans: number } = { classify: null, draft: null, plan: null, plans: 0 };
mock.module("../lib/agent/ai", () => ({
  agentModel: async (_o: string, system: string) => {
    if (system.startsWith("You are the planner")) {
      model.plans++;
      return model.plan;
    }
    return system.startsWith("You sort messages") ? model.classify : model.draft;
  },
}));

const THANKS = { category: "thanks", risk: "low", language: "en" };
const REPLY = { text: "Thank you so much!" };
/** The plan the model used to write: ids it could not know and a tool that needs an inbox id. */
const OLD_PLAN = {
  steps: [
    { key: "read", tool: "retrieve_comments", title: "Read comments", input: { postId: "made_up_post", targetIds: ["cmadeup00000000000000000001"] }, dependsOn: [] },
    { key: "reply", tool: "generate_reply", title: "Draft a reply", input: { inboxItemId: "cmadeup00000000000000000002" }, dependsOn: ["read"] },
  ],
  questions: [],
};

/* ------------------------------------------------------------------ the plan (pure) */

const TZ = "Asia/Kolkata";
const NOW = new Date("2026-12-09T04:30:00.000Z");
const P = z.array(z.enum(PLATFORMS)).min(1);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const t = (name: AgentToolName, input: z.ZodType, approval: PlanTool["approval"] = "never", category = "content"): PlanTool => ({ name, input, approval, category });
const TOOLS: PlanTool[] = [
  t("analyze_uploaded_video", z.object({ mediaId: id })),
  t("analyze_uploaded_image", z.object({ mediaId: id })),
  t("generate_hook", z.object({ story: z.string().optional() })),
  t("generate_caption", z.object({ platforms: P, text: z.string().optional() })),
  t("generate_short_clips", z.object({ mediaId: id })),
  t("check_platform_capabilities", z.object({ platforms: P.optional(), capability: z.string().optional() }), "never", "publishing"),
  t("validate_content_for_platform", z.object({ mediaId: id.optional(), platforms: P.optional(), when: z.string().datetime().optional() }), "never", "publishing"),
  t("create_post_draft", z.object({ mediaId: id, platforms: P, accountIds: z.array(id).optional() }), "settings", "publishing"),
  t("schedule_post", z.object({ when: z.string().datetime().optional() }), "always", "publishing"),
  t("publish_approved_post", z.object({}), "always", "publishing"),
  t("get_post_status", z.object({}), "never", "publishing"),
  t("retrieve_creator_insights", z.object({ focus: z.string().optional(), platform: z.string().optional() }), "never", "analytics"),
  t("compare_content_performance", z.object({}), "never", "analytics"),
  t("retrieve_comments", z.object({ postId: id.optional(), targetIds: z.array(id).optional() }), "never", "community"),
  t("monitor_comments", z.object({ hours: z.number().optional() }), "never", "community"),
  t("reply_to_comments", z.object({ platforms: z.array(z.enum(["instagram", "youtube", "x", "threads"])).min(1).optional() }), "never", "community"),
];
const enabled = { state: "enabled" as const };
const ACCOUNTS: PlanAccount[] = [
  { id: "acct_ig", platform: "instagram", practice: false, handle: "@maya", caps: { publish_video: enabled, publish_image: enabled } },
  { id: "acct_yt", platform: "youtube", practice: false, caps: { publish_video: enabled } },
  { id: "acct_x", platform: "x", practice: false, caps: { publish_video: { state: "out_of_credits" } } },
];
const ctx = (instruction: string, over: Partial<PlanCtx> = {}): PlanCtx => ({ instruction, tools: TOOLS, accounts: ACCOUNTS, media: [], tz: TZ, now: NOW, maxSteps: 20, ...over });
const FILE = [{ id: "media_1", kind: "video" as const, name: "trip.mp4" }];
const ASKED_BEFORE = '\n\nAnswer to "Attach the video or photo you want to post, then send this again.": check';

const REPLY_ASKS = [
  "Draft replies to new comments on my last post",
  `Draft replies to new comments on my last post${ASKED_BEFORE}`,
  "auto reply to the latest post comments",
  "i asked to give auto replies to the latest post comments",
  "reply to the comments on my last post",
  "answer the comments on yesterday\u2019s post",
  "respond to new comments",
  "can you reply to my comments please",
  "write a short reply to every comment on my last post",
  "comments on my last post need replies",
  "reply to everyone who commented",
];
/** Asks to MAKE something that is about replying, or that treat replying as a subject. None may start the reply step. */
const MAKE_ASKS = [
  "write a post about replying to comments",
  "make a post replying to the comments about my hair",
  "turn the comments into a post and reply to them",
  "create a YouTube short responding to a comment",
  "Write a tweet replying to comments about the launch",
  "draft a thread responding to comments about pricing",
  "make clips answering comments",
  "write a hook that answers the top comment",
  "make a response video to the top comment",
  "record a reel replying to my comments",
  "film myself answering comments",
  "I want a video where I respond to comments",
  "write a blog about how I answer comments",
  "tips for replying to comments",
  "how to reply to comments",
  "answer: what is the best time to post comments",
  "create content replying to my comments",
  "make something replying to comments",
  "draft a newsletter answering comments",
  "write a song replying to comments",
  "make a meme replying to comments",
  "edit my video to answer comments",
  "write a comment replying to my top fan",
  "make a carousel answering the top 5 comments",
  "do a video responding to comments",
  "post a reply video to the comments",
];
const NOT_REPLY_ASKS = [
  "post this to instagram and reply to comments",
  "schedule this for tomorrow at 7pm and answer the comments",
  "watch the comments on my last post and reply",
  "monitor comments and reply for 24 hours",
  "how did my last post do?",
  "write a caption for this",
  "reply to my DMs",
  "hello there",
];
/** Another job on the comments, a question, a statement, a read, or standing work: for the model to read, never the one reply step. */
const OTHER_ASKS = [
  "delete the comments and reply to DMs",
  "hide rude comments and reply to the rest",
  "translate the comments and reply",
  "set up auto replies to comments forever",
  "always reply to comments on my posts",
  "keep replying to comments",
  "why didn't you reply to my comments",
  "should I reply to comments on my last post?",
  "can I reply to comments from Outlly?",
  "how do I reply to the comments on my last post?",
  "when is the best time to reply to comments",
  "show me the replies to the comments",
  "approve the replies to the comments on my last post",
  "edit the replies to the comments",
  "reply to the comments, then post my new video",
  "schedule replies to comments for tomorrow",
  "go live and answer comments",
  "i will reply to the comments",
  "we will answer the comments",
  "i want to reply to comments",
  "i need to reply to comments",
  "people reply to my comments",
  "my comments have replies",
  "all comments got replies",
  "i got replies to my comments",
  "thanks for the replies to my comments",
  "read the replies to my comments",
  "check the replies to my comments",
  "get replies to my comments",
  "any new replies to my comments",
  "are you replying to comments?",
  "have you replied to the comments",
  "comment on my last post and reply",
  "give replies to comments a thumbs up",
  "reply to comments? yes or no",
];
/** Reply asks with a word the plain list does not know: still a reply ask, but the model plans it. */
const MODEL_REPLY_ASKS = [
  "reply to the comments on my last post in hindi",
  "i sked to give auto replies to the latest post comments",
  "reply to comments on an older post",
  "reply to comments, I'm busy today",
  "reply to the comments on my last 2 videos",
  "reply to comments about my launch",
  "answer the questions in the comments about pricing",
  "reply to comments on my last post \u0939\u093f",
  "reply with a short thank you to the comments",
  "reply to comments with photos",
  "you can reply to comments",
  "we want replies to all comments",
];
/** "No replies": nothing that answers comments may be planned, and the creator is told where the switch is. */
const STOP_ASKS = [
  "stop replying to comments",
  "don't reply to comments",
  "dont reply to comments",
  "don\u2019t reply to comments",
  "do not respond to any comments on my last post",
  "please stop the auto replies on my posts",
  "turn off auto replies",
  "turn auto replies off",
  "switch off comment replies",
  "no more replies to comments please",
  "never reply to comments",
  "can you stop replying to my comments",
  "I don't want you to reply to comments",
  "pause all replies to comments",
  "Stop auto-replying to my comments",
  "I want you to stop answering comments",
  "please refrain from replying to comments",
  "hold off on replying to comments",
  "hold off replying to the comments",
  "no need to reply to comments",
  "there's no need to answer the comments",
  "enough replies to comments",
  "I'm done replying to comments",
  "ignore the comments instead of replying",
  "zero replies to comments please",
  "end auto replies to comments",
  "kill the comment replies",
  "leave the comments, no replies",
  "no replies to comments",
  "no auto replies on comments",
  "cease replying to comments",
  "stop. replying to comments is annoying",
  "comment replies off",
  "replies to comments off please",
  "pause the agent's replies to comments",
  "stop with the comment replies",
  "I'd rather you didn't reply to comments",
  "the agent should not reply to comments",
  "deactivate comment replies",
  "don't send any replies to comments",
  "don't post replies to comments",
  "don't bother replying to comments",
  "replying to comments is not needed",
  "comments don't need replies",
  "replies aren't needed on comments",
  "cut out the comment replies",
  "give the comment replies a rest",
  "nobody needs replies on my comments",
  "let's not reply to comments",
  "auto replies to comments need to stop",
];
/** A "no" that is not an order to stop: a reminder, a habit, a double negative, "not these but those". */
const NOT_STOP_ASKS = [
  "don't forget to reply to the comments on my last post",
  "don't stop replying to comments",
  "do not stop answering comments",
  "I never reply to comments, can you do it",
  "you never reply to my comments",
  "we don't answer comments usually",
  "don't reply to spam comments, reply to the rest",
  "stop replying and start drafting replies for approval",
  "never mind, reply to the comments on my last post",
  "I can't stop replying to comments myself, help",
  "reply to the comments on my last post",
  "stop the agent",
  "never miss replying to comments",
  "we don't answer comments fast enough, please reply",
  "reply to every comment and don't stop until done",
  "reply to every comment, don't skip any",
  "I'm done replying to comments myself, you do it",
  "reply to comments that have no replies yet",
  "reply to the comments when you're done with the captions",
  "end each reply with a thank you",
  "there are no new comments to reply to",
  "reply to my comments, no emojis",
  "reply to comments, no need to be formal",
  "reply to comments, you should not be rude",
  "don't leave any comment without a reply",
  "never leave a comment unanswered",
  "stop ignoring comments and reply to them",
  "reply to unanswered comments",
  "reply to comments and give the rest a like",
  "the replies to comments should stop being so formal",
];

describe("R1451 the plan", () => {
  test("a reply ask is read as one, whatever the wording; posting, watching and other asks are not", () => {
    for (const ask of REPLY_ASKS) expect([ask, replyAsk(ask), replyAsk(ask, true)]).toEqual([ask, true, true]);
    for (const ask of NOT_REPLY_ASKS) expect([ask, replyAsk(ask)]).toEqual([ask, false]);
    // Replies plus something else is still a reply ask, but not ONLY one: the model plans it.
    expect([replyAsk("reply to comments and show me my analytics"), replyAsk("reply to comments and show me my analytics", true)]).toEqual([true, false]);
  });

  test("making something ABOUT replying is not a reply ask, and a question is left to the model", () => {
    for (const ask of MAKE_ASKS) {
      expect([ask, replyAsk(ask), replyAsk(ask, true)]).toEqual([ask, false, false]);
      expect([ask, keywordPlan(ask, ctx("")).steps.some((s) => s.tool === "reply_to_comments")]).toEqual([ask, false]);
    }
    // "a short reply" is a reply, not a YouTube Short to make.
    expect(replyAsk("write a short reply to every comment on my last post", true)).toBe(true);
  });

  test("a question, another job on the comments and standing work are left to the model", () => {
    for (const ask of OTHER_ASKS) {
      expect([ask, replyAsk(ask), replyAsk(ask, true)]).toEqual([ask, false, false]);
      expect([ask, keywordPlan(ask, ctx("")).steps.some((s) => s.tool === "reply_to_comments")]).toEqual([ask, false]);
    }
  });

  test("the model is skipped only for a plain order to reply", () => {
    for (const ask of MODEL_REPLY_ASKS) {
      expect([ask, replyAsk(ask), replyAsk(ask, true)]).toEqual([ask, true, false]);
      // With no model to ask, the keywords still plan the reply step.
      expect([ask, keywordPlan(ask, ctx("")).steps.map((s) => s.tool)]).toEqual([ask, ["reply_to_comments"]]);
    }
    for (const ask of [
      "reply to the comments on a video I posted yesterday",
      "can you answer the comments on my last post?",
      "please answer all comments on my newest reel",
      "go ahead and reply to the comments on my last post",
      "make sure you reply to every comment on my last post",
      "i need replies drafted for the comments",
      "hi, reply to my comments",
    ]) {
      expect([ask, replyAsk(ask), replyAsk(ask, true)]).toEqual([ask, true, true]);
    }
  });

  test("a stop ask plans nothing that answers comments and says where the switch is", () => {
    for (const ask of STOP_ASKS) {
      expect([ask, stopAsk(ask), replyAsk(ask), replyAsk(ask, true)]).toEqual([ask, true, false, false]);
      const plan = keywordPlan(ask, ctx(""));
      expect([ask, plan.steps.map((s) => s.tool), plan.questions]).toEqual([ask, [], [STOP_HELP]]);
    }
    for (const ask of NOT_STOP_ASKS) expect([ask, stopAsk(ask)]).toEqual([ask, false]);
    // With a file attached and nothing else asked, the answer is the same pointer.
    const withFile = keywordPlan("stop replying to comments", ctx("", { media: FILE }));
    expect([withFile.steps, withFile.questions]).toEqual([[], [STOP_HELP]]);
    // The pointer has no quote marks, so the creator's answer to it does not hide the stop.
    expect(STOP_HELP).not.toMatch(/["\u201c\u201d]/);
    expect(stopAsk(`stop replying to comments\n\nAnswer to "${STOP_HELP}": ok`)).toBe(true);
  });

  test("posting with 'and don't reply' still posts, and nothing watches the comments", () => {
    const ask = "post this to instagram now and don't reply to comments";
    expect([stopAsk(ask), replyAsk(ask)]).toEqual([true, false]);
    expect(keywordPlan(ask, ctx("")).questions).toEqual(["Attach the video or photo you want to post, then send this again."]);
    const tools = keywordPlan(ask, ctx("", { media: FILE })).steps.map((s) => s.tool);
    expect(tools).toContain("publish_approved_post");
    expect(tools.filter((x) => x === "monitor_comments" || x === "reply_to_comments")).toEqual([]);
    // "don't post replies" is a stop, not an ask to post.
    const noPost = keywordPlan("don't post replies to comments", ctx(""));
    expect([noPost.steps, noPost.questions]).toEqual([[], [STOP_HELP]]);
    // The same words without the "don't" do watch them.
    expect(keywordPlan("post this to instagram now and reply to comments", ctx("", { media: FILE })).steps.map((s) => s.tool)).toContain("monitor_comments");
  });

  test("a model plan for a stop ask loses every step that answers comments, and is not used", () => {
    const raw = {
      steps: [
        { key: "read", tool: "retrieve_comments", title: "Read", input: {}, dependsOn: [] },
        { key: "reply", tool: "reply_to_comments", title: "Reply", input: {}, dependsOn: [] },
        { key: "watch", tool: "monitor_comments", title: "Watch", input: {}, dependsOn: [] },
      ],
      questions: [],
    };
    for (const ask of ["stop replying to comments", "don't reply to comments", "turn auto replies off", "please refrain from replying to comments", "the agent should not reply to comments", "comment replies off"]) {
      const v = validatePlan(raw, ctx(ask));
      expect([ask, v.plan.steps.map((s) => s.tool)]).toEqual([ask, ["retrieve_comments"]]);
      expect([ask, v.issues.filter((i) => i.includes("asked for no replies")).length]).toEqual([ask, 2]);
      expect([ask, usablePlan(v, raw.steps.length)]).toEqual([ask, false]);
    }
    // The same plan for an ordinary ask is kept whole.
    const ok = validatePlan(raw, ctx("reply to comments and keep watching them"));
    expect(ok.plan.steps.map((s) => s.tool)).toEqual(["retrieve_comments", "reply_to_comments", "monitor_comments"]);
    expect(usablePlan(ok, raw.steps.length)).toBe(true);
    // A model that answers a stop ask with a pointer and no steps is used as it is.
    const told = validatePlan({ steps: [], questions: ["Open Agent settings and switch off Draft comment replies."] }, ctx("stop replying to comments"));
    expect([told.plan.steps, told.plan.questions, usablePlan(told, 0)]).toEqual([[], ["Open Agent settings and switch off Draft comment replies."], true]);
  });

  test("replies plus numbers keeps both halves when the keywords plan it", () => {
    const ask = "reply to comments and show me my analytics";
    const both = keywordPlan(ask, ctx(""));
    expect(both.steps.map((s) => s.tool)).toEqual(["reply_to_comments", "retrieve_creator_insights"]);
    expect(both.questions).toEqual([]);
    expect(validatePlan(both, ctx(ask)).issues).toEqual([]);
  });

  test("it plans one step with no ids, no file and no question", () => {
    for (const ask of REPLY_ASKS) {
      const plan = keywordPlan(ask, ctx(""));
      expect([ask, plan.steps.map((s) => [s.tool, s.input, s.dependsOn]), plan.questions]).toEqual([ask, [["reply_to_comments", {}, []]], []]);
      // The same checks every plan goes through keep it whole.
      const checked = validatePlan(plan, ctx(ask));
      expect([ask, checked.plan.steps.map((s) => s.tool), checked.issues]).toEqual([ask, ["reply_to_comments"], []]);
    }
  });

  test("a named platform narrows it; one that can't be read gets a check step instead", () => {
    expect(keywordPlan("reply to the comments on my youtube post", ctx("")).steps.map((s) => [s.tool, s.input])).toEqual([["reply_to_comments", { platforms: ["youtube"] }]]);
    const mixed = keywordPlan("reply to comments on my tiktok and instagram", ctx(""));
    expect(mixed.steps.map((s) => [s.tool, s.input])).toEqual([
      ["check_platform_capabilities", { platforms: ["tiktok"], capability: "read_comments" }],
      ["reply_to_comments", { platforms: ["instagram"] }],
    ]);
    expect(mixed.questions).toEqual([]);
    expect(keywordPlan("reply to comments on tiktok", ctx("")).steps.map((s) => s.tool)).toEqual(["check_platform_capabilities"]);
  });

  test("with a file attached, posting and watching still plan as before", () => {
    const post = keywordPlan("post this to instagram and youtube now and reply to comments", ctx("", { media: FILE }));
    expect(post.steps.some((s) => s.tool === "create_post_draft")).toBe(true);
    expect(post.steps.some((s) => s.tool === "reply_to_comments")).toBe(false);
    expect(keywordPlan("watch the comments on my last post and reply", ctx("")).steps.some((s) => s.tool === "reply_to_comments")).toBe(false);
  });

  test("ids a model puts in a plan are removed: post ids, target ids, and ids in the words the creator reads", () => {
    const v = validatePlan(
      {
        steps: [
          { key: "read", tool: "retrieve_comments", title: "Read comments for acct_ig (cmadeup00000000000000000001)", input: { postId: "made_up_post", targetIds: ["cmadeup00000000000000000001"] }, dependsOn: [] },
          { key: "reply", tool: "reply_to_comments", title: "Reply", input: {}, dependsOn: ["read"] },
        ],
        questions: ["Which account should I use: acct_ig, acct_yt or cmf9x2k4p0000abcd1234efgh?"],
      },
      ctx("look at my comments"),
    );
    expect(v.plan.steps.map((s) => [s.tool, s.input])).toEqual([
      ["retrieve_comments", {}],
      ["reply_to_comments", {}],
    ]);
    expect(v.plan.steps[0].title).toBe("Read comments for Instagram @maya");
    expect(v.plan.questions).toEqual(["Which account should I use: Instagram @maya, YouTube?"]);
    expect(JSON.stringify(v.plan)).not.toMatch(/acct_|made_up|cmadeup|cmf9x2k4p/);
    expect(plainWords("Use acct_x (id: cmf9x2k4p0000abcd1234efgh) then post.", ACCOUNTS)).toBe("Use X then post.");
    expect(plainWords("Nothing to change here.", ACCOUNTS)).toBe("Nothing to change here.");
  });

  test("the prompt names accounts by handle and tells the model to use the one reply step", () => {
    const { system, prompt } = buildPlanPrompt({ instruction: "reply to comments and make clips", toolsDoc: "- reply_to_comments {}", accounts: ACCOUNTS, media: [], tz: TZ, now: NOW, maxSteps: 20 });
    expect(prompt).toContain("- acct_ig: instagram @maya; enabled: ");
    expect(prompt).toContain("acct_x: x; enabled: nothing");
    expect(system).toContain("reply_to_comments");
    expect(system).toMatch(/never show an id/i);
    expect(system).toContain("The agent cannot change settings");
  });
});

/* ------------------------------------------------------------------ the account rule (pure) */

const gates = (o: Partial<AutopilotInput> = {}): AutopilotInput => ({
  replyMode: "autopilot",
  globalAutopilot: true,
  enabled: true,
  stopped: false,
  permissions: DEFAULT_PERMISSIONS,
  kind: "comment",
  platform: "instagram",
  category: "thanks",
  risk: "low",
  knowledgeMatched: false,
  validation: { ok: true, problems: [] },
  withinHours: true,
  repliesToday: 0,
  maxRepliesDay: 20,
  agentRepliesLeft: 10,
  weeklyRepliesLeft: 10,
  ...o,
});

describe("R1451 which accounts the agent may use", () => {
  const ig = { id: "a1", platform: "instagram" };
  test("the member's scope first, then the agent settings; an empty list means all", () => {
    expect(agentMayUse(null, null, ig)).toBe(true);
    expect(agentMayUse(null, { accounts: [], platforms: [] }, ig)).toBe(true);
    expect(agentMayUse(["a1"], { accounts: [], platforms: [] }, ig)).toBe(true);
    expect(agentMayUse(["a2"], null, ig)).toBe(false);
    expect(agentMayUse([], null, ig)).toBe(false);
    expect(agentMayUse(null, { accounts: ["a2"], platforms: [] }, ig)).toBe(false);
    expect(agentMayUse(null, { accounts: ["a1"], platforms: [] }, ig)).toBe(true);
    expect(agentMayUse(null, { accounts: [], platforms: ["youtube"] }, ig)).toBe(false);
    expect(agentMayUse(null, { accounts: ["a1"], platforms: ["youtube"] }, ig)).toBe(false);
    expect(agentMayUse(null, { accounts: ["a1"], platforms: ["instagram"] }, ig)).toBe(true);
    expect(agentMayUse(null, { accounts: ["a1"], platforms: [] }, { id: null, platform: "instagram" })).toBe(false);
    expect(agentMayUse(["a1"], null, { id: null, platform: "instagram" })).toBe(false);
  });

  test("autopilot never touches a comment on an account left out of the settings", () => {
    expect(decideAutopilot(gates()).action).toBe("send");
    expect(decideAutopilot(gates({ accountAllowed: true })).action).toBe("send");
    expect(decideAutopilot(gates({ accountAllowed: false }))).toEqual({ action: "none", reasons: [ACCOUNT_OFF] });
    // Even a high-risk comment is not passed on: the creator said the agent has no business with this account.
    expect(decideAutopilot(gates({ accountAllowed: false, risk: "high", category: "refund" })).action).toBe("none");
    expect(decideAutopilot(gates({ accountAllowed: false, replyMode: "suggest" })).action).toBe("none");
  });
});

/* ------------------------------------------------------------------ against the test database */

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let community: typeof import("../lib/agent/community");
let registry: typeof import("../lib/agent/registry");
let planner: typeof import("../lib/agent/planner");
let engine: typeof import("../lib/agent/engine");
let DEFAULT_SETTINGS: AgentSettingsView;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  community = await import("../lib/agent/community");
  registry = await import("../lib/agent/registry");
  planner = await import("../lib/agent/planner");
  engine = await import("../lib/agent/engine");
  ({ DEFAULT_SETTINGS } = await import("../lib/agent/settings-core"));
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Instagram's comment API as a fake: one page of comments to read, and every reply it is asked to post. */
function fakeInstagram(comments: { id: string; text: string; username: string }[]) {
  const calls = { reads: 0, replies: [] as string[], other: [] as string[] };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input).split("access_token=")[0];
    if (/\/replies(\?|$)/.test(url)) {
      calls.replies.push(url);
      return Response.json({ id: `reply-${calls.replies.length}` });
    }
    if (url.includes("/comments")) {
      calls.reads++;
      return Response.json({ data: comments.map((c) => ({ ...c, timestamp: new Date().toISOString(), like_count: 0 })) });
    }
    calls.other.push(url);
    return Response.json({});
  }) as unknown as typeof fetch;
  return calls;
}

const HOUR = 3600_000;
let n = 0;

const account = (userId: string, platform: string, stamp: string) =>
  db.socialAccount.create({ data: { userId, platform, platformUserId: `mock-${platform}-${stamp}`, username: "@maya", accessToken: encrypt("tok"), status: "connected" } });

async function person(opts: { plan?: { agentReplies?: number; replyLimit?: number } } = {}) {
  n++;
  const stamp = `${n}-${Date.now()}`;
  const user = await db.user.create({ data: { name: "Agent R", email: `agent-r1451-${stamp}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  if (opts.plan) {
    const p = await db.plan.create({ data: { slug: `r1451-${stamp}`, name: "Agent R", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 10, agentReplies: opts.plan.agentReplies ?? 0, replyLimit: opts.plan.replyLimit ?? 0 } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * 24 * HOUR), autoRenew: false } });
  }
  const acct = await account(user.id, "instagram", stamp);
  return { user, acct, stamp };
}

/** A post published through Outlly on one practice account. */
async function publish(p: { user: { id: string }; stamp: string }, accountId: string, platform: string, tag: string, at = new Date()) {
  const media = await db.media.create({ data: { userId: p.user.id, originalFilename: "a.mp4", storageKey: `agent-r1451/${p.stamp}-${tag}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const post = await db.post.create({ data: { userId: p.user.id, mediaId: media.id, status: "published", title: "Goa trip" } });
  const target = await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: accountId, platformStatus: "published", platformPostId: `media-${p.stamp}-${tag}`, practice: true, publishedAt: at } });
  return { post, target };
}

async function fixture(opts: { plan?: { agentReplies?: number } } = {}) {
  const p = await person(opts);
  return { ...p, ...(await publish(p, p.acct.id, "instagram", "a")) };
}

/** The same, on an account that is not a practice one: reads and replies go through fetch (faked per test). */
async function realFixture(opts: { plan?: { agentReplies?: number; replyLimit?: number } } = {}) {
  const p = await person(opts);
  await db.socialAccount.update({ where: { id: p.acct.id }, data: { platformUserId: `real-ig-${p.stamp}` } });
  const made = await publish(p, p.acct.id, "instagram", "real");
  const target = await db.postTarget.update({ where: { id: made.target.id }, data: { practice: false } });
  const comments = [
    { id: `c-thanks-${p.stamp}`, text: "Thank you so much!", username: "ana" },
    { id: `c-question-${p.stamp}`, text: "What mic are you using?", username: "bo" },
  ];
  return { ...p, post: made.post, target, comments };
}

type Out = { postId: string; targets: number; platforms: string[]; looked: number; added: number; drafted: number; awaiting: number; escalated: number; sent: number; left: number; spam: number; practice: number; replyMode: string; open?: number };
type Log = { type: string; summary: string; data?: Record<string, unknown> };

function ctxFor(ownerId: string, settings: Partial<AgentSettingsView> = {}, scope: string[] | null = null) {
  const logs: Log[] = [];
  const ctx = {
    ownerId,
    actorId: ownerId,
    scope,
    tz: "UTC",
    now: new Date(),
    runId: "r1451",
    stepId: "",
    idemKey: "k",
    settings: { ...DEFAULT_SETTINGS, ...settings },
    deps: {},
    log: async (type: string, summary: string, data?: Record<string, unknown>) => void logs.push({ type, summary, data }),
  };
  return { ctx, logs };
}

const tool = (name = "reply_to_comments") => {
  const found = registry.getTool(name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
};
const reply = async (ownerId: string, settings: Partial<AgentSettingsView> = {}, input: { platforms?: string[] } = {}, scope: string[] | null = null) => {
  const { ctx, logs } = ctxFor(ownerId, settings, scope);
  const r = await tool().run(ctx, input);
  return { r, o: (r.output ?? {}) as Out, logs };
};
const items = (ownerId: string) => db.agentInboxItem.findMany({ where: { ownerId } });
const sentEvents = (ownerId: string) => db.agentEvent.count({ where: { ownerId, type: "reply_sent" } });
const modelOn = () => {
  model.classify = THANKS;
  model.draft = REPLY;
};
const modelOff = () => {
  model.classify = null;
  model.draft = null;
  model.plan = null;
};

describe("R1451 the planner is not offered tools that need an id", () => {
  test("reply_to_comments is on the list; the one-message tools are not, and still run", () => {
    const names = registry.plannerTools().map((x) => x.name as string);
    for (const want of ["reply_to_comments", "retrieve_comments", "monitor_comments", "retrieve_inbox_messages"]) expect(names).toContain(want);
    for (const hidden of ["classify_message", "retrieve_conversation_context", "generate_reply", "validate_reply", "send_approved_reply", "mark_conversation_status", "escalate_conversation"]) {
      expect(names).not.toContain(hidden);
      expect(registry.getTool(hidden)?.name as string).toBe(hidden);
    }
    const doc = registry.toolsDoc(registry.plannerTools());
    expect(doc).toContain("- reply_to_comments { platforms?: instagram|youtube|x|threads[] }");
    expect(tool().approval).toBe("never");
    expect(tool().sideEffect).toBe("internal");
  });

  test("a plain reply ask never asks the model; the plan the model used to write no longer survives", async () => {
    const f = await fixture();
    model.plan = OLD_PLAN;
    const base = { ownerId: f.user.id, actorId: f.user.id, scope: null, tz: "UTC", now: new Date(), mediaIds: [], accountIds: [], settings: DEFAULT_SETTINGS, runId: "r1451-plan" };
    const before = model.plans;
    const plan = await planner.planRun({ ...base, instruction: "Draft replies to new comments on my last post" });
    expect(model.plans).toBe(before);
    expect(plan.source).toBe("keywords");
    expect(plan.steps.map((s) => [s.tool, s.input])).toEqual([["reply_to_comments", {}]]);
    expect(plan.questions).toEqual([]);
    const again = await planner.planRun({ ...base, instruction: `Draft replies to new comments on my last post${ASKED_BEFORE}` });
    expect(again.steps.map((s) => s.tool)).toEqual(["reply_to_comments"]);
    expect(model.plans).toBe(before);
    // Any other ask still goes to the model; its made-up ids and the id-only tool are thrown out.
    const other = await planner.planRun({ ...base, instruction: "read the comments on my last post" });
    expect(model.plans).toBe(before + 1);
    expect(other.steps.some((s) => s.tool === "generate_reply")).toBe(false);
    expect(JSON.stringify(other)).not.toMatch(/made_up|cmadeup/);
    // An ask to make a post about replying goes to the model too, and never turns into the reply step.
    const make = await planner.planRun({ ...base, instruction: "write a post about replying to comments" });
    expect(model.plans).toBe(before + 2);
    expect(make.steps.some((s) => s.tool === "reply_to_comments")).toBe(false);
    modelOff();
  });

  test("a stop ask never becomes a reply step, whatever the model plans", async () => {
    const f = await fixture();
    const base = { ownerId: f.user.id, actorId: f.user.id, scope: null, tz: "UTC", now: new Date(), mediaIds: [], accountIds: [], settings: DEFAULT_SETTINGS, runId: "r1451-stop" };
    const before = model.plans;
    model.plan = { steps: [{ key: "reply", tool: "reply_to_comments", title: "Reply to new comments", input: {}, dependsOn: [] }], questions: [] };
    const stop = await planner.planRun({ ...base, instruction: "stop replying to comments" });
    expect(model.plans).toBe(before + 1);
    expect([stop.source, stop.steps, stop.questions]).toEqual(["keywords", [], [STOP_HELP]]);
    model.plan = { steps: [{ key: "watch", tool: "monitor_comments", title: "Watch the comments", input: {}, dependsOn: [] }], questions: [] };
    const dont = await planner.planRun({ ...base, instruction: "don't reply to comments" });
    expect([dont.source, dont.steps, dont.questions]).toEqual(["keywords", [], [STOP_HELP]]);
    // The model down: the same pointer.
    model.plan = null;
    const off = await planner.planRun({ ...base, instruction: "Stop auto-replying to my comments" });
    expect([off.steps, off.questions]).toEqual([[], [STOP_HELP]]);
    // A model that says where the switch is, with no steps, is kept.
    model.plan = { steps: [], questions: ["Open Agent settings and switch off Draft comment replies."] };
    const told = await planner.planRun({ ...base, instruction: "stop replying to comments" });
    expect([told.source, told.steps, told.questions]).toEqual(["model", [], ["Open Agent settings and switch off Draft comment replies."]]);
    modelOff();
  });
});

describe("R1451 reply_to_comments", () => {
  test("suggest: reads the newest post's comments, drafts, sends nothing, says why, and keeps other people's words out", async () => {
    const f = await fixture();
    modelOn();
    const { r, o, logs } = await reply(f.user.id);
    expect(r.outcome).toBe("ok");
    expect([o.postId, o.targets, o.platforms, o.replyMode]).toEqual([f.post.id, 1, ["instagram"], "suggest"]);
    expect(o.looked).toBeGreaterThanOrEqual(2);
    expect([o.added, o.practice, o.sent, o.awaiting]).toEqual([o.looked, o.looked, 0, 0]);
    expect(o.drafted).toBeGreaterThan(0);
    expect(o.drafted + o.escalated + o.left + o.spam).toBe(o.looked);
    expect(r.message).toContain(`Looked at ${o.looked} comments on your newest post on Instagram`);
    expect(r.message).toContain("drafted in your inbox");
    expect(r.message).toContain("Nothing was sent: automation is set to suggest replies only, so send them from your inbox.");
    expect(r.message).toContain("These are practice comments");
    const rows = await items(f.user.id);
    expect(rows.length).toBe(o.looked);
    expect(rows.every((x) => x.threadRef === f.target.id && x.kind === "comment" && x.platformReplyId === null)).toBe(true);
    expect(rows.filter((x) => x.status === "drafted").length).toBe(o.drafted);
    expect(rows.some((x) => x.status === "replied" || x.status === "awaiting_approval")).toBe(false);
    expect(await sentEvents(f.user.id)).toBe(0);
    expect(await db.agentApproval.count({ where: { ownerId: f.user.id, kind: "comment_reply" } })).toBe(0);
    expect(logs.map((l) => l.type)).toEqual(["comments_replied"]);
    // Other people's words stay in the encrypted inbox: not in the step's result, its log line or any event.
    const read = await community.readTargetComments(f.user.id, f.target.id, null);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const events = await db.agentEvent.findMany({ where: { ownerId: f.user.id } });
    const shown = JSON.stringify([r, logs, events]);
    for (const c of read.comments) {
      expect(shown).not.toContain(c.text);
      if (c.author) expect(shown).not.toContain(c.author);
    }
    expect(shown).not.toContain(REPLY.text);

    // Asking again: what was left gets its draft, nothing is read twice, and then there is nothing new.
    let last = { r, o };
    for (let i = 0; i < 4 && last.o.looked > 0; i++) {
      const left = last.o.left;
      last = await reply(f.user.id);
      expect([last.o.added, last.o.looked, last.o.sent]).toEqual([0, left, 0]);
    }
    expect(last.r.outcome).toBe("ok");
    expect(last.o.looked).toBe(0);
    expect(last.r.message).toStartWith("No new comments on your newest post on Instagram.");
    expect(last.r.message).toContain("still wait for you in the inbox");
    const after = await items(f.user.id);
    expect(after.length).toBe(rows.length);
    expect(last.o.open).toBe(after.filter((x) => ["drafted", "awaiting_approval", "escalated"].includes(x.status)).length);
    expect(after.every((x) => x.status !== "new")).toBe(true);
    modelOff();
  });

  test("a comment an earlier pass could not draft gets another go when the creator asks", async () => {
    const f = await fixture();
    modelOff();
    const first = await reply(f.user.id);
    expect(first.r.outcome).toBe("ok");
    expect(first.o.drafted + first.o.escalated + first.o.left + first.o.spam).toBe(first.o.looked);
    // No model and no ready-made reply: it says so instead of "left alone".
    if (first.o.left) expect(first.r.message).toContain(`${first.o.left} with no draft yet`);
    if (first.o.left) expect(first.r.message).toMatch(/Ask again/);
    modelOn();
    const second = await reply(f.user.id);
    expect([second.o.added, second.o.looked]).toEqual([0, first.o.left]);
    if (first.o.left) expect(second.o.drafted).toBeGreaterThan(0);
    // The plain read does not redo them: that is what reply_to_comments is for.
    const before = (await items(f.user.id)).map((x) => [x.id, x.status, x.updatedAt.getTime()]);
    const { ctx } = ctxFor(f.user.id);
    await tool("retrieve_comments").run(ctx, {});
    expect((await items(f.user.id)).map((x) => [x.id, x.status, x.updatedAt.getTime()])).toEqual(before);
    modelOff();
  });

  test("approval: every drafted reply waits for the creator, nothing is sent", async () => {
    const f = await fixture();
    modelOn();
    const { r, o } = await reply(f.user.id, { replyMode: "approval" });
    expect(r.outcome).toBe("ok");
    expect(o.sent).toBe(0);
    expect(o.awaiting).toBeGreaterThan(0);
    expect(o.awaiting + o.drafted + o.escalated + o.left + o.spam).toBe(o.looked);
    expect(r.message).toContain("waiting for your approval");
    expect(r.message).toContain("Nothing was sent: each reply waits for your approval.");
    const pending = await db.agentApproval.findMany({ where: { ownerId: f.user.id, kind: "comment_reply", status: "pending" } });
    expect(pending.length).toBe(o.awaiting);
    const waiting = (await items(f.user.id)).filter((x) => x.status === "awaiting_approval");
    expect(waiting.map((x) => x.approvalId).sort()).toEqual(pending.map((a) => a.id).sort());
    expect(pending.every((a) => a.accountId === f.acct.id && a.platform === "instagram")).toBe(true);
    expect(await sentEvents(f.user.id)).toBe(0);
    modelOff();
  });

  test("autopilot: only what the gates allow goes out, the rest waits, and the counts match the inbox", async () => {
    const f = await fixture({ plan: { agentReplies: 10 } });
    modelOn();
    const { r, o } = await reply(f.user.id, { replyMode: "autopilot" });
    expect(r.outcome).toBe("ok");
    const rows = await items(f.user.id);
    const unsent = rows.filter((x) => x.status === "failed").length;
    expect(o.sent + o.awaiting + o.drafted + o.escalated + o.left + o.spam + unsent).toBe(o.looked);
    expect(rows.filter((x) => x.status === "replied").length).toBe(o.sent);
    expect(await sentEvents(f.user.id)).toBe(o.sent);
    // Practice replies never use up the plan's replies.
    expect(await db.featureUse.count({ where: { userId: f.user.id, feature: { in: ["reply", "agent_reply"] } } })).toBe(0);
    if (o.sent) expect(r.message).toContain(`${o.sent} answered`);
    else expect(r.message).toContain("Nothing was sent on its own");
    expect(r.message).not.toContain("suggest replies only");
    modelOff();
  });

  test("autopilot on a real account: the thank-you is answered once, the question waits, and asking again sends nothing more", async () => {
    const f = await realFixture({ plan: { agentReplies: 10, replyLimit: 5 } });
    const calls = fakeInstagram(f.comments);
    modelOn();
    const { r, o } = await reply(f.user.id, { replyMode: "autopilot" });
    expect(r.outcome).toBe("ok");
    expect([o.looked, o.added, o.sent, o.awaiting, o.drafted, o.left, o.practice]).toEqual([2, 2, 1, 1, 0, 0, 0]);
    expect(r.message).toBe("Looked at 2 comments on your newest post on Instagram: 1 answered and 1 reply waiting for your approval.");
    expect(calls.replies).toHaveLength(1);
    expect(calls.replies[0]).toContain(`/${f.comments[0].id}/replies`);
    const rows = await items(f.user.id);
    expect(rows.map((x) => [x.itemId, x.status]).sort()).toEqual([
      [f.comments[1].id, "awaiting_approval"],
      [f.comments[0].id, "replied"],
    ]);
    expect(rows.find((x) => x.status === "replied")?.platformReplyId).toBe("reply-1");
    expect(await sentEvents(f.user.id)).toBe(1);
    expect(await db.featureUse.count({ where: { userId: f.user.id, feature: { in: ["reply", "agent_reply"] } } })).toBeGreaterThan(0);
    expect(await db.agentApproval.count({ where: { ownerId: f.user.id, kind: "comment_reply", status: "pending" } })).toBe(1);
    expect(JSON.stringify([r, await db.agentEvent.findMany({ where: { ownerId: f.user.id } })])).not.toMatch(/What mic|Thank you so much|"ana"|"bo"/);

    const again = await reply(f.user.id, { replyMode: "autopilot" });
    expect([again.r.outcome, again.o.looked, again.o.sent, again.o.open]).toEqual(["ok", 0, 0, 1]);
    expect(again.r.message).toBe("No new comments on your newest post on Instagram. 1 earlier comment still waits for you in the inbox.");
    expect(calls.replies).toHaveLength(1);
    expect(await sentEvents(f.user.id)).toBe(1);
    modelOff();
  });

  test("suggest on a real account posts nothing to the platform", async () => {
    const f = await realFixture();
    const calls = fakeInstagram(f.comments);
    modelOn();
    const { r, o } = await reply(f.user.id);
    expect([r.outcome, o.looked, o.drafted, o.sent, o.practice]).toEqual(["ok", 2, 2, 0, 0]);
    expect(r.message).toBe("Looked at 2 comments on your newest post on Instagram: 2 replies drafted in your inbox. Nothing was sent: automation is set to suggest replies only, so send them from your inbox.");
    expect(calls.reads).toBe(1);
    expect(calls.replies).toHaveLength(0);
    modelOff();
  });

  test("autopilot without the plan's automatic replies sends nothing", async () => {
    const f = await fixture();
    modelOn();
    const { r, o } = await reply(f.user.id, { replyMode: "autopilot" });
    expect(r.outcome).toBe("ok");
    expect(o.sent).toBe(0);
    expect(await sentEvents(f.user.id)).toBe(0);
    expect((await items(f.user.id)).some((x) => x.status === "replied")).toBe(false);
    modelOff();
  });
});

describe("R1451 the agent settings decide which accounts", () => {
  test("an account or platform the settings leave out is not read, and the step says so", async () => {
    const f = await fixture();
    modelOn();
    const off = { ...DEFAULT_PERMISSIONS, accounts: ["someone-else"] };
    const byAccount = await reply(f.user.id, { permissions: off });
    expect(byAccount.r.outcome).toBe("permission_required");
    expect(byAccount.r.message).toContain("agent settings");
    const byPlatform = await reply(f.user.id, { permissions: { ...DEFAULT_PERMISSIONS, platforms: ["youtube"] } });
    expect(byPlatform.r.outcome).toBe("permission_required");
    // The read itself refuses, so monitoring, the inbox's "Check now" and a plan that names the target stop too.
    const read = await community.readTargetComments(f.user.id, f.target.id, null, Date.now(), off);
    expect(read.ok).toBe(false);
    if (!read.ok) expect([read.outcome, read.message]).toEqual(["permission_required", ACCOUNT_OFF]);
    const named = await tool("retrieve_comments").run(ctxFor(f.user.id, { permissions: off }).ctx, { targetIds: [f.target.id] });
    expect(JSON.stringify(named)).not.toContain("isn't one of yours");
    expect(await community.recentTargets(f.user.id, null, 10, off)).toEqual([]);
    expect(await community.recentTargets(f.user.id, null, 10, null)).toEqual([f.target.id]);
    expect((await items(f.user.id)).length).toBe(0);
    // Listing the account lets it through.
    const on = await reply(f.user.id, { permissions: { ...DEFAULT_PERMISSIONS, accounts: [f.acct.id], platforms: ["instagram"] } });
    expect(on.r.outcome).toBe("ok");
    expect(on.o.looked).toBeGreaterThan(0);
    modelOff();
  });

  test("the one-message tools leave a message alone when its account is out of the settings", async () => {
    const f = await fixture();
    modelOn();
    expect((await reply(f.user.id)).o.drafted).toBeGreaterThan(0);
    const [item] = await items(f.user.id);
    const off = ctxFor(f.user.id, { permissions: { ...DEFAULT_PERMISSIONS, accounts: ["someone-else"] } }).ctx;
    const otherPlatform = ctxFor(f.user.id, { permissions: { ...DEFAULT_PERMISSIONS, platforms: ["youtube"] } }).ctx;
    const before = await db.agentInboxItem.findUniqueOrThrow({ where: { id: item.id } });
    for (const name of ["classify_message", "retrieve_conversation_context", "generate_reply", "validate_reply", "send_approved_reply", "escalate_conversation"]) {
      for (const c of [off, otherPlatform]) {
        const r = await tool(name).run(c, { inboxItemId: item.id });
        expect([name, r.outcome, r.message]).toEqual([name, "permission_required", ACCOUNT_OFF]);
      }
    }
    // Nothing about the message changed, and nothing went out.
    expect(await db.agentInboxItem.findUniqueOrThrow({ where: { id: item.id } })).toEqual(before);
    expect(await sentEvents(f.user.id)).toBe(0);
    // With the account in the settings the same tool works as before.
    const ok = await tool("classify_message").run(ctxFor(f.user.id).ctx, { inboxItemId: item.id });
    expect(ok.outcome).toBe("ok");
    modelOff();
  });

  test("comment replies switched off, a member outside the account's scope, and no post yet", async () => {
    const f = await fixture();
    const off = await reply(f.user.id, { permissions: { ...DEFAULT_PERMISSIONS, commentReplies: false } });
    expect(off.r.outcome).toBe("permission_required");
    expect(off.r.message).toContain("switched off");
    const outside = await reply(f.user.id, {}, {}, ["someone-else"]);
    expect(outside.r.outcome).toBe("failed");
    expect(outside.r.message).toContain("no post published through Outlly");
    expect((await items(f.user.id)).length).toBe(0);
    const nobody = await person();
    const none = await reply(nobody.user.id);
    expect(none.r.outcome).toBe("failed");
    expect(none.r.message).toBe("There is no post published through Outlly on Instagram, YouTube, X or Threads yet, so there are no comments to answer.");
    const named = await reply(nobody.user.id, {}, { platforms: ["youtube"] });
    expect(named.r.message).toContain("on YouTube yet");
  });

  test("a post id that is not the creator's says so in plain words, never 'isn't one of yours'", async () => {
    const a = await fixture();
    const b = await fixture();
    for (const [owner, target] of [[a.user.id, "no-such-target"], [b.user.id, a.target.id]] as const) {
      const read = await community.readTargetComments(owner, target, null);
      expect(read.ok).toBe(false);
      if (!read.ok) expect([read.outcome, read.message]).toEqual(["failed", community.POST_NOT_FOUND]);
    }
    expect(community.POST_NOT_FOUND).not.toContain("isn't one of yours");
    expect(community.POST_NOT_FOUND).toContain("newest post");
  });
});

describe("R1451 which post is the last one", () => {
  test("the newest published post, all its platforms; a named platform picks that platform's newest; a removed one is skipped", async () => {
    const f = await fixture();
    await db.postTarget.update({ where: { id: f.target.id }, data: { publishedAt: new Date(Date.now() - 5 * HOUR) } });
    const yt = await account(f.user.id, "youtube", f.stamp);
    const onYoutube = await publish(f, yt.id, "youtube", "yt", new Date(Date.now() - 3 * HOUR));
    const newest = await publish(f, f.acct.id, "instagram", "b", new Date(Date.now() - HOUR));

    const last = await community.lastPostTargets(f.user.id, null, DEFAULT_PERMISSIONS, null);
    expect(last).toEqual({ postId: newest.post.id, targetIds: [newest.target.id], platforms: ["instagram"], targets: [{ id: newest.target.id, platform: "instagram" }], limited: false });
    expect((await community.lastPostTargets(f.user.id, null, DEFAULT_PERMISSIONS, ["youtube"])).postId).toBe(onYoutube.post.id);
    expect(await community.lastPostTargets(f.user.id, null, { accounts: ["someone-else"], platforms: [] }, null)).toEqual({ postId: null, targetIds: [], platforms: [], targets: [], limited: true });
    expect((await community.lastPostTargets(f.user.id, ["someone-else"], DEFAULT_PERMISSIONS, null)).limited).toBe(false);

    const first = await reply(f.user.id);
    expect(first.r.outcome).toBe("ok");
    expect(first.o.postId).toBe(newest.post.id);
    expect((await items(f.user.id)).every((x) => x.threadRef === newest.target.id)).toBe(true);

    const named = await reply(f.user.id, {}, { platforms: ["youtube"] });
    expect([named.o.postId, named.o.platforms]).toEqual([onYoutube.post.id, ["youtube"]]);
    expect(named.r.message).toContain("your newest post on YouTube");

    // The same post on two platforms: both are read in the one step.
    const both = await publish(f, f.acct.id, "instagram", "c", new Date());
    const sibling = await db.postTarget.create({ data: { postId: both.post.id, platform: "youtube", socialAccountId: yt.id, platformStatus: "published", platformPostId: `media-${f.stamp}-c-yt`, practice: true, publishedAt: new Date() } });
    const two = await reply(f.user.id);
    expect([two.o.postId, two.o.targets, [...two.o.platforms].sort()]).toEqual([both.post.id, 2, ["instagram", "youtube"]]);
    expect(two.r.message).toMatch(/your newest post on (Instagram and YouTube|YouTube and Instagram)/);
    const refs = new Set((await items(f.user.id)).map((x) => x.threadRef));
    expect(refs.has(both.target.id) && refs.has(sibling.id) && !refs.has(f.target.id)).toBe(true);

    // Taken down on the platform: the step moves to the newest post that is still up.
    await db.postTarget.updateMany({ where: { postId: both.post.id }, data: { removedAt: new Date() } });
    expect((await community.lastPostTargets(f.user.id, null, DEFAULT_PERMISSIONS, null)).postId).toBe(newest.post.id);
  });
});

describe("R1451 end to end", () => {
  test("the creator's own words finish as one done step with drafts in the inbox", async () => {
    const f = await fixture({ plan: {} });
    modelOn();
    model.plan = OLD_PLAN;
    const before = model.plans;
    const { runId } = await engine.createRun({ ownerId: f.user.id, actorId: f.user.id, scope: null, role: "owner", clientKey: `r1451-${f.stamp}`, instruction: "Draft replies to new comments on my last post", mediaIds: [], accountIds: [] });
    const res = await engine.advanceRun(f.user.id, runId, { budgetMs: 30_000 });
    expect(model.plans).toBe(before);
    expect(res.status).toBe("completed");
    const view = await engine.runView(f.user.id, runId);
    expect(view.steps.map((s) => [s.tool, s.status, s.outcome])).toEqual([["reply_to_comments", "done", "ok"]]);
    expect(view.steps[0].message).toContain("on your newest post on Instagram");
    expect(view.steps[0].message).toContain("Nothing was sent: automation is set to suggest replies only");
    expect(JSON.stringify(view)).not.toContain("isn't one of yours");
    const rows = await items(f.user.id);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.some((x) => x.status === "drafted")).toBe(true);
    expect(rows.every((x) => x.runId === runId && x.platformReplyId === null)).toBe(true);
    expect(await sentEvents(f.user.id)).toBe(0);
    modelOff();
  }, 60_000);

  test("'stop replying to comments' runs nothing: the task waits with the pointer to the switch", async () => {
    const f = await fixture({ plan: {} });
    modelOn();
    model.plan = { steps: [{ key: "reply", tool: "reply_to_comments", title: "Reply to new comments", input: {}, dependsOn: [] }], questions: [] };
    const { runId } = await engine.createRun({ ownerId: f.user.id, actorId: f.user.id, scope: null, role: "owner", clientKey: `r1451-stop-${f.stamp}`, instruction: "stop replying to comments", mediaIds: [], accountIds: [] });
    await engine.advanceRun(f.user.id, runId, { budgetMs: 30_000 });
    const view = await engine.runView(f.user.id, runId);
    expect([view.status, view.question, view.steps]).toEqual(["awaiting_info", STOP_HELP, []]);
    expect(await items(f.user.id)).toEqual([]);
    expect(await sentEvents(f.user.id)).toBe(0);
    modelOff();
  }, 60_000);
});
