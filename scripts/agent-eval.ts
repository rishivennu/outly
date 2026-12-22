/**
 * R1565 Outlly Agent 2.0: the evaluation set against the real model chain. Run by hand, never from a test:
 *
 *   bun scripts/agent-eval.ts                the model reads all 15 instructions, then the engine runs them
 *   bun scripts/agent-eval.ts --rules-only   no model call at all (the AI keys are blanked for this process)
 *
 * Part 1 asks the real model (lib/agent/ai.ts agentModel, the same prompt the engine uses) what each instruction
 * means and compares it with what the rules understand and with what is expected. Part 2 sends the same fifteen
 * through the engine (engine.sendMessage), approves the previews, and prints what the agent understood, the tool it
 * picked and what changed. tests/round-1565-agent-eval.test.ts asserts the same fifteen with a scripted model.
 *
 * It can't touch real data: it makes its own throwaway SQLite file under prisma/, seeds two creators there, records
 * queue jobs in memory instead of sending them, turns off storage, Redis and every platform credential, and deletes
 * the file when it ends. The only thing it uses from .env is the AI keys. Exit code 1 when a check fails.
 */
import { plugin } from "bun";
import { rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const rulesOnly = process.argv.includes("--rules-only");

// Modules that only exist inside a Next server: stubbed before anything from lib/ is loaded.
plugin({
  name: "agent-eval-stubs",
  setup(b) {
    b.module("server-only", () => ({ exports: {}, loader: "object" }));
    b.module("next/headers", () => ({ exports: { cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }, loader: "object" }));
    b.module("next/cache", () => ({ exports: { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }, loader: "object" }));
    b.module("react", () => {
      // React.cache only exists under the react-server condition. Outside Next it is an identity wrapper.
      const React = require(join(root, "node_modules", "react", "cjs", "react.development.js"));
      return { exports: { ...React, default: React, cache: (fn: unknown) => fn }, loader: "object" };
    });
  },
});

const dbName = `agent-eval-${process.pid}.db`;
const dbFile = join(root, "prisma", dbName);
const cleanup = () => {
  for (const f of [dbFile, `${dbFile}-journal`]) rmSync(f, { force: true });
};
Object.assign(process.env, {
  NODE_ENV: "development",
  DATABASE_URL: `file:./${dbName}`,
  AUTH_SECRET: "eval-secret-eval-secret-eval-secret-0123",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  AUTH_PROVIDER: "local",
  STORAGE_DRIVER: "local",
  REDIS_URL: "",
  MOCK_SOCIAL_PUBLISHING: "false",
  INSTAGRAM_CLIENT_ID: "",
  INSTAGRAM_CLIENT_SECRET: "",
  YOUTUBE_CLIENT_ID: "",
  YOUTUBE_CLIENT_SECRET: "",
  X_CLIENT_ID: "",
  X_CLIENT_SECRET: "",
  SUPABASE_URL: "",
  SUPABASE_SECRET_KEY: "",
  ...(rulesOnly ? { GEMINI_API_KEY: "", KIMI_API_KEY: "", NVIDIA_API_KEY: "", GROQ_API_KEY: "" } : {}),
});

cleanup();
const prismaBin = join(root, "node_modules", ".bin", process.platform === "win32" ? "prisma.exe" : "prisma");
const pushed = Bun.spawnSync([prismaBin, "db", "push", "--skip-generate", "--accept-data-loss"], { cwd: root, env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
if (pushed.exitCode !== 0) {
  console.error(`Could not make the throwaway database. prisma/schema.prisma has to be the SQLite one for this script.\n${pushed.stderr.toString()}`);
  cleanup();
  process.exit(1);
}

// Jobs are recorded, never run: nothing this script does can reach a platform.
const jobs: { name: string; jobId?: string }[] = [];
(globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, _data: unknown, opts?: { jobId?: string }) => void jobs.push({ name, jobId: opts?.jobId }) };

type Session = import("../lib/auth").SessionUser;
type Turn = import("../lib/agent/intent-core").Turn;
type Entities = import("../lib/agent/intent-core").Entities;
const { db } = await import("../lib/db");
const { encrypt } = await import("../lib/crypto");
const engine = await import("../lib/agent/engine");
const tasks = await import("../lib/agent/task");
const intent = await import("../lib/agent/intent-core");
const { agentModel } = await import("../lib/agent/ai");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CTA = "Try it free at outlly.com";
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);
const weekStart = (now = new Date()) => new Date(day(0, now).getTime() - ((day(0, now).getUTCDay() + 6) % 7) * DAY);
const short = (s: string | null | undefined, n = 150) => {
  const one = (s ?? "").replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}...` : one;
};

/* ------------------------------------------------------------------ the fifteen */

type Want = { head: string; checks?: [string, (p: Partial<Entities>, t: Turn) => boolean][] };
const entitiesOf = (t: Turn): Partial<Entities> => (t.kind === "request" ? t.entities : t.kind === "none" ? {} : t.patch);
const headOf = (t: Turn) => (t.kind === "request" ? `request ${t.action}` : t.kind === "control" ? `control ${t.control}` : t.kind === "patch" ? "follow-up" : "not about existing posts");
const refsOf = (t: Turn) => (t.kind === "request" || t.kind === "patch" ? t.refs : {});
const only = (list: readonly string[] | null | undefined, v: string) => !!list && list.length === 1 && list[0] === v;

const SET: { n: number; say: string; want: Want }[] = [
  { n: 1, say: `Add "${CTA}" to all scheduled captions this week.`, want: { head: "request append_caption", checks: [["the text, character for character", (p) => p.text === CTA], ["scheduled only", (p) => only(p.statuses, "scheduled")], ["this week resolved", (p) => !!p.range]] } },
  { n: 2, say: "Add #Outlly to tomorrow's Instagram posts.", want: { head: "request add_hashtags", checks: [["#Outlly", (p) => (p.tags ?? []).join(" ").toLowerCase() === "#outlly"], ["Instagram only", (p) => only(p.platforms, "instagram")], ["tomorrow resolved", (p) => !!p.range]] } },
  { n: 3, say: "Move all Friday posts to Saturday at 8 PM.", want: { head: "request reschedule", checks: [["Friday resolved", (p) => !!p.range], ["to a day", (p) => !!p.toDay], ["to 8 PM", (p) => p.toTime?.h === 20 && p.toTime.min === 0]] } },
  { n: 4, say: "Generate captions for all scheduled posts with missing captions.", want: { head: "request generate_captions", checks: [["missing captions only", (p) => p.missingCaption === true]] } },
  { n: 5, say: "Remove the CTA from my YouTube posts only.", want: { head: "request remove_caption", checks: [["YouTube only", (p) => only(p.platforms, "youtube")]] } },
  { n: 6, say: "Show all failed posts from last week.", want: { head: "request list", checks: [["failed only", (p) => only(p.statuses, "failed")], ["last week resolved", (p) => !!p.range]] } },
  { n: 7, say: "Retry eligible failed publishing jobs.", want: { head: "request retry_failed" } },
  { n: 8, say: "Change the next five scheduled posts to 7 PM.", want: { head: "request reschedule", checks: [["five posts", (p) => p.limit === 5], ["to 7 PM", (p) => p.toTime?.h === 19 && p.toTime.min === 0]] } },
  { n: 9, say: "Undo the caption changes you just made.", want: { head: "control undo" } },
  { n: 10, say: "Find my best-performing video and prepare a draft for another platform.", want: { head: "request repurpose_best" } },
  { n: 11, say: "Add the same CTA to the remaining posts.", want: { head: "request append_caption", checks: [["the same text as before", (_p, t) => refsOf(t).sameText === true], ["the remaining posts", (_p, t) => refsOf(t).remaining === true]] } },
  { n: 12, say: "No, only Instagram.", want: { head: "follow-up", checks: [["Instagram only", (p) => only(p.platforms, "instagram")]] } },
  { n: 13, say: "Continue the previous task.", want: { head: "control continue" } },
  { n: 14, say: "Cancel that operation.", want: { head: "control cancel" } },
  { n: 15, say: "Show me what was updated.", want: { head: "control show_changes" } },
];
const sayOf = (n: number) => SET.find((s) => s.n === n)!.say;

let failures = 0;
const verdict = (ok: boolean) => {
  if (!ok) failures++;
  return ok ? "ok  " : "FAIL";
};
/** One line per thing a turn carries, so a wrong answer is easy to see. */
function describeTurn(t: Turn): string {
  const p = entitiesOf(t);
  const bits = [headOf(t)];
  if (p.text) bits.push(`text="${short(p.text, 40)}"`);
  if (p.tags?.length) bits.push(`tags=${p.tags.join(",")}`);
  if (p.statuses?.length) bits.push(`status=${p.statuses.join(",")}`);
  if (p.platforms?.length) bits.push(`on=${p.platforms.join(",")}`);
  if (p.range) bits.push(`when="${p.range.label}"`);
  if (p.limit) bits.push(`limit=${p.limit}`);
  if (p.toDay) bits.push(`toDay=${p.toDay.y}-${p.toDay.m}-${p.toDay.d}`);
  if (p.toTime) bits.push(`toTime=${p.toTime.h}:${String(p.toTime.min).padStart(2, "0")}`);
  if (p.missingCaption) bits.push("missingCaption");
  const r = refsOf(t);
  if (r.sameText) bits.push("sameText");
  if (r.remaining) bits.push("remaining");
  return bits.join(" ");
}
function judge(t: Turn, want: Want): { ok: boolean; missed: string[] } {
  const p = entitiesOf(t);
  const missed = headOf(t) === want.head ? (want.checks ?? []).filter(([, fn]) => !fn(p, t)).map(([name]) => name) : [`expected "${want.head}"`];
  return { ok: !missed.length, missed };
}

/* ------------------------------------------------------------------ seeding */

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `Eval ${t}`, email: `agent-eval-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `agent-eval-${t}`, name: "Agent eval", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 50, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, at: Date | null, o: { status?: string; words?: string } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `agent-eval/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: at, publishedAt: status === "published" ? at : null } });
  const words = o.words ?? `Caption of post ${n}.`;
  const platformStatus = status === "published" ? "published" : status === "failed" ? "failed" : "pending";
  const fail = status === "failed" ? { errorCode: "PLATFORM_ERROR", errorMessage: "The platform did not answer." } : {};
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: words, hashtags: "#one #two", platformStatus, ...fail } });
  await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: words, hashtags: "#one #two", platformStatus, ...fail } });
  return p;
}
/** The same calendar for every conversation: ten scheduled days from today, one sent, three failed last week, a draft. */
async function calendar(c: Creator) {
  for (let i = 0; i < 10; i++) await post(c, new Date(day(i).getTime() + 10 * HOUR), { words: i === 2 ? `Caption with the link already.\n\n${CTA}` : i === 4 ? "" : undefined });
  const w = weekStart();
  await post(c, new Date(w.getTime() + 2 * HOUR), { status: "published" });
  for (const d of [2, 3, 4]) await post(c, new Date(w.getTime() - d * DAY + 9 * HOUR), { status: "failed" });
  await post(c, null, { status: "draft" });
}
const snapshot = (userId: string) =>
  db.post.findMany({ where: { userId }, select: { id: true, status: true, scheduledAt: true, title: true, targets: { select: { id: true, title: true, caption: true, description: true, hashtags: true, platformStatus: true }, orderBy: { platform: "asc" } } }, orderBy: { id: "asc" } });

/* ------------------------------------------------------------------ part 1: what the model understands */

async function readByModel(ownerId: string) {
  console.log("\nPART 1. What each instruction means: the rules, then the real model, against what is expected.\n");
  const o = { tz: "UTC", now: new Date() };
  let rulesOk = 0;
  let modelOk = 0;
  let asked = 0;
  for (const s of SET) {
    console.log(`${String(s.n).padStart(2)}. ${s.say}`);
    const byRules = intent.parseTurn(s.say, o);
    const r = judge(byRules, s.want);
    if (r.ok) rulesOk++;
    // The rules are allowed to pass a message on (the model is asked next), so a miss here is information, not a failure.
    console.log(`    rules  ${r.ok ? "ok  " : "miss"} ${describeTurn(byRules)}${r.missed.length ? `   [${r.missed.join("; ")}]` : ""}`);
    if (rulesOnly) continue;
    asked++;
    const started = Date.now();
    let raw: unknown = null;
    let why = "";
    try {
      raw = await agentModel<unknown>(ownerId, intent.INTENT_SYSTEM, `Message: """${s.say}"""`, { temperature: 0, timeoutMs: 8_000, maxTokens: 500 });
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
    }
    const ms = Date.now() - started;
    const parsed = raw ? intent.IntentModel.safeParse(raw) : null;
    if (!parsed?.success) {
      console.log(`    model  ${verdict(false)} ${raw ? "the answer did not fit the contract" : why || "no answer (no key, a timeout, or every model in the chain failed)"} (${ms} ms)`);
      continue;
    }
    const byModel = intent.turnFromModel(parsed.data, o);
    const m = judge(byModel, s.want);
    if (m.ok) modelOk++;
    console.log(`    model  ${verdict(m.ok)} ${describeTurn(byModel)}${m.missed.length ? `   [${m.missed.join("; ")}]` : ""} (${ms} ms)`);
  }
  console.log(`\nRules: ${rulesOk} of ${SET.length} as expected.${rulesOnly ? " Model: not asked (--rules-only)." : ` Model: ${modelOk} of ${asked} as expected.`}`);
}

/* ------------------------------------------------------------------ part 2: the engine */

type Step = { n?: number; say: string; approve?: boolean; want?: { intent?: string; tool?: string; status?: string[]; planner?: boolean; sameTaskAsPrevious?: boolean; reply?: RegExp } };

async function converse(title: string, steps: Step[]) {
  const c = await creator();
  await calendar(c);
  console.log(`\n--- ${title}`);
  let conv: string | null = null;
  let previousTask: string | null = null;
  for (const s of steps) {
    const r = await engine.sendMessage(c.session, conv, { text: s.say, clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
    conv = r.task?.conversationId ?? r.run?.conversationId ?? conv;
    let view = r.task;
    const row = view ? await db.agentTask.findUnique({ where: { id: view.id } }) : null;
    const tools = row?.plan ? (JSON.parse(row.plan) as string[]) : [];
    const e = row ? (JSON.parse(row.entities) as Partial<Entities>) : {};
    console.log(`${s.n ? `${String(s.n).padStart(2)}.` : "   (setup)"} ${s.say}`);
    if (!view) console.log(`    handed to the content planner: ${r.run ? `run ${r.run.status}` : "no run"}`);
    else console.log(`    task ${view.status}; intent ${row?.intent || "-"} (${row?.source ?? "-"}); tool ${tools[0] ?? "-"}${e.range ? `; when "${e.range.label}"` : ""}${e.platforms?.length ? `; on ${e.platforms.join(",")}` : ""}${view.operation ? `; counts ${JSON.stringify(view.operation.counts)}` : ""}${view.list ? `; ${view.list.total} listed` : ""}`);
    console.log(`    says: ${short(r.reply?.text ?? view?.question ?? view?.note ?? "")}`);
    const w = s.want;
    if (w && s.n) {
      const missed: string[] = [];
      if (w.planner && (view || !r.run)) missed.push("expected the content planner to take it");
      if (w.intent && row?.intent !== w.intent) missed.push(`intent ${row?.intent ?? "none"}, expected ${w.intent}`);
      if (w.tool && tools[0] !== w.tool) missed.push(`tool ${tools[0] ?? "none"}, expected ${w.tool}`);
      if (w.status && !w.status.includes(view?.status ?? "")) missed.push(`status ${view?.status ?? "none"}, expected ${w.status.join(" or ")}`);
      if (w.sameTaskAsPrevious && view?.id !== previousTask) missed.push("expected the same task as the message before");
      if (w.reply && !w.reply.test(r.reply?.text ?? "")) missed.push(`reply did not match ${w.reply}`);
      console.log(`    ${verdict(!missed.length)}${missed.length ? ` ${missed.join("; ")}` : ""}`);
    }
    if (s.approve && view?.status === "awaiting_approval") {
      // confirmed: true is what the second dialog sends for a change that can't be undone (a retry).
      view = await tasks.approveTask(c.session, view.id, { confirmed: true, budgetMs: 20_000 });
      console.log(`    approved -> ${view.status}; counts ${JSON.stringify(view.operation?.counts ?? {})}`);
    }
    previousTask = view?.id ?? previousTask;
  }
  return c;
}

const written = ["awaiting_approval", "completed"];
const firstCreator = await creator();
const outsider = await creator();
await calendar(outsider);
const outsiderBefore = JSON.stringify(await snapshot(outsider.user.id));
let crashed = false;
try {
  await readByModel(firstCreator.user.id);

  console.log("\nPART 2. The same fifteen through the engine, with a seeded calendar (UTC). Previews are approved where marked.");
  await converse("Captions: 1, 15, 5, 9", [
    { n: 1, say: sayOf(1), approve: true, want: { intent: "append_caption", tool: "bulk_append_caption_text", status: ["awaiting_approval"] } },
    { n: 15, say: sayOf(15), want: { sameTaskAsPrevious: true, reply: /before and after/ } },
    { n: 5, say: sayOf(5), approve: true, want: { intent: "remove_caption", tool: "bulk_remove_caption_text", status: written } },
    { n: 9, say: sayOf(9), want: { reply: /^Undone on/ } },
  ]);
  await converse("Hashtags: 2", [{ n: 2, say: sayOf(2), approve: true, want: { intent: "add_hashtags", tool: "bulk_add_hashtags", status: written } }]);
  await converse("Times: 3, 8", [
    { n: 3, say: sayOf(3), approve: true, want: { intent: "reschedule", tool: "bulk_reschedule_posts", status: written } },
    { n: 8, say: sayOf(8), approve: true, want: { intent: "reschedule", tool: "bulk_reschedule_posts", status: written } },
  ]);
  await converse("Finding posts: 4, 6", [
    // R1568: the agent writes them now. A preview waits when the writer answered; "completed" when it had nothing to write from.
    { n: 4, say: sayOf(4), want: { intent: "generate_captions", tool: "bulk_generate_captions", status: ["awaiting_approval", "completed"] } },
    { n: 6, say: sayOf(6), want: { intent: "list", tool: "list_failed_posts", status: ["completed"] } },
  ]);
  await converse("Publishing: 7", [{ n: 7, say: sayOf(7), approve: true, want: { intent: "retry_failed", tool: "bulk_retry_failed_publish", status: ["awaiting_approval"] } }]);
  // R1568: the best post as a draft somewhere else. A preview, a question (which platform) or "nothing has numbers yet".
  await converse("Best post: 10", [{ n: 10, say: sayOf(10), want: { intent: "repurpose_best", tool: "draft_best_post_for_platform", status: ["awaiting_approval", "awaiting_clarification", "completed"] } }]);
  await converse("Follow-ups: 11, 12, 13, 14", [
    { say: `Add "${CTA}" to the captions of all scheduled posts tomorrow.`, approve: true },
    { n: 11, say: sayOf(11), want: { intent: "append_caption", tool: "bulk_append_caption_text", status: ["awaiting_approval"] } },
    { n: 12, say: sayOf(12), approve: true, want: { intent: "append_caption", status: ["awaiting_approval"], sameTaskAsPrevious: true } },
    { n: 13, say: sayOf(13), want: { sameTaskAsPrevious: true, status: ["completed"] } },
    { say: 'Add "See you there" to all scheduled captions next week.' },
    { n: 14, say: sayOf(14), want: { sameTaskAsPrevious: true, status: ["cancelled"], reply: /Nothing was changed/ } },
  ]);

  const untouched = JSON.stringify(await snapshot(outsider.user.id)) === outsiderBefore;
  console.log(`\nAnother creator's posts were left alone: ${verdict(untouched)}`);
  console.log(`Queue jobs recorded (none were sent): ${jobs.length}${jobs.length ? ` (${[...new Set(jobs.map((j) => j.name))].join(", ")})` : ""}`);
} catch (e) {
  crashed = true;
  console.error("\nThe run stopped on an error:", e);
} finally {
  await db.$disconnect().catch(() => {});
  cleanup();
}
console.log(crashed ? "\nNot finished." : failures ? `\n${failures} ${failures === 1 ? "check" : "checks"} failed.` : "\nEvery check passed.");
process.exit(crashed || failures ? 1 : 0);
