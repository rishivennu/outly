/*
 * R1450: the public Outlly Agent page (/features/agent).
 *
 * /agent itself is the signed-in Agent workspace, so the public showcase lives beside the other feature pages.
 * Every word the page says and every piece of sample data in its guided demo is here, as plain data plus one pure
 * state machine. Nothing in this file imports a client, a route or the database, so the demo cannot reach a real
 * account: "approve" only moves a number in the visitor's own tab.
 *
 * Honesty rules (docs/agent/CAPABILITIES.md, LIMITATIONS.md, SAFETY.md are the ground truth):
 * - Publishing always waits for the creator's approval. Automatic replies exist only for low-risk messages the
 *   creator switched on.
 * - Comment replies: Instagram, YouTube, X, Threads. Inbox replies: Instagram and Facebook Messenger, inside Meta's
 *   24 hour window. Facebook comments are not supported, and the demo says so instead of pretending.
 * - Learning that changes plans on its own and an agency-wide view are not built; the page marks them as planned.
 * - No plan prices or allowances here: /pricing reads those live.
 * - Sample people, posts and numbers are invented and labelled as examples wherever they show.
 */

export const AGENT_PAGE = {
  path: "/features/agent",
  /** Where the real, signed-in agent lives. */
  app: "/agent",
  title: "Outlly Agent: Your AI Social Media Workflow Agent",
  description:
    "Meet Outlly Agent, your AI-powered social media workflow companion. Prepare content, adapt posts, manage engagement and coordinate your publishing workflow from one place.",
  name: "Outlly Agent",
  card: "One instruction. Your whole workflow, handled.",
  note: "What Outlly Agent does from one instruction, what always waits for your approval, and a guided demo with sample data",
  updated: "2026-12-10",
  keywords: ["Outlly Agent", "AI social media agent", "social media workflow agent", "AI caption generator", "comment reply assistant", "content approval workflow"],
} as const;

export const HERO = {
  eyebrow: "Your personal content operations agent",
  lead: "One instruction.",
  rest: "Your entire content workflow,",
  accent: "handled.",
  body: "Upload your content, tell Outlly Agent what you want to achieve, and let it coordinate your social media workflow, from content preparation to publishing, engagement and insights.",
  primary: "Meet Your Agent",
  primaryIn: "Open your Agent",
  secondary: "See How It Works",
  message: "One instruction. One intelligent agent. Your entire content workflow in motion.",
} as const;

/** The in-page section bar. Ids are the sections' own ids. */
export const SECTIONS = [
  { id: "demo", label: "Live demo" },
  { id: "engagement", label: "Engagement" },
  { id: "control", label: "Control" },
  { id: "memory", label: "Memory" },
  { id: "workflow", label: "Workflow" },
  { id: "examples", label: "Examples" },
] as const;

/* ------------------------------------------------------------------ the guided demo */

export type DemoPlatform = "instagram" | "youtube" | "facebook";
export const DEMO_PLATFORMS: readonly { id: DemoPlatform; label: string; format: string }[] = [
  { id: "instagram", label: "Instagram", format: "Instagram Reel" },
  { id: "youtube", label: "YouTube", format: "YouTube Short" },
  { id: "facebook", label: "Facebook", format: "Facebook Reel" },
];

export type StepStatus = "waiting" | "progress" | "done" | "attention" | "approval" | "skipped";
export const STATUS_LABEL: Record<StepStatus, string> = {
  waiting: "Waiting",
  progress: "In progress",
  done: "Completed",
  attention: "Needs your attention",
  approval: "Awaiting approval",
  skipped: "Skipped",
};

export type StepId = "understand" | "analyse" | "topic" | "captions" | "instagram" | "youtube" | "facebook" | "rules" | "approval" | "schedule" | "monitor" | "engage";

