/**
 * R1574 the control bar and Settings: a chat's own account scope (saved on the chat, narrowing and never granting),
 * "switch to my YouTube account" said in the chat, the Suggest | Approval | Autopilot pill, and the Settings drawer
 * in five sections. Pure rules first, then the source, then the engine against a real database.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["Which video do you mean?"], source: "keywords" };
  },
}));
mock.module("../lib/agent/ai", () => ({ agentModel: async () => null }));

import { NO_ACCOUNT } from "../lib/agent/policy-core";
import { accountState, allowedChoice, allowedValue, liveScope, modeBlock, modeOf, modePatch, parseScope, pickPlatforms, scopeIssues, scopeLine, scopeReply, scopeSwitch, scopeText, scopeVerb, storeScope, toggleIds, type ScopeAccount } from "../lib/agent/scope-core";
import { memberBlock } from "../lib/team/roles";
import type { AccountCapsView } from "../lib/agent/views";

type Session = import("../lib/auth").SessionUser;
const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const DASH_OR_EMOJI = /[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const ACCTS: ScopeAccount[] = [
  { id: "ig1", platform: "instagram", handle: "bizwithrishi", displayName: "Biz With Rishi" },
  { id: "ig2", platform: "instagram", handle: "outlly", displayName: "Outlly" },
  { id: "yt1", platform: "youtube", handle: "@outlly", displayName: "Outlly" },
  { id: "fb1", platform: "facebook", handle: null, displayName: "Outlly Page" },
];
const ids = (sw: ReturnType<typeof scopeSwitch>) => (sw && sw.kind === "set" ? sw.ids : sw);

describe("R1574 the stored scope", () => {
  test("parseScope reads a list of ids; anything else, or an empty list, is all (null)", () => {
    expect(parseScope(null)).toBeNull();
    expect(parseScope("")).toBeNull();
    expect(parseScope("[]")).toBeNull();
    expect(parseScope("not json")).toBeNull();
    expect(parseScope('{"a":1}')).toBeNull();
    expect(parseScope('["a","a","b",3,""]')).toEqual(["a", "b"]);
  });
  test("storeScope: no pick is null, a pick is its ids once", () => {
    expect(storeScope(null)).toBeNull();
    expect(storeScope([])).toBeNull();
    expect(storeScope(["a", "a", "b"])).toBe('["a","b"]');
  });
  test("liveScope keeps the ids that still exist; losing them all never widens to every account", () => {
    expect(liveScope(null, new Set(["a"]))).toBeNull();
    expect(liveScope(["a", "gone"], new Set(["a"]))).toEqual(["a"]);
    expect(liveScope(["gone"], new Set(["a"]))).toEqual([NO_ACCOUNT]);
  });
});

describe("R1574 switching accounts in words", () => {
  test("the shapes of a scope message", () => {
    expect(scopeVerb("Switch to my YouTube account")).toEqual({ mode: "set", target: "my youtube account" });
    expect(scopeVerb("only @outlly")).toEqual({ mode: "set", target: "@outlly" });
    expect(scopeVerb("Include Facebook as well.")).toEqual({ mode: "add", target: "facebook" });
    expect(scopeVerb("remove instagram")).toEqual({ mode: "drop", target: "instagram" });
    expect(scopeVerb("ok, use all accounts please")).toEqual({ mode: "set", target: "all accounts" });
  });
  test("a question, a long message or a plain instruction is never a scope switch", () => {
    for (const s of ["which accounts do you use?", "Instagram only", "add #test to my scheduled posts", "plan my content for next week", "use emojis", "use #launch", `use ${"x".repeat(130)}`, "use instagram\nand post it"]) expect(scopeSwitch(s, ACCTS, null), s).toBeNull();
  });
  test("switch to my YouTube account, only @handle, use all accounts, work on Instagram and YouTube", () => {
    expect(ids(scopeSwitch("switch to my YouTube account", ACCTS, null))).toEqual(["yt1"]);
    expect(ids(scopeSwitch("only @bizwithrishi", ACCTS, null))).toEqual(["ig1"]);
    expect(ids(scopeSwitch("use instagram bizwithrishi", ACCTS, null))).toEqual(["ig1"]);
    expect(scopeSwitch("use all accounts", ACCTS, ["ig1"])).toEqual({ kind: "all" });
    expect(scopeSwitch("Use all my Outlly accounts", ACCTS, ["ig1"])).toEqual({ kind: "all" });
    expect(ids(scopeSwitch("work on Instagram and YouTube", ACCTS, null))).toEqual(["ig1", "ig2", "yt1"]);
  });
  test("include and remove work from the chat's scope now", () => {
    expect(ids(scopeSwitch("include Facebook as well", ACCTS, ["ig1"]))).toEqual(["ig1", "fb1"]);
    expect(scopeSwitch("include Facebook", ACCTS, null)).toEqual({ kind: "all" });
    expect(ids(scopeSwitch("remove instagram", ACCTS, null))).toEqual(["yt1", "fb1"]);
    expect(scopeSwitch("remove youtube", ACCTS, ["yt1"])?.kind).toBe("missing");
  });
  test("two accounts that fit ask which; a name no account has says so; the scope stays", () => {
    const ask = scopeSwitch("switch to my Instagram account", ACCTS, null);
    expect(ask?.kind).toBe("ask");
    expect(ask && "text" in ask ? ask.text : "").toContain("@bizwithrishi on Instagram");
    expect(scopeSwitch("only @nobody", ACCTS, null)?.kind).toBe("missing");
    expect(scopeSwitch("use TikTok", ACCTS, null)).toEqual({ kind: "missing", text: "You have no TikTok account connected." });
  });
  test("the one line reply, and what it says about an account the agent may not act on", () => {
    expect(scopeReply({ kind: "all" }, ACCTS, null)).toBe("Working on: all accounts the agent may use. The next messages in this chat use them.");
    expect(scopeReply({ kind: "set", ids: ["yt1"] }, ACCTS, null)).toBe("Working on: @outlly on YouTube. The next messages in this chat use it.");
    const warn = scopeReply({ kind: "set", ids: ["yt1"] }, ACCTS, { accounts: ["ig1"], platforms: [] });
    expect(warn).toContain("The agent isn't allowed to act on @outlly on YouTube yet.");
    for (const s of [warn, scopeReply({ kind: "set", ids: ["ig1", "ig2", "yt1", "fb1"] }, ACCTS, null)]) expect(s).not.toMatch(DASH_OR_EMOJI);
  });
});

const cap = (state: string, reason = "") => ({ state, reason }) as AccountCapsView["caps"][keyof AccountCapsView["caps"]];
function acct(id: string, platform: string, handle: string, o: Partial<AccountCapsView> = {}): AccountCapsView {
  return { accountId: id, platform, handle, displayName: null, avatarUrl: null, practice: false, status: "connected", caps: { publish: cap("enabled") }, ...o } as unknown as AccountCapsView;
}
const BAR = [acct("ig1", "instagram", "bizwithrishi"), acct("ig2", "instagram", "outlly"), acct("yt1", "youtube", "outlly"), acct("fb1", "facebook", "outllypage", { status: "needs_reconnect" })];

describe("R1574 the control bar", () => {
  test("the account pill says what it covers, never a bare none", () => {
    expect(scopeText(BAR, [])).toEqual({ text: "All accounts", long: "All accounts the agent may use" });
    expect(scopeText(BAR, ["ig1"]).text).toBe("@bizwithrishi");
    expect(scopeText(BAR, ["ig1", "ig2"]).text).toBe("Instagram · 2 accounts");
    expect(scopeText(BAR, ["ig1", "yt1", "fb1"]).text).toBe("3 of 4 accounts");
  });
  test("platforms: each chosen platform keeps its picked accounts, or takes all of them", () => {
    expect(pickPlatforms(BAR, [], ["instagram"])).toEqual(["ig1", "ig2"]);
    expect(pickPlatforms(BAR, ["ig1"], ["instagram", "youtube"])).toEqual(["ig1", "yt1"]);
    expect(pickPlatforms(BAR, ["ig1", "yt1"], ["youtube"])).toEqual(["yt1"]);
    expect(pickPlatforms(BAR, ["ig1"], [])).toEqual([]);
    expect(toggleIds(["ig1"], ["ig1", "ig2"])).toEqual(["ig1", "ig2"]);
    expect(toggleIds(["ig1", "ig2", "yt1"], ["ig1", "ig2"])).toEqual(["yt1"]);
  });
  test("each account's state, and how many in the chat need attention", () => {
    const limits = { accounts: ["ig1", "fb1"], platforms: [] as never[] };
    expect(accountState(BAR[0]!, limits).key).toBe("ready");
    expect(accountState(BAR[1]!, limits)).toMatchObject({ key: "not_allowed", label: "Agent not allowed" });
    expect(accountState(BAR[3]!, limits)).toMatchObject({ key: "reconnect", label: "Needs reconnect" });
    expect(accountState(acct("x", "youtube", "a", { caps: { publish: cap("permission_required", "Grant upload access.") } } as Partial<AccountCapsView>), null)).toEqual({ key: "missing_scope", label: "Missing access", fix: "Grant upload access." });
    expect(scopeIssues(BAR, [], limits).map((x) => x.a.accountId)).toEqual(["ig2", "yt1", "fb1"]);
    expect(scopeIssues(BAR, ["ig1"], limits)).toEqual([]);
  });
  test("the mode pill saves replyMode and autonomy only, never the on, paused or off state", () => {
    expect(modePatch("suggest")).toEqual({ replyMode: "suggest", autonomy: "ask" });
    expect(modePatch("approval")).toEqual({ replyMode: "approval", autonomy: "ask" });
    expect(modePatch("autopilot")).toEqual({ replyMode: "autopilot", autonomy: "auto_reversible" });
    for (const m of ["suggest", "approval", "autopilot"] as const) expect(Object.keys(modePatch(m)).sort()).toEqual(["autonomy", "replyMode"]);
    expect(modeOf({ replyMode: "approval" })).toBe("approval");
    expect(modeBlock("approval", { canDecide: false })).toBe("Only the owner or a manager can change the mode.");
    expect(modeBlock("autopilot", { canDecide: true, autopilot: false })).toBe("Autopilot is switched off by Outlly for now.");
    expect(modeBlock("autopilot", { canDecide: true, autopilot: true })).toBeNull();
    expect(scopeLine([], "approval")).toBe("All accounts · Approval mode");
    expect(scopeLine(["a", "b", "c"], "suggest")).toBe("3 accounts · Suggest mode");
  });
  test("an editor can't change the mode or any setting; a manager can", () => {
    expect(memberBlock("editor", "PATCH", "/api/agent/settings")).not.toBeNull();
    expect(memberBlock("manager", "PATCH", "/api/agent/settings")).toBeNull();
  });
  test("Permissions: all, including later, or only these; only these with none ticked is the explicit none", () => {
    expect(allowedChoice([])).toEqual({ all: true, ids: [] });
    expect(allowedChoice(["a"])).toEqual({ all: false, ids: ["a"] });
    expect(allowedChoice([NO_ACCOUNT])).toEqual({ all: false, ids: [] });
    expect(allowedValue(true, ["a"])).toEqual([]);
    expect(allowedValue(false, ["a", "a"])).toEqual(["a"]);
    expect(allowedValue(false, [])).toEqual([NO_ACCOUNT]);
  });
});

describe("R1574 in the source", () => {
  const DIR = "components/agent";
  const sheet = read(`${DIR}/SettingsSheet.tsx`);
  const bar = read(`${DIR}/AgentControlBar.tsx`);
  const picker = read(`${DIR}/AccountPicker.tsx`);
  const view = read(`${DIR}/AgentView.tsx`);
  const composer = read(`${DIR}/Composer.tsx`);
  test("Settings: five sections sharing one draft, a footer that saves or discards, and a question before losing changes", () => {
    for (const t of ["Automation", "Permissions", "Reply rules", "Limits and hours", "Brand knowledge"]) expect(sheet).toContain(`label: "${t}"`);
    expect(sheet).toContain("Unsaved changes");
    expect(sheet).toContain("Discard");
    expect(sheet).toContain('title="Discard your changes?"');
    expect(sheet).toContain('cancelLabel="Keep editing"');
    expect(sheet).toContain("if (dirty) return setAsking(true);");
    expect(sheet).toContain("All accounts, including ones I connect later");
    expect(sheet).toContain("allowedValue(false, flip(ticked, a.accountId))");
    for (const p of ["editCaptions", "manageSchedules", "publishing", "commentReplies", "dmReplies", "dmAutopilot", "drafts"]) expect(sheet).toContain(`perm.${p}`);
    expect(sheet).not.toMatch(/none picked/i);
  });
  test("the bar: under the header, the chat's scope saved on the chat, the mode pill and Settings", () => {
    expect(view).toContain("{header}\n      {bar}");
    expect(view).toContain("setPicked(v.accountIds ?? []);");
    expect(view).toContain("if (r.scope) setPicked(r.scope.accountIds ?? []);");
    expect(bar).toContain("json: { accountIds: ids.length ? ids : null }");
    expect(bar).toContain('agentApi<unknown>("/api/agent/settings", { method: "PATCH", json: modePatch(next) })');
    expect(bar).not.toMatch(/stoppedAt|emergency-stop|\benabled: /);
    expect(bar).toContain("Not saved. Retry");
    expect(composer).toContain("json: { title: chatTitle(said), accountIds: picked }");
    expect(composer).not.toContain("<AccountPicker");
    expect(composer).toContain("data-agent-scope-line");
  });
  test("the account popover: search always there, select all, clear, done, and every account can be picked", () => {
    expect(picker).toContain('type="search"');
    for (const s of ["Select all", "Clear", "Done", "All accounts the agent may use"]) expect(picker).toContain(s);
    expect(picker).toContain("<AccountAvatar");
    expect(picker).not.toContain("chip.disabled");
  });
  test("no em or en dashes and no emoji", () => {
    for (const f of [`${DIR}/AgentControlBar.tsx`, `${DIR}/AccountPicker.tsx`, `${DIR}/SettingsSheet.tsx`, `${DIR}/ReviewAccounts.tsx`, "lib/agent/scope-core.ts"]) expect({ f, hit: DASH_OR_EMOJI.test(read(f)) }).toEqual({ f, hit: false });
  });
});

/* ------------------------------------------------------------------ against the database */

