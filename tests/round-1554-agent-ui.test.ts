/**
 * R1554 (12-21): the Agent page as a chat. Three panels on desktop (history, chat, approvals and activity), sheets on
 * phones, a welcome with quick actions the creator's accounts can actually do, a sticky composer with an account
 * picker that never picks an account the agent can't use, a compact status control in place of the red banner, and
 * the run's plan under the turn that started it. Pure rules first, then source pins of the promises the UI makes.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES, type AccountCapsView, type Capability, type CapabilityCell } from "../lib/agent/views";
import {
  accountAnswer,
  accountGaps,
  accountGroups,
  agentStatus,
  asksForAccounts,
  authorizedIds,
  dateGroup,
  enterAction,
  groupConversations,
  needsPermission,
  panelCols,
  QUICK_ACTIONS,
  quickActions,
  runAnchors,
  sendKey,
  stoppable,
} from "../components/agent/agent-core";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const DIR = "components/agent";
const DASH_OR_EMOJI = /[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const cell = (state: CapabilityCell["state"], reason: string = state): CapabilityCell => ({ state, reason });
const caps = (over: Partial<Record<Capability, CapabilityCell>> = {}) => Object.fromEntries(CAPABILITIES.map((c) => [c, over[c] ?? cell("unavailable", "Not offered")])) as Record<Capability, CapabilityCell>;
const acct = (o: Partial<AccountCapsView>): AccountCapsView => ({ accountId: "a1", platform: "instagram", handle: "me", displayName: null, avatarUrl: null, practice: false, status: "connected", caps: caps(), ...o });

const SETTINGS = { enabled: true, stoppedAt: null, stopReason: null };
const OK = { ok: true, code: "ok" as const, reason: null };

describe("R1554 status control", () => {
  test("the five states, from real settings, access, run and approvals", () => {
    expect(agentStatus({ settings: SETTINGS, access: OK, run: null, pendingApprovals: 0 })).toMatchObject({ state: "active", label: "Active" });
    expect(agentStatus({ settings: SETTINGS, access: OK, run: { status: "running" }, pendingApprovals: 0 })).toMatchObject({ state: "working", label: "Working" });
    expect(agentStatus({ settings: SETTINGS, access: OK, run: { status: "awaiting_approval" }, pendingApprovals: 0 })).toMatchObject({ state: "approval", label: "Waiting for approval" });
    expect(agentStatus({ settings: SETTINGS, access: OK, run: null, pendingApprovals: 2 }).line).toBe("2 actions are waiting for your yes.");
    expect(agentStatus({ settings: SETTINGS, access: OK, run: { status: "awaiting_info" }, pendingApprovals: 0 })).toMatchObject({ state: "attention", label: "Needs attention" });
    expect(agentStatus({ settings: { ...SETTINGS, stoppedAt: "2026-12-21T10:00:00Z" }, access: OK, run: { status: "running" }, pendingApprovals: 3 })).toMatchObject({ state: "paused", label: "Paused" });
    expect(agentStatus({ settings: SETTINGS, access: { ok: false, code: "stopped", reason: "Stopped" }, run: null, pendingApprovals: 0 }).state).toBe("paused");
  });
  test("a plan or account problem names the real reason, and off is off", () => {
    const s = agentStatus({ settings: SETTINGS, access: { ok: false, code: "runs_used_up", reason: "You've used this month's tasks." }, run: null, pendingApprovals: 0 });
    expect(s).toMatchObject({ state: "attention", line: "You've used this month's tasks." });
    expect(agentStatus({ settings: { ...SETTINGS, enabled: false }, access: OK, run: null, pendingApprovals: 0 }).state).toBe("off");
  });
  test("a word always comes with the dot", () => {
    for (const st of [null, "running", "awaiting_info", "awaiting_approval"] as const) {
      const s = agentStatus({ settings: SETTINGS, access: OK, run: st ? { status: st } : null, pendingApprovals: 0 });
      expect(s.label.length).toBeGreaterThan(2);
      expect(s.line.length).toBeGreaterThan(5);
    }
  });
});

describe("R1554 history groups", () => {
  const now = new Date(2026, 11, 21, 15, 0).getTime();
  const at = (d: number, h = 9) => new Date(2026, 11, 21 - d, h, 0).toISOString();
  test("today, yesterday, the previous 7 days, older, by local calendar day", () => {
    expect(dateGroup(at(0, 0), now)).toBe("Today");
    expect(dateGroup(at(1, 23), now)).toBe("Yesterday");
    expect(dateGroup(at(3), now)).toBe("Previous 7 days");
    expect(dateGroup(at(7), now)).toBe("Previous 7 days");
    expect(dateGroup(at(9), now)).toBe("Older");
    expect(dateGroup("not a date", now)).toBe("Older");
  });
  test("search by title, newest first, empty groups left out", () => {
    const items = [
      { id: "a", title: "Captions for the launch", updatedAt: at(0, 8) },
      { id: "b", title: "Weekly plan", updatedAt: at(0, 12) },
      { id: "c", title: "Reply to comments", updatedAt: at(20) },
    ];
    const g = groupConversations(items, now);
    expect(g.map((x) => x.group)).toEqual(["Today", "Older"]);
    expect(g[0]!.items.map((x) => x.id)).toEqual(["b", "a"]);
    expect(groupConversations(items, now, "  WEEKLY ").flatMap((x) => x.items.map((i) => i.id))).toEqual(["b"]);
    expect(groupConversations(items, now, "nothing like it")).toEqual([]);
  });
});

describe("R1554 quick actions follow what the accounts can do", () => {
  test("the eight cards, each filling the composer with words to read first", () => {
    expect(QUICK_ACTIONS.map((q) => q.label)).toEqual(["Plan my weekly content", "Generate captions", "Publish across platforms", "Reply to comments", "Manage my inbox", "Analyze my performance", "Find my best-performing content", "Repurpose existing videos"]);
    for (const q of QUICK_ACTIONS) expect(DASH_OR_EMOJI.test(q.prompt + q.label + q.line)).toBe(false);
  });
  test("no accounts: only what needs none", () => {
    expect(quickActions([]).map((q) => q.id)).toEqual(["captions"]);
  });
  test("a card shows when one account can do one of its needs, and a reconnect does not count", () => {
    const ig = acct({ caps: caps({ publish_video: cell("enabled", ""), analytics: cell("enabled", ""), reply_comments: cell("reconnect", "Reconnect") }) });
    const ids = quickActions([ig]).map((q) => q.id);
    expect(ids).toEqual(["captions", "publish", "analyze", "best", "repurpose"]);
    expect(ids).not.toContain("reply");
  });
});

describe("R1554 account picker never picks what the agent can't use", () => {
  const a = acct({ accountId: "ig", handle: "brand", caps: caps({ publish_video: cell("enabled", "") }) });
  const b = acct({ accountId: "yt", platform: "youtube", handle: "brandtv", caps: caps({ publish_video: cell("permission_required", "Allow uploads on YouTube") }) });
  const c = acct({ accountId: "ig2", handle: "shop", status: "needs_reconnect", caps: caps({ publish_video: cell("reconnect", "Reconnect Instagram") }) });
  test("select all authorized skips disabled accounts", () => {
    expect(authorizedIds([a, b, c])).toEqual(["ig"]);
  });
  test("grouped by platform in a fixed order, searchable by handle or platform, disabled rows keep the reason", () => {
    const g = accountGroups([b, c, a]);
    expect(g.map((x) => x.platform)).toEqual(["instagram", "youtube"]);
    expect(g[0]!.items.map((x) => x.a.accountId)).toEqual(["ig2", "ig"]);
    expect(g[0]!.items[0]!.chip).toEqual({ disabled: true, hint: "Reconnect Instagram" });
    expect(accountGroups([a, b, c], "@brandtv").flatMap((x) => x.items.map((i) => i.a.accountId))).toEqual(["yt"]);
    expect(accountGroups([a, b, c], "youtube").map((x) => x.platform)).toEqual(["youtube"]);
  });
  test("one notice for permission gaps, and the review lists what each account lacks", () => {
    expect(needsPermission([a])).toBe(false);
    expect(needsPermission([a, b])).toBe(true);
    expect(needsPermission([c])).toBe(true);
    expect(accountGaps([a, b])).toEqual([{ accountId: "yt", missing: [{ cap: "publish_video", label: "Videos", reason: "Allow uploads on YouTube" }] }]);
    // What the platform itself does not offer is not a gap.
    expect(accountGaps([acct({})])).toEqual([]);
  });
  test("the agent asks which account: picked cards become exact handles in the answer", () => {
    expect(asksForAccounts("Which Instagram account should I post to?")).toBe(true);
    expect(asksForAccounts("What time tomorrow?")).toBe(false);
    expect(asksForAccounts(null)).toBe(false);
    expect(accountAnswer("", [a])).toBe("Use Instagram @brand.");
    expect(accountAnswer(" the shop one ", [a, b])).toBe("the shop one\nUse Instagram @brand, YouTube @brandtv.");
    expect(accountAnswer("only text", [])).toBe("only text");
  });
});

describe("R1554 chat and composer rules", () => {
  test("a run's card goes under the last message of its turn", () => {
    const m = runAnchors([
      { id: "m1", runId: "r1" },
      { id: "m2", runId: "r1" },
      { id: "m3", runId: null },
      { id: "m4", runId: "r2" },
    ]);
    expect([...m]).toEqual([["m2", "r1"], ["m4", "r2"]]);
  });
  test("Enter sends, Shift+Enter is a new line, Ctrl or Cmd+Enter sends, touch keyboards and IME keep Enter", () => {
    const k = (o: Partial<{ key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; isComposing: boolean }>) => ({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, ...o });
    expect(enterAction(k({}), false)).toBe("send");
    expect(enterAction(k({ shiftKey: true }), false)).toBe("newline");
    expect(enterAction(k({ ctrlKey: true }), false)).toBe("send");
    expect(enterAction(k({ metaKey: true }), true)).toBe("send");
    expect(enterAction(k({}), true)).toBe("newline");
    expect(enterAction(k({ isComposing: true }), false)).toBe(null);
    expect(enterAction(k({ key: "a" }), false)).toBe(null);
  });
  test("Stop applies only to a cancellable run of this chat", () => {
    expect(stoppable({ status: "running", conversationId: "c1" }, "c1")).toBe(true);
    expect(stoppable({ status: "awaiting_approval", conversationId: "c1" }, "c1")).toBe(true);
    expect(stoppable({ status: "running", conversationId: "c2" }, "c1")).toBe(false);
    for (const s of ["completed", "failed", "cancelled", "partial"] as const) expect(stoppable({ status: s, conversationId: "c1" }, "c1")).toBe(false);
    expect(stoppable(null, "c1")).toBe(false);
    expect(stoppable({ status: "running", conversationId: null }, null)).toBe(false);
  });
  test("desktop tracks are whole Tailwind classes with a 0 minimum for the chat", () => {
    for (const [h, s] of [[true, true], [true, false], [false, true], [false, false]] as const) {
      const c = panelCols(h, s);
      expect(c.startsWith("xl:grid-cols-[")).toBe(true);
      expect(c).toContain("_minmax(0,1fr)_");
      expect(src(`${DIR}/agent-core.ts`)).toContain(`"${c}"`);
    }
  });
});

describe("R1554 fixes: one send, one run, one chat", () => {
  let n = 0;
  const make = () => `k${++n}`;
  test("a retry of the same words in the same chat keeps the key and the chat the first try made", () => {
    const first = sendKey(null, "Plan my week", null, make);
    expect(first).toEqual({ key: "k1", said: "Plan my week", chat: null, cid: null });
    first.cid = "c-made";
    expect(sendKey(first, "Plan my week", null, make)).toBe(first);
  });
  test("edited words get a new key (the server would answer the first words), but keep the chat already made", () => {
    const first = { key: "kA", said: "Plan my week", chat: null, cid: "c-made" };
    const edited = sendKey(first, "Plan my month", null, make);
    expect(edited.key).not.toBe("kA");
    expect(edited).toMatchObject({ said: "Plan my month", cid: "c-made" });
  });
  test("another chat is a new send with no borrowed chat", () => {
    const first = { key: "kA", said: "Hi", chat: null, cid: "c-made" };
    const moved = sendKey(first, "Hi", "c-other", make);
    expect(moved.key).not.toBe("kA");
    expect(moved.cid).toBeNull();
  });
  test("the composer reuses the made chat on a retry and clears the key on success and on a fill", () => {
    const c = src(`${DIR}/Composer.tsx`);
    expect(c).toContain("if (!k.cid) {");
    expect(c).toContain("cid = k.cid;");
    expect(c.match(/key\.current = null;/g)?.length).toBe(2);
    expect(c).toContain("onSent(r, cid, created);");
  });
  test("a send that lands after switching chats leaves the open chat alone", () => {
    const v = src(`${DIR}/AgentView.tsx`);
    expect(v).toContain("const onSent = (r: SendResult, cid: string, created: boolean) => {");
    const body = v.slice(v.indexOf("const onSent ="), v.indexOf("const fresh = cid !== convRef.current;"));
    expect(body).toContain("if (cid !== convRef.current && !(created && convRef.current === null)) {");
    expect(body).toContain("return;");
    expect(body.indexOf("return;")).toBeLessThan(body.indexOf("setSending(null)"));
  });
});

describe("R1554 fixes: popovers fit a phone and menus work by keyboard", () => {
  const history = src(`${DIR}/HistoryPanel.tsx`);
  test("the chat row menu is the shared PopMenu, with the three actions and Delete marked danger", () => {
    expect(history).toContain('import { PopMenu } from "@/components/shared/PopMenu";');
    expect(history).toContain("<PopMenu");
    expect(history).toContain('label={`More for ${c.title}`}');
    for (const id of ['id: "rename"', 'id: "archive"', 'id: "restore"', 'id: "delete"']) expect(history).toContain(id);
    expect(history).toContain('label: "Delete", icon: Trash2, danger: true');
    expect(history).not.toContain('role="menu"');
    expect(history).not.toContain("absolute right-0 top-full");
  });
  test("actions the server would refuse are not offered", () => {
    expect(history).toContain("{c.mine !== false && (");
  });
  test("bringing a chat back keeps it open; archiving or deleting it closes it", () => {
    expect(history).toContain('onChanged(how === "archived" || how === "deleted" ? c.id : undefined, updated);');
    expect(src(`${DIR}/AgentView.tsx`)).toContain("archived: updated.archived");
  });
  test("the account picker and the status control are Radix popovers kept inside the screen", () => {
    for (const f of ["AccountPicker.tsx", "AgentHeader.tsx"]) {
      const s = src(`${DIR}/${f}`);
      expect(s).toContain('import * as Popover from "@radix-ui/react-popover";');
      expect(s).toContain("<Popover.Portal>");
      expect(s).toContain("collisionPadding={12}");
      expect(s).not.toContain('addEventListener("pointerdown"');
      expect(s).not.toMatch(/absolute (bottom-full|left-0 top-full)/);
    }
  });
  test("the side panel tabs: one tab stop, arrows, Home and End", () => {
    const side = src(`${DIR}/SidePanel.tsx`);
    expect(side).toContain("tabIndex={tab === t.id ? 0 : -1}");
    expect(side).toContain('onKeyDown={onKey}');
    for (const k of ["ArrowRight", "ArrowLeft", "Home", "End"]) expect(side).toContain(k);
  });
});

describe("R1554 the page keeps its promises", () => {
  const view = src(`${DIR}/AgentView.tsx`);
  const header = src(`${DIR}/AgentHeader.tsx`);
  const composer = src(`${DIR}/Composer.tsx`);
  const history = src(`${DIR}/HistoryPanel.tsx`);
  const thread = src(`${DIR}/ChatThread.tsx`);
  const side = src(`${DIR}/SidePanel.tsx`);
  const run = src(`${DIR}/RunCard.tsx`);

  test("three panels from 1280px, sheets below, collapse remembered", () => {
    // R1572: columns only from 1280px, toggled from the header; nothing is left behind when one is hidden.
    expect(view).toContain("{wide && prefs.history && (");
    expect(view).toContain("{wide && sideShown && (");
    expect(view).toContain('const WIDE = "(min-width: 1280px)"');
    expect(view).toContain('<Sheet open={drawer === "history"}');
    expect(view).toContain('<Sheet open={drawer === "side"}');
    expect(view).toContain("localStorage.setItem(PANELS_KEY");
    expect(view.match(/<aside id="agent-(history|activity)"/g)?.length).toBe(2);
    expect(header).toContain("onClick={history.onToggle} data-agent-history-toggle");
  });
  test("the welcome: Pip, the two lines, cards that only fill the composer", () => {
    expect(thread).toContain('import { Pip } from "@/components/brand/Pip"');
    expect(thread).toContain("What would you like to get done?");
    expect(view).toContain("<Welcome cards={cards} disabled={!!block} onPick={fillWith} />");
    expect(view).toContain("const fillWith = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }));");
    expect(view).toContain("quickActions(home.accounts)");
    // Filling never sends: the fill effect sets the text and the caret, nothing else.
    const fillFx = composer.slice(composer.indexOf("if (!fill) return;"), composer.indexOf("}, [fill]);"));
    expect(fillFx).toContain("setText(fill.text.slice(0, MAX_TEXT))");
    expect(fillFx).not.toContain("send(");
  });
  test("the composer: sticky over the tab bar and the safe area, Enter rule, one clientKey per send", () => {
    // R1572: the composer sits in the workspace's flow under the messages, which fit the screen above the tab bar.
    expect(view).toContain('<div className={cn(READ_COL, "shrink-0 pb-3 pt-2")} data-agent-composer-slot>');
    expect(view).toContain('getComputedStyle(main).paddingBottom');
    expect(composer).toContain("window.matchMedia(\"(pointer: coarse)\").matches");
    expect(composer).toContain("const k = (key.current = sendKey(key.current, said, conversationId));");
    expect(composer).toContain("clientKey: k.key");
    expect(composer).toContain("aria-label={`Remove ${f.name}`}");
    expect(composer).toContain('aria-label="Pick from your Media Library"');
    // R1574: the account picker moved to the control bar under the header; the composer keeps the pick and a summary.
    expect(view).toContain("<AgentControlBar");
    expect(src(`${DIR}/AgentControlBar.tsx`)).toContain("<AccountPicker accounts={accounts} picked={picked} onChange={pick}");
    expect(composer).toContain("const setPicked = onPicked;");
    expect(composer).toContain("accounts.some((a) => a.accountId === x)");
  });
  test("Stop cancels through the run's own endpoint and confirms first", () => {
    expect(view).toContain("const stopRun = stoppable(run, conversationId) ? run : null;");
    expect(view).toContain("/cancel`, { method: \"POST\", json: {} }");
    expect(view).toContain('title="Stop this task?"');
    expect(composer).toContain("aria-label={`Stop the task. Now: ${RUN_LABEL[stopRun.status]}`}");
  });
  test("no red stopped banner; the status control explains pausing and keeps the confirm and the unschedule choice", () => {
    expect(header).not.toContain("The agent is stopped");
    expect(header).not.toContain("border-destructive/30 bg-destructive/10");
    expect(header).toContain("<Popover.Root open={open} onOpenChange={setOpen}>");
    expect(header).toContain("Pausing stops every task for the whole workspace");
    expect(header).toContain('"/api/agent/emergency-stop"');
    expect(header).toContain('"/api/agent/reactivate"');
    expect(header).toContain("Also unschedule posts the agent scheduled");
    expect(header).toContain('aria-label="Pause the agent (emergency stop)"');
  });
  test("history: search, new chat, groups, status, rename, archive, delete with confirm", () => {
    expect(history).toContain("groupConversations(list, now, q)");
    expect(history).toContain("New chat");
    expect(history).toContain('method: "PATCH", json: body');
    expect(history).toContain('{ method: "DELETE" }');
    expect(history).toContain('title="Delete this chat?"');
    expect(history).toContain("/api/agent/conversations?archived=1");
    expect(history).toContain("label={RUN_LABEL[c.status]}");
  });
  test("restore after refresh: the active run's chat, then its live run", () => {
    expect(view).toContain("useState<string | null>(initial?.activeRun?.conversationId ?? null)");
    expect(view).toContain("const live = [...(v.runs ?? [])].reverse().find((r) => !isRunFinal(r.status));");
  });
  test("run cards sit under their turn; other runs are one status line", () => {
    expect(thread).toContain("const anchors = runAnchors(messages);");
    expect(thread).toContain("<RunCard run={current} canDecide={canDecide} onRun={onRun} now={now} accounts={accounts} />");
    expect(thread).toContain("<RunLine r={item} onOpen={() => onOpenRun(rid)} />");
    expect(run).toContain("asksForAccounts(run.question)");
    expect(run).toContain('json: { kind: "frames", frames, duration }');
  });
  test("right panel: four tabs, each with a real empty line", () => {
    for (const t of ["Approvals", "Activity", "Inbox", "Usage"]) expect(side).toContain(`label: "${t}"`);
    expect(src(`${DIR}/Panels.tsx`)).toContain("Nothing is waiting for you.");
    expect(src(`${DIR}/Panels.tsx`)).toContain("Nothing has happened yet.");
    expect(side).toContain('<UsageStrip usage={home.usage} bare />');
  });
  test("one notice and a Review accounts sheet; the accounts page link only for the owner", () => {
    const ra = src(`${DIR}/ReviewAccounts.tsx`);
    // R1572: no banner over the chat; a compact indicator in the header opens the same sheet.
    expect(ra).not.toContain("Some accounts require permission.");
    expect(ra).toContain("export function PermissionIndicator(");
    expect(ra).toContain("Review accounts");
    expect(view).toContain('owner={access.role === "owner"}');
  });
  test("no em or en dashes and no emoji in the new and changed agent files", () => {
    for (const f of readdirSync(DIR)) {
      const s = src(join(DIR, f));
      expect({ f, hit: DASH_OR_EMOJI.test(s) }).toEqual({ f, hit: false });
    }
  });
});

describe("R1554 review N7", () => {
  test("a late answer only clears the composer when it still shows the chat it was sent from", () => {
    const c = readFileSync("components/agent/Composer.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(c).toContain("shownConv.current = conversationId;");
    expect(c).toContain("if (shownConv.current === from) {");
  });
});