/** The twelve things the agent does, in the order it does them. `done` is the line shown once the step finishes. */
export const DEMO_STEPS: readonly { id: StepId; label: string; done: string; platform?: DemoPlatform }[] = [
  { id: "understand", label: "Understanding your instruction", done: "One instruction, split into separate jobs" },
  { id: "analyse", label: "Analysing the uploaded video", done: "Vertical video, key frames read in your browser" },
  { id: "topic", label: "Identifying the topic and key moments", done: "Topic found, three moments worth showing" },
  { id: "captions", label: "Generating platform-specific captions", done: "A caption, hook and hashtags for each platform" },
  { id: "instagram", label: "Preparing Instagram content", done: "Reel ready for your review", platform: "instagram" },
  { id: "youtube", label: "Preparing YouTube content", done: "Short ready for your review", platform: "youtube" },
  { id: "facebook", label: "Preparing Facebook content", done: "Reel ready for your review", platform: "facebook" },
  { id: "rules", label: "Checking publishing requirements", done: "Length, format and caption limits pass" },
  { id: "approval", label: "Waiting for your approval", done: "Approved by you" },
  { id: "schedule", label: "Scheduling approved content", done: "Scheduled for tomorrow, 9:00 AM (demo)" },
  { id: "monitor", label: "Monitoring engagement", done: "First check done, more checks follow" },
  { id: "engage", label: "Reviewing comments and inbox messages", done: "Replies drafted, some items left for you" },
];

export type ScenarioId = "main" | "creator" | "business" | "agency";
export type ThumbId = "desk" | "product" | "client";

export type Scenario = {
  id: ScenarioId;
  /** Who is speaking, shown above the instruction. */
  who: string;
  instruction: string;
  file: string;
  length: string;
  thumb: ThumbId;
  /** The steps this instruction asks for, in order. Always includes "approval". */
  steps: readonly StepId[];
  /** What the last step found. Shown when the run ends. */
  outcome: string;
  /** An honest limit that belongs to this instruction, if any. */
  limit?: string;
};

const ALL: readonly StepId[] = DEMO_STEPS.map((s) => s.id);
const TO_SCHEDULE: readonly StepId[] = ALL.slice(0, 10);

export const SCENARIOS: Record<ScenarioId, Scenario> = {
  main: {
    id: "main",
    who: "Creator",
    instruction:
      "Prepare this video for Instagram, YouTube and Facebook. Create suitable captions, schedule it for tomorrow, and monitor the engagement. Also help me manage the comments and inbox.",
    file: "desk-reset.mp4",
    length: "0:38",
    thumb: "desk",
    steps: ALL,
    outcome: "3 replies drafted for you to approve. 1 collaboration request is waiting for you. Outlly cannot reply to Facebook comments yet, so those stay with you.",
  },
  creator: {
    id: "creator",
    who: "The Creator",
    instruction: "Turn my uploaded video into platform-ready content and prepare it for publishing.",
    file: "desk-reset.mp4",
    length: "0:38",
    thumb: "desk",
    steps: TO_SCHEDULE,
    outcome: "Three posts are on your calendar for tomorrow, 9:00 AM (demo).",
  },
  business: {
    id: "business",
    who: "The Small Business",
    instruction: "Prepare this product video, create captions and help me respond to customer enquiries.",
    file: "pour-over-set.mp4",
    length: "0:27",
    thumb: "product",
    steps: ALL,
    outcome: "2 enquiry replies drafted for you to approve. 1 complaint is waiting for you: the agent never answers complaints on its own.",
  },
  agency: {
    id: "agency",
    who: "The Agency",
    instruction: "Prepare content for my connected client accounts and show me which items need approval.",
    file: "bloom-spring-launch.mp4",
    length: "0:31",
    thumb: "client",
    steps: TO_SCHEDULE,
    outcome: "Three posts for this client are scheduled for tomorrow, 9:00 AM (demo).",
    limit: "Today the agent works inside one workspace at a time. A single view across every client is planned, not built.",
  },
};

export type Preview = { title?: string; caption: string; hashtags: readonly string[] };