let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settingsLib: typeof import("../lib/agent/settings");
let encrypt: (s: string) => string;
const DAY = 86_400_000;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settingsLib = await import("../lib/agent/settings");
}, 60_000);
afterAll(async () => {
  await db?.$disconnect();
});

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `S${t}`, email: `r1574-sb-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1574-sb-${t}`, name: "Agent scope", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const acc = (platform: string, username: string) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${username}-${t}`, username, accessToken: encrypt("tok"), status: "connected" } });
  const ig = await acc("instagram", "maya");
  const yt = await acc("youtube", "mayatube");
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt };
}

const chatOf = async (messageId: string) => (await db.agentMessage.findUniqueOrThrow({ where: { id: messageId } })).conversationId;

describe("R1574 a chat's accounts, saved on the chat", () => {
  test("created with a pick, changed, read back; another workspace's account is dropped; null is all", async () => {
    const c = await creator();
    const other = await creator();
    const who = { actorId: c.user.id, role: "owner" as const, scope: null };
    const made = await engine.createConversation(c.user.id, c.user.id, null, { accountIds: [c.ig.id, other.ig.id] });
    expect(made.accountIds).toEqual([c.ig.id]);
    const r = tasks.reachOf(c.session);
    expect((await engine.conversationView(c.user.id, made.id, r)).accountIds).toEqual([c.ig.id]);

    const patched = await engine.updateConversation(c.user.id, made.id, engine.ConversationPatch.parse({ accountIds: [c.yt.id, other.yt.id] }), who);
    expect(patched.accountIds).toEqual([c.yt.id]);
    expect((await engine.conversationView(c.user.id, made.id, r)).accountIds).toEqual([c.yt.id]);
    expect(await settingsLib.conversationScope(c.user.id, made.id)).toEqual([c.yt.id]);

    await expect(engine.updateConversation(c.user.id, made.id, { accountIds: [other.ig.id] }, who)).rejects.toMatchObject({ status: 400 });
    expect((await engine.conversationView(c.user.id, made.id, r)).accountIds).toEqual([c.yt.id]);

    await engine.updateConversation(c.user.id, made.id, { accountIds: null }, who);
    expect((await engine.conversationView(c.user.id, made.id, r)).accountIds).toBeNull();
    expect(await settingsLib.conversationScope(c.user.id, made.id)).toBeNull();
    await engine.updateConversation(c.user.id, made.id, { accountIds: [] }, who);
    expect((await engine.conversationView(c.user.id, made.id, r)).accountIds).toBeNull();
  });

  test("a deleted account never turns a narrow chat into every account", async () => {
    const c = await creator();
    const made = await engine.createConversation(c.user.id, c.user.id, null, { accountIds: [c.yt.id] });
    await db.socialAccount.delete({ where: { id: c.yt.id } });
    expect(await settingsLib.conversationScope(c.user.id, made.id)).toEqual([NO_ACCOUNT]);
  });

  test("\"switch to my YouTube account\" in the chat saves the scope and answers in one line, with no run", async () => {
    const c = await creator();
    const calls = planner.calls.length;
    const first = await engine.sendMessage(c.session, null, { text: "switch to my YouTube account", clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
    expect(first.run).toBeNull();
    expect(first.scope).toEqual({ accountIds: [c.yt.id] });
    expect(first.reply?.text).toBe("Working on: @mayatube on YouTube. The next messages in this chat use it.");
    const cid = await chatOf(first.message.id);
    expect((await engine.conversationView(c.user.id, cid, tasks.reachOf(c.session))).accountIds).toEqual([c.yt.id]);

    const back = await engine.sendMessage(c.session, cid, { text: "use all accounts", clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
    expect(back.scope).toEqual({ accountIds: null });
    expect((await engine.conversationView(c.user.id, cid, tasks.reachOf(c.session))).accountIds).toBeNull();
    expect(planner.calls.length).toBe(calls);
  });

  test("a new chat takes the accounts its first message was sent with", async () => {
    const c = await creator();
    const r = await engine.sendMessage(c.session, null, { text: "hello there", accountIds: [c.ig.id], clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
    const cid = await chatOf(r.message.id);
    expect((await engine.conversationView(c.user.id, cid, tasks.reachOf(c.session))).accountIds).toEqual([c.ig.id]);
  });
});
