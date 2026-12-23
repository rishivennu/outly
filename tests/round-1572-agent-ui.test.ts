/**
 * R1572 the Agent workspace as a conversation: availability apart from automation, a composer that a pause never
 * blocks, panels that collapse to nothing and remember, grouped messages, scrolling that only follows the reader at the
 * latest, questions as messages (never empty plans), live phases from the task's own counts, the account scope, drafts,
 * the welcome grid, and Pip off the workspace. The rules are read from components/agent/chat-core.ts directly; the
 * page's promises are pinned in its source.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  activityOpen,
  automation,
  availability,
  composerBlock,
  composerNote,
  DATE_REPLIES,
  dividerLabel,
  draftKey,
  groupMessages,
  isClarification,
  keepOffset,
  listStatusShown,
  mergeOlder,
  nearBottom,
  outsideScope,
  phasesOf,
  quickReplies,
  readDraft,
  readPanels2,
  resultLine,
  scopeLabel,
  shortWhen,
  showRunCard,
  togglePlatform,
  welcomeCards,
  workspaceHeight,
} from "@/components/agent/chat-core";
import { PIP_HIDDEN_ON } from "@/components/support/LazyChat";
import type { AccountCapsView, MessageView } from "@/lib/agent/views";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const DIR = "components/agent";

const settings = (o: Partial<{ enabled: boolean; stoppedAt: string | null; stopReason: string | null }> = {}) => ({ enabled: true, stoppedAt: null, stopReason: null, ...o });
const access = (code: string, ok = code === "ok") => ({ ok, code, reason: ok ? null : `why ${code}` }) as never;

const msg = (id: string, role: "user" | "agent", at: string): MessageView => ({ id, role, text: id, createdAt: at }) as MessageView;

const acct = (id: string, platform: string, handle: string, o: Partial<AccountCapsView> = {}): AccountCapsView =>
  ({ accountId: id, platform, handle, displayName: null, avatarUrl: null, status: "connected", practice: false, caps: { publish_image: { state: "enabled", reason: null } }, ...o }) as unknown as AccountCapsView;

describe("availability is not automation", () => {
  test("a paused or switched-off agent is still available to talk", () => {
    expect(availability({ code: "stopped" } as never, false)).toEqual({ label: "Available", tone: "ok" });
    expect(availability({ code: "disabled" } as never, false).label).toBe("Available");
    expect(availability({ code: "ok" } as never, true).label).toBe("Working");
    for (const c of ["suspended", "admin_off", "not_on_plan"]) expect(availability({ code: c } as never, false).label).toBe("Unavailable");
  });
  test("automation says on, paused or off, with a reason when there is one", () => {
    expect(automation(settings(), { code: "ok" } as never).state).toBe("on");
    expect(automation(settings({ stoppedAt: "2026-12-22T10:00:00Z" }), { code: "stopped" } as never).state).toBe("paused");
    expect(automation(settings({ stoppedAt: "x", stopReason: "Too many replies" }), { code: "stopped" } as never).line).toBe("Paused: Too many replies.");
    expect(automation(settings({ enabled: false }), { code: "disabled" } as never).state).toBe("off");
  });
  test("only a real block disables the composer; a pause, the off switch and a used-up allowance never do", () => {
    for (const c of ["ok", "stopped", "disabled", "runs_used_up"]) expect(composerBlock(access(c), false)).toBeNull();
    expect(composerBlock(access("suspended"), false)).toBe("why suspended");
    expect(composerBlock(access("ok"), true)).toContain("archived");
  });
  test("the composer's one line says changes wait, and nothing when they run", () => {
    expect(composerNote({ state: "paused" }, { code: "stopped" } as never)).toBe("Automation paused. Changes wait until you activate it.");
    expect(composerNote({ state: "off" }, { code: "disabled" } as never)).toContain("Automation off");
    expect(composerNote({ state: "on" }, { code: "runs_used_up" } as never)).toContain("used up");
    expect(composerNote({ state: "on" }, { code: "ok" } as never)).toBeNull();
  });
});

describe("panels", () => {
  test("saved choices are read safely, with history shown and activity following the work by default", () => {
    expect(readPanels2(null)).toEqual({ history: true, side: true, pin: false });
    expect(readPanels2("{bad")).toEqual({ history: true, side: true, pin: false });
    expect(readPanels2('{"history":false,"pin":true}')).toEqual({ history: false, side: true, pin: true });
  });
  test("activity: pinned stays, a hand wins, otherwise it follows the work", () => {
    expect(activityOpen({ side: true, pin: true }, false, "closed")).toBe(true);
    expect(activityOpen({ side: true, pin: false }, true, "closed")).toBe(false);
    expect(activityOpen({ side: true, pin: false }, false, "open")).toBe(true);
    expect(activityOpen({ side: true, pin: false }, true, null)).toBe(true);
    expect(activityOpen({ side: true, pin: false }, false, null)).toBe(false);
    expect(activityOpen({ side: false, pin: false }, true, null)).toBe(false);
  });
});

describe("messages", () => {
  const now = Date.parse("2026-12-22T12:00:00");
  test("consecutive turns from one side within five minutes are one group; a long gap gets a divider", () => {
    const rows = groupMessages(
      [msg("a", "user", "2026-12-22T09:00:00"), msg("b", "user", "2026-12-22T09:01:00"), msg("c", "agent", "2026-12-22T09:01:30"), msg("d", "agent", "2026-12-22T09:02:00"), msg("e", "user", "2026-12-22T10:00:00")],
      now,
    );
    expect(rows.map((r) => [r.m.id, r.first, r.last])).toEqual([["a", true, false], ["b", false, true], ["c", true, false], ["d", false, true], ["e", true, true]]);
    expect(rows[0]!.divider).toMatch(/^Today, /);
    expect(rows.slice(1, 4).every((r) => r.divider === null)).toBe(true);
    expect(rows[4]!.divider).toMatch(/^Today, /);
  });
  test("dividers and list times read like a person would say them", () => {
    expect(dividerLabel("2026-12-21T09:00:00", now)).toMatch(/^Yesterday, /);
    expect(dividerLabel("nope", now)).toBe("");
    expect(shortWhen("2026-12-21T09:00:00", now)).toBe("Yesterday");
    expect(shortWhen("2026-11-02T09:00:00", now)).not.toBe("");
  });
  test("a chat's status shows in the list only while it matters", () => {
    for (const s of ["completed", "cancelled", "done", "draft", null]) expect(listStatusShown(s)).toBe(false);
    for (const s of ["executing", "awaiting_approval", "failed"]) expect(listStatusShown(s)).toBe(true);
  });
});

describe("scrolling", () => {
  test("near the end counts as at the latest", () => {
    expect(nearBottom({ scrollTop: 900, scrollHeight: 1500, clientHeight: 520 })).toBe(true);
    expect(nearBottom({ scrollTop: 400, scrollHeight: 1500, clientHeight: 520 })).toBe(false);
  });
  test("older messages on top keep the same message in view, and never twice", () => {
    expect(keepOffset({ scrollTop: 40, scrollHeight: 1000 }, 1600)).toBe(640);
    expect(mergeOlder([{ id: "1" }, { id: "2" }], [{ id: "2" }, { id: "3" }]).map((m) => m.id)).toEqual(["1", "2", "3"]);
  });
  // R1574: an open keyboard is no longer in this math (lib/keyboard-core.ts, tests/round-1574-keyboard.test.ts).
  test("the workspace fits the screen", () => {
    expect(workspaceHeight({ viewport: 900, top: 120, bottomRoom: 96 })).toBe(684);
    expect(workspaceHeight({ viewport: 300, top: 200, bottomRoom: 96 })).toBe(360);
  });
});

describe("questions are messages, not empty plans", () => {
  test("a waiting run with no steps is a clarification and draws no card", () => {
    expect(isClarification({ status: "awaiting_info", stepsTotal: 0 })).toBe(true);
    expect(showRunCard({ status: "awaiting_info", stepsTotal: 0 })).toBe(false);
    expect(showRunCard({ status: "awaiting_approval", stepsTotal: 2 })).toBe(true);
    expect(showRunCard({ status: "completed", stepsTotal: 0 })).toBe(false);
    expect(showRunCard({ status: "failed", stepsTotal: 0 })).toBe(true);
  });
  test("a date question gets the usual ranges; an account question is answered with accounts", () => {
    expect(quickReplies("Which posts do you mean, which week?")).toEqual(DATE_REPLIES);
    expect(quickReplies("When should these go out?")).toEqual(DATE_REPLIES);
    expect(quickReplies("Which account should I use?")).toEqual([]);
    expect(quickReplies(null)).toEqual([]);
  });
});

describe("progress and results from the task's own numbers", () => {
  const counts = { posts: 5, total: 5, done: 2, pending: 3, changed: 2, already: 0, flagged: 0, skipped: 0, failed: 0 };
  test("phases while writing, verifying and done", () => {
    const writing = phasesOf({ status: "executing", operation: { status: "executing", kind: "caption_append", counts } } as never);
    expect(writing.map((p) => p.state)).toEqual(["done", "done", "active", "waiting"]);
    expect(writing[2]!.label).toBe("Updating eligible posts: 2 of 5");
    const verifying = phasesOf({ status: "verifying", operation: { status: "verifying", kind: "caption_append", counts } } as never);
    expect(verifying.map((p) => p.state)).toEqual(["done", "done", "done", "active"]);
    expect(phasesOf({ status: "x", operation: null } as never)).toEqual([]);
  });
  test("a result opens with what happened", () => {
    expect(resultLine({ status: "completed", kind: "caption_append", counts: { done: 5, total: 5, failed: 0, skipped: 0 } })).toBe("5 captions updated");
    expect(resultLine({ status: "partial", kind: "reschedule", counts: { done: 3, total: 5, failed: 2, skipped: 0 } })).toBe("3 of 5 posts updated, 2 failed");
    expect(resultLine({ status: "failed", kind: "reschedule", counts: { done: 0, total: 5, failed: 5, skipped: 0 } })).toBe("Nothing was changed");
    expect(resultLine({ status: "executing", kind: "reschedule", counts: { done: 0, total: 5, failed: 0, skipped: 0 } })).toBeNull();
  });
});

describe("account scope", () => {
  const ig1 = acct("1", "instagram", "brand");
  const ig2 = acct("2", "instagram", "brand.shop");
  const yt = acct("3", "youtube", "brandtv");
  const all = [ig1, ig2, yt];
  test("the selector's words", () => {
    expect(scopeLabel(all, []).text).toBe("All accounts");
    expect(scopeLabel(all, ["1"]).text).toBe("@brand");
    expect(scopeLabel(all, ["1", "2"]).text).toBe("All Instagram");
    expect(scopeLabel(all, ["1", "3"]).text).toBe("2 accounts");
  });
  test("a platform is picked and unpicked as one", () => {
    expect(togglePlatform(all, [], "instagram").sort()).toEqual(["1", "2"]);
    expect(togglePlatform(all, ["1", "2", "3"], "instagram")).toEqual(["3"]);
  });
  test("a change outside the picked accounts is named; none picked means no limit", () => {
    expect(outsideScope({ accounts: ["@brand", "@brandtv"], accountIds: ["1", "3"] }, [ig1], all)).toEqual(["@brandtv on YouTube"]);
    expect(outsideScope({ accounts: ["@brandtv"], accountIds: ["3"] }, [], all)).toEqual([]);
    // The same handle on two platforms is two accounts.
    const tt = acct("4", "tiktok", "brand");
    expect(outsideScope({ accounts: ["@brand"], accountIds: ["1", "4"] }, [ig1], [...all, tt])).toEqual(["@brand on TikTok"]);
    // Stored before ids were recorded: names.
    expect(outsideScope({ accounts: ["@brand", "@brandtv"] }, [ig1])).toEqual(["@brandtv"]);
  });
});

describe("drafts and the welcome", () => {
  test("one draft per chat, and a broken one is dropped", () => {
    expect(draftKey(null)).toBe("outlly-agent-draft:new");
    expect(draftKey("c1")).toBe("outlly-agent-draft:c1");
    expect(readDraft("hi", 10)).toBe("hi");
    expect(readDraft("x".repeat(11), 10)).toBe("");
    expect(readDraft(null, 10)).toBe("");
  });
  test("real suggestions first, no repeats, at most six", () => {
    const s = [{ id: "a", label: "Fix 3 failed posts", prompt: "Fix my failed posts" }] as never;
    const a = Array.from({ length: 8 }, (_, i) => ({ id: `q${i}`, label: i === 0 ? "fix 3 failed posts" : `Do ${i}`, line: "l", prompt: `p${i}` })) as never;
    const cards = welcomeCards(s, a);
    expect(cards).toHaveLength(6);
    expect(cards[0]!.id).toBe("s-a");
    expect(cards.filter((c) => c.label.toLowerCase() === "fix 3 failed posts")).toHaveLength(1);
  });
});

describe("the page, in the source", () => {
  const view = read(`${DIR}/AgentView.tsx`);
  const composer = read(`${DIR}/Composer.tsx`);
  const thread = read(`${DIR}/ChatThread.tsx`);
  const header = read(`${DIR}/AgentHeader.tsx`);
  const history = read(`${DIR}/HistoryPanel.tsx`);
  const task = read(`${DIR}/TaskCard.tsx`);
  const run = read(`${DIR}/RunCard.tsx`);
  test("one full-height workspace: only the messages scroll, the composer is under them", () => {
    expect(view).toContain("data-agent-workspace");
    expect(view).toContain('className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]" data-lenis-prevent data-agent-scroller');
    expect(view).toContain("const height = useFitHeight(shell, !!home && !isLocked(home.access));");
    // R1574: the keyboard is the shared watcher's (lib/use-mobile-keyboard.ts); this only measures with it closed.
    expect(view).toContain("if (!on || typing) return;");
    expect(view).not.toContain("window.visualViewport");
    expect(view).not.toContain("sticky bottom-");
    expect(read("app/globals.css")).toContain("body:has([data-agent-workspace])::before { opacity: .35; }");
  });
  test("following the latest only while there, a button otherwise, older messages without a jump", () => {
    expect(view).toContain("if (stick.current) toLatest();");
    expect(view).toContain("if (!el || restore.current || blank.current) return;");
    expect(view).toContain("blank.current = !conversationId && !sending;");
    expect(view).toContain("if (stick.current) el.scrollTop = el.scrollHeight;");
    expect(view).toContain("else setAtLatest(nearBottom(el));");
    expect(view).toContain("ro.observe(box);");
    expect(view).toContain("if (el) el.scrollTop = keepOffset(restore.current, el.scrollHeight);");
    expect(view).toContain("{inChat && !atLatest && (");
    expect(view).toContain("?before=${encodeURIComponent(first.id)}");
    expect(view).toContain("if (text) stick.current = true;");
  });
  test("the header: toggles, availability apart from automation, the permission indicator, no banner", () => {
    expect(view).toContain("permission={locked ? null : <PermissionIndicator");
    expect(view).not.toContain("<ReviewAccounts");
    expect(header).toContain("data-agent-availability");
    expect(header).toContain("data-agent-automation");
    expect(header).toContain('aria-label="Pause the agent (emergency stop)"');
    expect(header).toContain("data-agent-activity-toggle");
  });
  test("the activity panel can be pinned and closing it unpins it", () => {
    expect(view).toContain('onClick={() => (setHand("open"), keep({ pin: !prefs.pin, side: true }))} data-agent-pin');
    expect(view).toContain('keep({ side: t.saved, pin: t.hand === "open" ? prefs.pin : false });');
  });
  test("one history of chats; no recent tasks list", () => {
    expect(history).not.toMatch(/Recent (tasks|runs)/);
    expect(view).toContain("<HistoryPanel conversations={convs} activeId={conversationId} now={now} onOpen={openConv} onNew={newChat} onChanged={onListChanged} />");
  });
  test("the composer: the spec's placeholder, drafts, paste, Stop while waiting, a pause never disables it", () => {
    expect(composer).toContain('placeholder="Ask Outlly to do something..."');
    expect(composer).toContain("localStorage.getItem(draftKey(conversationId))");
    expect(composer).toContain("onPaste={(e) => {");
    expect(composer).toContain('aria-label="Stop waiting for the answer"');
    expect(composer).toContain("signal: ctl.signal");
    // R1574: the new chat also takes the accounts picked in the control bar.
    expect(composer).toContain("json: { title: chatTitle(said), accountIds: picked }");
    expect(view).toContain("const block = composerBlock(access, !!conv?.archived);");
    expect(view).toContain("disabled={!!block}");
    expect(view).not.toContain("The agent is paused. Activate it to send new instructions.");
  });
  test("questions are messages with quick answers; no empty plan wording anywhere", () => {
    expect(thread).toContain("{asking && <Clarification");
    expect(thread).toContain("data-agent-clarify={run.id}");
    for (const s of [thread, run]) {
      expect(s).not.toContain("No steps");
      expect(s).not.toContain("Show steps");
      expect(s).not.toContain("0 of 0");
    }
  });
  test("cards: live phases, the result line, a warning outside the picked accounts", () => {
    expect(task).toContain("const phases = kind === \"progress\" ? phasesOf(task) : [];");
    expect(task).toContain("data-agent-result-line");
    expect(task).toContain("data-agent-outside-scope");
    expect(task).not.toContain("Getting started");
    expect(thread).toContain("picked={picked}");
  });
  test("the welcome asks one question over real suggestions", () => {
    expect(thread).toContain("What would you like to get done?");
    expect(thread).toContain('grid w-full max-w-[44rem] grid-cols-1 gap-2 text-left sm:grid-cols-2');
    expect(view).toContain("const cards = welcomeCards(offered, actions);");
  });
  test("Pip stays off the Agent workspace only", () => {
    expect(PIP_HIDDEN_ON("/agent")).toBe(true);
    expect(PIP_HIDDEN_ON("/agent/auto-replies")).toBe(false);
    expect(PIP_HIDDEN_ON("/dashboard")).toBe(false);
    expect(PIP_HIDDEN_ON(null)).toBe(false);
  });
});

describe("the composer keeps what it was not asked to send", () => {
  const composer = read(`components/agent/Composer.tsx`);
  const view = read(`components/agent/AgentView.tsx`);
  test("a new chat's first message: opening the chat it made keeps the box and moves the draft", () => {
    expect(composer).toContain("if (conversationId && was === null && adopt.current === conversationId) {");
    expect(composer).toContain("if (shownConv.current === null) adopt.current = k.cid;");
    expect(composer).toContain("if (left && left.trim()) localStorage.setItem(draftKey(conversationId), left);");
  });
  test("a late answer clears only what was sent: the words, the draft, the files", () => {
    expect(composer).toContain('setText((t) => (t === sent ? "" : t));');
    expect(composer).toContain("if (kept === null || kept.trim() === sent.trim()) localStorage.removeItem(draftKey(from));");
    expect(composer).toContain("setFiles((xs) => xs.filter((f) => !sentFiles.has(f.key)));");
  });
  test("Stop after the chat was made: the resend there is the same message to the server", () => {
    expect(composer).toContain("if (k.cid && created) key.current = { ...k, chat: k.cid };");
    expect(composer).toContain("onStopped?.(k.cid ?? from, created);");
    expect(view).toContain("if (cid && created && convRef.current === null) openConv(cid);");
  });
  test("one message at a time, a text paste stays text, picked accounts settle", () => {
    expect(composer).toContain("!busy && !held && !disabled");
    expect(view).toContain("held={sending !== null}");
    expect(composer).toContain('if (e.clipboardData?.getData("text/plain")) return;');
    expect(composer).toContain("return kept.length === xs.length ? xs : kept;");
  });
});