/** Sample output. Real captions are written from the creator's own video. */
export const PREVIEWS: Record<ThumbId, Record<DemoPlatform, Preview>> = {
  desk: {
    instagram: { caption: "My 5-minute desk reset that makes Monday feel lighter. Save this for your next slow morning.", hashtags: ["#deskreset", "#workfromhome", "#productivity", "#reels"] },
    youtube: { title: "5-minute desk reset (before and after)", caption: "A quick desk reset you can copy today. Every item is listed in the pinned comment.", hashtags: ["#Shorts", "#DeskSetup", "#Productivity"] },
    facebook: { caption: "Five minutes, one tidy desk. What is the first thing you would change about yours?", hashtags: ["#DeskSetup", "#WorkFromHome"] },
  },
  product: {
    instagram: { caption: "Slow mornings start here. Our pour-over set is back in stock, in three glazes.", hashtags: ["#pourover", "#coffeelovers", "#handmade", "#smallbusiness"] },
    youtube: { title: "Pour-over set: what is in the box", caption: "Everything that comes with the set and how to brew your first cup.", hashtags: ["#Shorts", "#Coffee", "#PourOver"] },
    facebook: { caption: "Back in stock: the pour-over set you kept asking about. Which glaze would you pick?", hashtags: ["#PourOver", "#ShopSmall"] },
  },
  client: {
    instagram: { caption: "Spring at Bloom Florals starts Saturday. First look at the new arrangements.", hashtags: ["#bloomflorals", "#springflowers", "#florist"] },
    youtube: { title: "Bloom Florals spring launch: first look", caption: "A short walk through the spring collection before the doors open on Saturday.", hashtags: ["#Shorts", "#Florist", "#Spring"] },
    facebook: { caption: "Our spring collection arrives this Saturday. Drop by the shop and say hello.", hashtags: ["#BloomFlorals", "#Spring"] },
  },
};

export type Decision = "approved" | "rejected" | "later" | null;
export type DemoState = {
  scenario: ScenarioId;
  started: boolean;
  /** Steps finished so far. The step at this index is the one in hand. */
  cursor: number;
  decision: Decision;
};
export type DemoEvent =
  | { type: "send" }
  | { type: "tick" }
  | { type: "skip" }
  | { type: "approve" }
  | { type: "reject" }
  | { type: "later" }
  | { type: "reset" }
  | { type: "scenario"; id: ScenarioId; start?: boolean };

export const initialDemo = (scenario: ScenarioId = "main"): DemoState => ({ scenario, started: false, cursor: 0, decision: null });

export const stepsOf = (s: Pick<DemoState, "scenario">) => SCENARIOS[s.scenario].steps;
export const gateOf = (s: Pick<DemoState, "scenario">) => stepsOf(s).indexOf("approval");
export const atGate = (s: DemoState) => s.started && s.cursor === gateOf(s);
export const finished = (s: DemoState) => s.started && s.decision === "approved" && s.cursor >= stepsOf(s).length;
/** True while the agent is working on its own: before the approval step, and after an approval until the end. */
export const running = (s: DemoState) => s.started && (s.cursor < gateOf(s) || (s.decision === "approved" && s.cursor < stepsOf(s).length));

/** The whole demo. Pure: the same state and event always give the same next state, and nothing leaves the page. */
export function demoReducer(s: DemoState, e: DemoEvent): DemoState {
  const gate = gateOf(s);
  switch (e.type) {
    case "send":
      return s.started ? s : { ...s, started: true, cursor: 0, decision: null };
    case "tick":
      return running(s) ? { ...s, cursor: s.cursor + 1 } : s;
    case "skip":
      return s.cursor < gate ? { ...s, started: true, cursor: gate, decision: null } : s;
    case "approve":
      // Only at the approval step, or after "schedule later" / a rejection the visitor changed their mind about.
      return atGate(s) && s.decision !== "approved" ? { ...s, decision: "approved", cursor: gate + 1 } : s;
    case "reject":
      return atGate(s) ? { ...s, decision: "rejected" } : s;
    case "later":
      return atGate(s) ? { ...s, decision: "later" } : s;
    case "reset":
      return initialDemo(s.scenario);
    case "scenario":
      return { ...initialDemo(e.id), started: !!e.start };
  }
}

/** One step's status, from the state alone. */
export function statusOf(s: DemoState, index: number): StepStatus {
  const steps = stepsOf(s);
  const gate = gateOf(s);
  if (!s.started) return "waiting";
  if (index < gate) return index < s.cursor ? "done" : index === s.cursor ? "progress" : "waiting";
  if (s.cursor < gate) return "waiting";
  if (index === gate) return s.decision === "approved" || s.decision === "later" ? "done" : s.decision === "rejected" ? "attention" : "approval";
  // After the gate.
  if (s.decision === "rejected") return "skipped";
  if (s.decision !== "approved") return "waiting";
  if (index < s.cursor) return steps[index] === "engage" ? "attention" : "done";
  return index === s.cursor ? "progress" : "waiting";
}

/** The line under a step's name. */
export function detailOf(s: DemoState, index: number): string {
  const id = stepsOf(s)[index];
  const st = statusOf(s, index);
  const step = DEMO_STEPS.find((d) => d.id === id)!;
  if (id === "approval") {
    if (s.decision === "rejected") return "You rejected this version. Nothing was scheduled.";
    if (s.decision === "later") return "Approved, with no time set";
    return st === "approval" ? "The agent stops here. Nothing is scheduled until you decide." : st === "done" ? step.done : "The agent always asks before anything is scheduled";
  }
  if (id === "schedule" && s.decision === "later") return "Saved as drafts. Nothing is scheduled until you pick a time.";
  if (id === "engage" && st === "attention") return SCENARIOS[s.scenario].outcome;
  if (st === "skipped") return "Not run, because you rejected the content";
  if (st === "done") return step.done;
  if (st === "progress") return "Working on it";
  return "Queued";
}

/** 0 to 100: how far the run is. */
export function progressOf(s: DemoState): number {
  if (!s.started) return 0;
  const n = stepsOf(s).length;
  const doneSteps = s.decision === "later" ? gateOf(s) + 1 : Math.min(s.cursor, n);
  return Math.round((doneSteps / n) * 100);
}

export type PublishState = "none" | "preparing" | "ready" | "scheduled" | "rejected" | "draft";
export const PUBLISH_LABEL: Record<PublishState, string> = {
  none: "Not prepared yet",
  preparing: "Preparing",
  ready: "Ready for your review",
  scheduled: "Scheduled for tomorrow, 9:00 AM (demo)",
  rejected: "Not scheduled",
  draft: "Saved as a draft, no time set",
};

/** What a platform's preview says about publishing. "scheduled" is the furthest it goes: the demo never publishes. */
export function publishOf(s: DemoState, platform: DemoPlatform): PublishState {
  const at = stepsOf(s).indexOf(platform);
  if (!s.started || at < 0 || s.cursor < at) return "none";
  if (s.cursor === at) return "preparing";
  if (s.decision === "rejected") return "rejected";
  if (s.decision === "later") return "draft";
  if (s.decision === "approved" && s.cursor > stepsOf(s).indexOf("schedule")) return "scheduled";
  return "ready";
}

/** The hero's small workspace: five jobs that tick over once. */
export const HERO_TASKS = ["Read the video", "Write captions for each platform", "Adapt for three platforms", "Check publishing rules", "Ask for your approval"] as const;

/* ------------------------------------------------------------------ engagement */

export const ENGAGEMENT = {
  title: "Your audience is talking. Your agent is listening.",
  body: "The agent reads what comes in, sorts it, drafts the replies it is sure about and hands you the ones it is not. You approve what goes out.",
  post: "5-minute desk reset",
  commentsNote: "Sample comments. In Outlly, comment replies work on Instagram, YouTube, X and Threads today.",
  inboxNote: "Sample messages. In Outlly, inbox replies work on Instagram and Facebook Messenger, inside the 24 hour reply window those platforms set.",
  priorityNote: "The agent does not answer these. It tells you why each one needs you.",
} as const;

export type Tone = "Helpful" | "Friendly" | "Warm" | "Informative";
export type DemoComment = { id: string; author: string; text: string; reply: string; tone: Tone };
export const COMMENTS: readonly DemoComment[] = [
  { id: "c1", author: "Maya R.", text: "Where can I find this product?", reply: "Thanks for asking! The desk lamp is linked in my bio, under Desk setup.", tone: "Helpful" },
  { id: "c2", author: "Dev K.", text: "Can you make a part 2?", reply: "Love that idea. A part 2 on cable management is on my list.", tone: "Friendly" },
  { id: "c3", author: "Sara L.", text: "This was really helpful!", reply: "So glad it helped. Thanks for watching!", tone: "Warm" },
  { id: "c4", author: "Tom A.", text: "What camera do you use?", reply: "This one was filmed on a Sony ZV-E10 with the kit lens.", tone: "Informative" },
];

export type InboxKind = "Sales enquiry" | "Collaboration" | "General question" | "Complaint" | "Urgent question";
export type DemoMessage = {
  id: string;
  from: string;
  kind: InboxKind;
  text: string;
  /** A draft the agent wrote, when it is allowed to write one. */
  draft?: string;
  /** Why the agent handed it to the creator instead. */
  flag?: string;
  /** The short line in the Priority tab. */
  priority?: string;
};
export const INBOX: readonly DemoMessage[] = [
  {
    id: "m1",
    from: "Priya N.",
    kind: "Sales enquiry",
    text: "Hi! How much is the desk organiser from your last video, and do you ship to Pune?",
    draft: "Hi Priya! The organiser is listed in my shop link with current prices and delivery areas. Tell me if you need help finding it.",
  },
  {
    id: "m2",
    from: "Northwind Co.",
    kind: "Collaboration",
    text: "We would love to sponsor a desk setup video next month. Can we talk about rates?",
    flag: "Collaboration and sponsorship offers always go to you. The agent does not negotiate or quote rates.",
    priority: "Collaboration opportunity",
  },
  {
    id: "m3",
    from: "Arjun S.",
    kind: "General question",
    text: "What time do you usually post new videos?",
    draft: "Hi Arjun! New videos usually go up on weekday mornings. Following the page is the easiest way to catch them.",
  },
  {
    id: "m4",
    from: "Lena M.",
    kind: "Complaint",
    text: "My order arrived damaged and nobody has replied to my email. I want a refund.",
    flag: "Complaints and refund requests always go to you. The agent prepares the context and stays out of the reply.",
    priority: "Customer complaint",
  },
  {
    id: "m5",
    from: "Karan V.",
    kind: "Urgent question",
    text: "Can I still change the delivery address? It ships today.",
    flag: "Time-sensitive, and the agent cannot see order details, so it will not guess an answer.",
    priority: "Urgent customer question",
  },
];
export const PRIORITY = INBOX.filter((m) => m.priority);

/* ------------------------------------------------------------------ autonomy */

export type Who = "agent" | "approval" | "you" | "rules";
export const WHO_LABEL: Record<Who, string> = { agent: "Agent does it", approval: "After you approve", you: "You do it", rules: "Only what your rules allow" };
export const AUTONOMY_ROWS = ["Analyse content", "Draft captions and replies", "Schedule and publish", "Send replies"] as const;

export type AutonomyLevel = {
  id: string;
  level: number;
  name: string;
  summary: string;
  points: readonly string[];
  /** One entry per AUTONOMY_ROWS row. */
  who: readonly [Who, Who, Who, Who];
  /** How this level maps to Outlly today. */
  today: string;
};
export const AUTONOMY: readonly AutonomyLevel[] = [
  {
    id: "assist",
    level: 1,
    name: "Assist",
    summary: "The agent thinks alongside you. Every action is yours.",
    points: ["Analyses content", "Suggests captions and replies", "You perform every action"],
    who: ["agent", "agent", "you", "you"],
    today: "This is how every agent starts in Outlly: it suggests, you act.",
  },
  {
    id: "prepare",
    level: 2,
    name: "Prepare",
    summary: "The agent gets everything ready and waits for you.",
    points: ["Generates platform adaptations", "Prepares schedules", "Drafts comment and inbox replies", "You approve actions"],
    who: ["agent", "agent", "approval", "approval"],
    today: "Drafts and schedules arrive as approval requests. One approval covers one exact action.",
  },
  {
    id: "execute",
    level: 3,
    name: "Execute with approval",
    summary: "The agent carries out the steps you approved, and nothing else.",
    points: ["Performs approved workflow steps", "Publishes only after confirmation", "Sends engagement replies only within configured permissions", "Escalates uncertain situations"],
    who: ["agent", "agent", "approval", "approval"],
    today: "Publishing always asks first. A changed caption or time needs a new approval.",
  },
  {
    id: "automation",
    level: 4,
    name: "Controlled automation",
    summary: "The agent handles routine work inside rules you set, and escalates the rest.",
    points: ["Runs explicitly authorized workflows", "Follows creator-defined rules", "Handles permitted routine actions", "Escalates sensitive, uncertain or high-risk situations"],
    who: ["agent", "agent", "approval", "rules"],
    today: "Today this means automatic replies to low-risk messages such as greetings, thanks and common questions, within daily limits. Publishing still asks first.",
  },
];
export const AUTONOMY_NOTES = [
  "What you can switch on depends on the platforms you connect, the permissions you grant and what Outlly supports today.",
  "Platform rules always apply. The agent cannot do anything a platform's API does not allow.",
  "Complaints, refunds, legal, medical and financial questions, personal data and collaboration offers always go to you.",
] as const;

/* ------------------------------------------------------------------ memory */

export const MEMORY = {
  title: "The more you create, the better your agent understands you.",
  body: "Your agent builds one profile for you, from the accounts you authorize and the feedback you give. Every creator has an independent profile, and yours is never mixed with anyone else's.",
  exampleTag: "Example",
  today: "Works today: the agent uses the brand facts you write for it and records how each post performed. On plans with voice memory, Outlly also matches the style of your recent captions.",
  planned: "In progress: learning that adjusts plans on its own. Until then, results shape suggestions you can accept or ignore.",
} as const;

export type Facet =
  | { id: string; label: string; kind: "text"; value: string }
  | { id: string; label: string; kind: "chips"; values: readonly string[] }
  | { id: string; label: string; kind: "bars"; values: readonly { name: string; pct: number }[] };

/** An example profile. None of it is read from a real account. */
export const FACETS: readonly Facet[] = [
  { id: "tone", label: "Preferred content tone", kind: "text", value: "Friendly, direct, a little playful" },
  { id: "interests", label: "Audience interests", kind: "chips", values: ["Desk setups", "Productivity", "Budget gear"] },
  { id: "formats", label: "Successful content formats", kind: "bars", values: [{ name: "Before and after", pct: 86 }, { name: "Short tutorials", pct: 72 }, { name: "Q and A", pct: 48 }] },
  { id: "posting", label: "Posting preferences", kind: "text", value: "Weekday mornings, three posts a week" },
  { id: "platforms", label: "Platform-specific performance", kind: "bars", values: [{ name: "Instagram", pct: 78 }, { name: "YouTube", pct: 64 }, { name: "Facebook", pct: 41 }] },
  { id: "hashtags", label: "Frequently used hashtags", kind: "chips", values: ["#deskreset", "#workfromhome", "#productivity"] },
];
export const MEMORY_COUNTS = { approved: 42, rejected: 9 } as const;
export const INSIGHTS: readonly { id: string; text: string; source: string }[] = [
  { id: "i1", text: "Your audience has responded better to curiosity-led hooks in your recent content.", source: "From recent post results" },
  { id: "i2", text: "Your Instagram audience engages more with shorter captions.", source: "From Instagram results" },
  { id: "i3", text: "You usually soften suggested replies before approving them.", source: "From your edits" },
];

/* ------------------------------------------------------------------ orchestration */

export type ModuleState = "today" | "approval" | "partial";
export const MODULE_STATE_LABEL: Record<ModuleState, string> = { today: "Works today", approval: "With your approval", partial: "Partly available" };
export type AgentModule = { id: string; name: string; text: string; state: ModuleState };
/** Eight modules, clockwise from the top left. The first four sit left of the agent, the rest to its right. */
export const MODULES: readonly AgentModule[] = [
  { id: "analysis", name: "Content Analysis", text: "Reads key frames from the video you upload, in your browser.", state: "today" },
  { id: "captions", name: "Caption Generation", text: "Writes a hook, caption and hashtags for each platform.", state: "today" },
  { id: "adapt", name: "Platform Adaptation", text: "Fits each post to the platform's length, format and limits.", state: "today" },
  { id: "publishing", name: "Publishing", text: "Schedules and publishes through Outlly, only after you approve.", state: "approval" },
  { id: "comments", name: "Comments", text: "Reads comments and drafts replies on Instagram, YouTube, X and Threads.", state: "partial" },
  { id: "inbox", name: "Inbox", text: "Sorts messages and drafts replies on Instagram and Facebook Messenger.", state: "partial" },
  { id: "analytics", name: "Analytics", text: "Records how each post performed so the next plan starts informed.", state: "today" },
  { id: "intelligence", name: "Personal Intelligence", text: "Uses the brand facts you give it today. Deeper learning from results is in progress.", state: "partial" },
];
export const ORCHESTRATION = {
  title: "One agent. Every part of the workflow.",
  body: "Outlly Agent is not a chat box. It plans the work, calls the parts of Outlly that already do each job, and brings the decisions back to you.",
  note: "Each module is an existing part of Outlly. How much the agent can do with it depends on the platform and on your permissions.",
} as const;

/* ------------------------------------------------------------------ use cases */

export const USE_CASES: readonly { id: Exclude<ScenarioId, "main">; flow: readonly string[]; tag?: string }[] = [
  { id: "creator", flow: ["Upload", "Captions", "Adapt", "Approve"] },
  { id: "business", flow: ["Product video", "Captions", "Approve", "Draft replies"] },
  { id: "agency", flow: ["Client video", "Prepare", "Approval queue", "You review"], tag: "One workspace at a time today" },
];

/* ------------------------------------------------------------------ straight answers */

export const AGENT_FAQ: readonly { id: string; q: string; a: string }[] = [
  {
    id: "asks-first",
    q: "Will Outlly Agent post without asking me?",
    a: "No. Publishing always waits for your approval, and one approval covers one exact post. If the caption, the time or the account changes, the agent asks again.",
  },
  {
    id: "replies",
    q: "Does the agent reply to every comment and message?",
    a: "No. It drafts replies for you to approve. You can let it answer low-risk messages on its own, such as greetings, thanks and common questions, within daily limits. Complaints, refunds, collaboration offers and anything sensitive always go to you.",
  },
  {
    id: "platforms",
    q: "Which platforms does it work with?",
    a: "The agent prepares video posts for the platforms you connect in Outlly. Comment replies work on Instagram, YouTube, X and Threads. Inbox replies work on Instagram and Facebook Messenger, inside the 24 hour reply window. Replying to Facebook comments is not supported yet.",
  },
  {
    id: "not-yet",
    q: "What can it not do yet?",
    a: "It does not create thumbnails, subtitles or images, it does not change its plans on its own from past results, and it works inside one workspace at a time. Those are planned, not built.",
  },
  {
    id: "demo",
    q: "Is the demo on this page connected to real accounts?",
    a: "No. The demo uses sample data and runs only in your browser. Approving, editing or rejecting something here changes the demo and nothing else: nothing is published and no message is sent.",
  },
  {
    id: "plans",
    q: "Which plans include the agent?",
    a: "Outlly Agent is part of the paid plans. The pricing page shows what each plan includes.",
  },
];

export const FINAL = {
  title: "Stop managing every little task. Start creating.",
  body: "Give your Outlly Agent an instruction and focus on what matters most.",
  primary: "Start with Outlly",
  secondary: "Explore the Agent",
} as const;

/** The three lines under the hero's workspace: the whole story in three labels. */
export const HERO_STORY: readonly { no: string; name: string; text: string }[] = [
  { no: "01", name: "Prepare", text: "Captions, hooks and hashtags for each platform" },
  { no: "02", name: "Publish", text: "Scheduled only after you approve" },
  { no: "03", name: "Engage", text: "Replies drafted, important messages flagged" },
];
