/** R1410 Outlly Agent: the /agent page, its nav wiring and the pure rules behind it. */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAIN, ANIM, pageTitle } from "../components/shell/nav-items";
import { STUDIO_PATHS } from "../lib/hosts";
import { STUDIO_RE } from "../lib/pwa-core";
import { APP_ROOTS, isAppPath } from "../lib/client/routes";
import { TAB_PAGES } from "../lib/client/tab-bar";
import { appTitle } from "../lib/app-mode";
import { RUN_STATUSES, type RunStatus } from "../lib/agent/types";
import { RUN_FINAL } from "../lib/agent/state-core";
import type { AccountCapsView, CapabilityCell, Capability, SettingsView } from "../lib/agent/views";
import { CAPABILITIES } from "../lib/agent/views";
import {
  accountChip,
  agentPill,
  applyEdits,
  approvalState,
  editableFields,
  isLocked,
  newClientKey,
  originalText,
  previewRows,
  resendPlan,
  isUnconfirmedAnswer,
  linkedRunId,
  outcomeNote,
  shownRun,
  runOf,
  settingsPatch,
  shouldPoll,
  unwrap,
  usageLine,
  usagePct,
  validClock,
} from "../components/agent/agent-core";

const read = (p: string) => readFileSync(p, "utf8");
const DIR = "components/agent";
const files = [...readdirSync(DIR).map((f) => join(DIR, f)), "app/(studio)/agent/page.tsx", "app/(studio)/agent/loading.tsx"];
const all = files.map((f) => [f, read(f)] as const);

describe("R1410 nav: /agent is everywhere the studio lists its pages", () => {
  test("sidebar, rail, dock, phone title", () => {
    expect(MAIN.some((m) => m.href === "/agent" && m.label === "Agent")).toBe(true);
    expect(ANIM["/agent"]).toBeTruthy();
    expect(pageTitle("/agent")).toBe("Agent");
  });
  test("phone drawer for owners and teammates, not the full tab bar", async () => {
    const { drawerItems } = await import("../components/shell/MobileDrawer");
    for (const t of [false, true]) expect(drawerItems(t).map((i) => i.href)).toContain("/agent");
    expect(TAB_PAGES).not.toContain("/agent");
  });
  test("app More sheet, command palette, app bar title", () => {
    expect(read("components/shell/AppChrome.tsx")).toContain('{ href: "/agent", label: "Agent", icon: Bot');
    expect(read("components/shell/CommandPalette.tsx")).toContain('href: "/agent" }');
    expect(appTitle("/agent").title).toBe("Agent");
  });
  test("middleware guards it with a session, hosts keep it, the worker and app-path lists know it", () => {
    expect(STUDIO_PATHS).toContain("/agent");
    expect(read("middleware.ts")).toContain('"/approvals", "/agent", "/live", "/accounts"'); // R1479: /live sits between
    expect(STUDIO_RE.test("/agent")).toBe(true);
    expect(STUDIO_RE.test("/agents")).toBe(false);
    expect(APP_ROOTS).toContain("agent");
    expect(isAppPath("/agent")).toBe(true);
    expect(read("public/sw.js")).toMatch(/const STUDIO = \/\^\\\/\([^)]*\|agent\|/);
  });
});

describe("R1410 /agent page follows the studio design rules", () => {
  test("server page: session user, homeView first paint, no client values", () => {
    const page = read("app/(studio)/agent/page.tsx");
    expect(page).toContain('export const dynamic = "force-dynamic"');
    expect(page).toContain("(await getCurrentUser())!");
    expect(page).toContain("homeView(user)");
    expect(page).not.toContain('"use client"');
    expect(read("app/(studio)/agent/loading.tsx")).toContain('frame="page-frame pb-20 pt-8 lg:pt-12"');
  });
  test("st-title, hairline cards, 44px targets", () => {
    // R1572: one slim header row; the page title no longer takes a display line.
    expect(read(`${DIR}/AgentHeader.tsx`)).toContain('<h1 className="shrink-0 text-[17px] font-semibold tracking-tight">Agent</h1>');
    expect(read(`${DIR}/bits.tsx`)).toContain('rounded-[24px] bg-card hairline');
    expect(read(`${DIR}/bits.tsx`)).toContain("touch:min-h-11");
  });
  test("no bare border-border, no active:scale, no em dashes, no hype", () => {
    for (const [f, s] of all) {
      expect({ f, bare: /\bborder-border(?!\/)/.test(s) }).toEqual({ f, bare: false });
      expect({ f, scale: /\bactive:scale-/.test(s) }).toEqual({ f, scale: false });
      expect({ f, dash: s.includes("\u2014") }).toEqual({ f, dash: false });
      expect({ f, hype: /AI-powered/i.test(s) }).toEqual({ f, hype: false });
    }
  });
  test("icon-only buttons are labelled", () => {
    expect(read(`${DIR}/Composer.tsx`)).toContain("aria-label={`Remove ${f.name}`}");
    expect(read(`${DIR}/AgentHeader.tsx`)).toContain('aria-label="Agent settings"');
  });
  test("the Stop button is rendered in every state, and confirms first", () => {
    const view = read(`${DIR}/AgentView.tsx`);
    // R1572: the loading/error state, and one header element shared by the locked page and the workspace.
    expect(view.match(/<AgentHeader\s/g)?.length).toBe(2);
    expect(view.match(/\{header\}/g)?.length).toBe(2);
    const header = read(`${DIR}/AgentHeader.tsx`);
    expect(header).toContain('variant="danger"');
    expect(header).toContain("data-agent-stop");
    expect(header).toContain("<ConfirmDialog");
    expect(header).toContain("Also unschedule posts the agent scheduled");
    expect(header).toContain("unscheduleAgentPosts: unschedule");
    // Reactivate only for owners and managers.
    expect(header).toMatch(/canDecide \? \(\s*<Button[^>]*onClick=\{reactivate\}/);
  });
  test("video frames come from Create's reader, not a copy", () => {
    const run = read(`${DIR}/RunCard.tsx`);
    expect(run).toContain('import { readFrames } from "@/components/create/frame"');
    expect(run).toContain('json: { kind: "frames", frames, duration }');
    expect(run).toContain("Keep it open");
  });
  test("plan answers open the upgrade popup", () => {
    expect(read(`${DIR}/bits.tsx`)).toContain('offerUpgrade(e.message, "agent")');
  });
});

describe("R1410 polling stops on final states", () => {
  test("only planning, queued and running poll, and only while visible", () => {
    const polls = RUN_STATUSES.filter((s) => shouldPoll(s, true));
    expect(polls).toEqual(["planning", "queued", "running"]);
    for (const s of RUN_FINAL) expect(shouldPoll(s, true)).toBe(false);
    for (const s of ["paused", "awaiting_approval", "awaiting_info"] as RunStatus[]) expect(shouldPoll(s, true)).toBe(false);
    expect(shouldPoll("running", false)).toBe(false);
    expect(shouldPoll(null, true)).toBe(false);
  });
  test("the view polls through shouldPoll with the visibility flag", () => {
    const view = read(`${DIR}/AgentView.tsx`);
    expect(view).toContain("shouldPoll(status, visible)");
    expect(view).toContain("/advance");
    expect(view).toContain("visibilitychange");
  });
});

const cell = (state: CapabilityCell["state"], reason = state): CapabilityCell => ({ state, reason });
const caps = (over: Partial<Record<Capability, CapabilityCell>> = {}) =>
  Object.fromEntries(CAPABILITIES.map((c) => [c, over[c] ?? cell("unavailable", "Not offered")])) as Record<Capability, CapabilityCell>;
const acct = (o: Partial<AccountCapsView>): AccountCapsView => ({ accountId: "a1", platform: "instagram", handle: "me", displayName: null, avatarUrl: null, practice: false, status: "connected", caps: caps(), ...o });

describe("R1410 composer account chips", () => {
  test("usable when at least one capability is on", () => {
    expect(accountChip(acct({ caps: caps({ publish_video: cell("enabled", "") }) }))).toEqual({ disabled: false, hint: null });
  });
  test("reconnect first, then credits, then the platform", () => {
    expect(accountChip(acct({ status: "needs_reconnect", caps: caps({ publish_video: cell("reconnect", "Reconnect Instagram") }) }))).toEqual({ disabled: true, hint: "Reconnect Instagram" });
    expect(accountChip(acct({ caps: caps({ publish_text: cell("out_of_credits", "X credits are used up"), publish_video: cell("unavailable", "No") }) }))).toEqual({ disabled: true, hint: "X credits are used up" });
    expect(accountChip(acct({}))).toEqual({ disabled: true, hint: "Not offered" });
  });
  test("an account that works but has no credits for reads says so", () => {
    expect(accountChip(acct({ caps: caps({ schedule: cell("enabled"), read_comments: cell("out_of_credits", "Out of X credits") }) }))).toEqual({ disabled: false, hint: "Out of X credits" });
  });
});

const settings = (o: Partial<SettingsView> = {}): SettingsView => ({
  enabled: true,
  replyMode: "approval",
  permissions: { accounts: [], platforms: [], drafts: true, publishing: true, commentReplies: true, dmReplies: false, dmAutopilot: false, replyCategories: ["greeting"] },
  hours: null,
  maxActionsDay: 20,
  maxRepliesDay: 50,
  stoppedAt: null,
  stopReason: null,
  updatedAt: null,
  ...o,
});
const access = { ok: true, code: "ok" as const, aiOn: true };

describe("R1410 status words", () => {
  test("stopped wins, then access, then the run", () => {
    expect(agentPill({ settings: settings({ stoppedAt: "2026-12-09T00:00:00Z" }), access, run: { status: "running" } }).label).toBe("Stopped");
    expect(agentPill({ settings: settings(), access: { ok: false, code: "not_on_plan" }, run: null }).label).toBe("Not on your plan");
    expect(agentPill({ settings: settings(), access, run: { status: "awaiting_approval" } }).label).toBe("Waiting for your approval");
    expect(agentPill({ settings: settings({ enabled: false }), access, run: null }).label).toBe("Off");
    expect(agentPill({ settings: settings(), access, run: null })).toEqual({ label: "Ready", tone: "ok" });
  });
  test("locked only when the plan or AI is off", () => {
    expect(isLocked({ ok: false, code: "not_on_plan", aiOn: true })).toBe(true);
    expect(isLocked({ ok: true, code: "ok", aiOn: false })).toBe(true);
    expect(isLocked({ ok: false, code: "runs_used_up", aiOn: true })).toBe(false);
    expect(isLocked({ ok: false, code: "stopped", aiOn: false })).toBe(false);
  });
});

describe("R1410 approvals show the exact payload", () => {
  const post = { targets: [{ platform: "instagram", accountId: "acc", caption: "Hello", hashtags: ["a", "#b"] }, { platform: "youtube", title: "T", caption: "D" }], mediaIds: ["m1"], when: "2026-12-10T13:30:00Z" };
  test("every field appears, ids as counts", () => {
    const rows = previewRows(post);
    expect(rows).toContainEqual({ label: "Instagram · Caption", value: "Hello" });
    expect(rows).toContainEqual({ label: "Instagram · Hashtags", value: "#a #b" });
    expect(rows).toContainEqual({ label: "YouTube · Title", value: "T" });
    expect(rows).toContainEqual({ label: "Media", value: "1 file" });
    expect(rows).toContainEqual({ label: "When", value: "2026-12-10T13:30:00Z", kind: "datetime" });
    expect(rows.some((r) => r.value === "acc")).toBe(false);
  });
  test("machine values read as words, nothing dropped", () => {
    const rows = previewRows({ mode: "schedule", when: "2026-12-10T12:30:00.000Z", format: "photo", targets: [{ platform: "instagram", practice: true, firstComment: "" }], note: "at 6", other: "2026-12-10T12:30:00+05:30", at: "soon" });
    expect(rows).toEqual([
      { label: "Mode", value: "Schedule for later" },
      { label: "When", value: "2026-12-10T12:30:00.000Z", kind: "datetime" },
      { label: "Format", value: "Photo" },
      { label: "Instagram · Platform", value: "Instagram" },
      { label: "Instagram · Practice", value: "Yes" },
      { label: "Note", value: "at 6" },
      { label: "Other", value: "2026-12-10T12:30:00+05:30", kind: "datetime" },
      { label: "At", value: "soon" },
    ]);
    expect(previewRows({ mode: "now", practice: false })).toEqual([{ label: "Mode", value: "Publish now" }, { label: "Practice", value: "No" }]);
    expect(previewRows({ mode: "draft", format: "carousel" })).toEqual([{ label: "Mode", value: "Save as draft" }, { label: "Format", value: "Carousel" }]);
    expect(previewRows({ mode: "later" })).toEqual([{ label: "Mode", value: "later" }]);
  });
  test("the card renders a date-time row through the local When formatter", () => {
    const s = read(`${DIR}/ApprovalCard.tsx`);
    expect(s).toContain('r.kind === "datetime" ? <When at={r.value} long /> : r.value');
    const b = read(`${DIR}/bits.tsx`);
    expect(b).toContain("useSyncExternalStore(never, () => true, () => false)");
    expect(b).toContain('weekday: "short", day: "numeric", month: "short", year: "numeric"');
  });
  test("edit changes only the words at their paths", () => {
    const f = editableFields(post);
    expect(f.map((x) => x.label)).toEqual(["Instagram · Caption", "YouTube · Title", "YouTube · Caption"]);
    const next = applyEdits(post, [{ path: f[0]!.path, value: "Hi" }]);
    expect(next.targets[0]!.caption).toBe("Hi");
    expect(post.targets[0]!.caption).toBe("Hello");
    expect(next.mediaIds).toEqual(["m1"]);
    expect(editableFields({ commentId: "c", text: "Thanks!" })).toEqual([{ path: ["text"], label: "Text", value: "Thanks!" }]);
  });
  test("expired is said, whatever the stored status", () => {
    const now = Date.parse("2026-12-09T10:00:00Z");
    expect(approvalState({ status: "pending", expiresAt: "2026-12-09T09:00:00Z" }, now)).toBe("expired");
    expect(approvalState({ status: "pending", expiresAt: "2026-12-09T11:00:00Z" }, now)).toBe("open");
    expect(approvalState({ status: "expired", expiresAt: null }, now)).toBe("expired");
    expect(approvalState({ status: "approved", expiresAt: null }, now)).toBe("closed");
  });
  test("the comment being answered comes from the context", () => {
    expect(originalText({ inboxItemId: "i", comment: "Where do I buy?", author: "sam" })).toEqual({ text: "Where do I buy?", author: "sam" });
    expect(originalText(null)).toBeNull();
  });
});

describe("R1410 F3 an unconfirmed reply is never re-sent without a yes", () => {
  test("not unconfirmed: a plain send", () => {
    expect(resendPlan({ unconfirmed: false, platform: "instagram", status: "drafted" })).toEqual({ warn: null, sendLabel: "Send reply", confirm: false, canSend: true });
    expect(resendPlan({ unconfirmed: null, platform: "instagram", status: "failed" })).toEqual({ warn: null, sendLabel: "Send reply", confirm: false, canSend: true });
  });
  test("unconfirmed and failed: warning, Send again behind a confirm", () => {
    const p = resendPlan({ unconfirmed: true, platform: "instagram", status: "failed" });
    expect(p).toEqual({ warn: "We couldn't confirm your last reply reached Instagram. Check the post there before you send again.", sendLabel: "Send again", confirm: true, canSend: true });
  });
  test("unconfirmed and not failed: no send at all, only resolve", () => {
    for (const status of ["drafted", "new", "escalated", "replied"]) {
      const p = resendPlan({ unconfirmed: true, platform: "instagram", status });
      expect(p.canSend).toBe(false);
      expect(p.confirm).toBe(false);
      expect(p.warn).toBe("An earlier send may still be going through. Check the platform, then resolve this.");
    }
  });
  test("the panel hides the reply box and send button when canSend is false, keeps Mark done and Ignore", () => {
    const s = read(`${DIR}/InboxPanel.tsx`);
    expect(s).toContain("{plan.canSend && <Textarea");
    expect(s).toContain("{plan.canSend && <Button");
    expect(s).toContain("if (known.canSend) setAskResend(true);");
    expect(s).not.toContain('from "@/lib/agent/community"');
    expect(s).toMatch(/\n            <button type="button" className=\{SMALL_BTN\} disabled=\{!!busy\} onClick=\{\(\) => act\("resolve"\)\}>Mark done<\/button>/);
    expect(s).toContain('onClick={() => act("ignore")}>Ignore</button>');
  });
  test("a 409 UNCONFIRMED answer is recognised, other errors are not", () => {
    expect(isUnconfirmedAnswer({ status: 409, code: "UNCONFIRMED" })).toBe(true);
    expect(isUnconfirmedAnswer({ status: 409, code: "ALREADY_ANSWERING" })).toBe(false);
    expect(isUnconfirmedAnswer(null)).toBe(false);
  });
  test("the panel asks through ConfirmDialog and only then sends confirmResend", () => {
    const s = read(`${DIR}/InboxPanel.tsx`);
    expect(s).toContain("<ConfirmDialog");
    expect(s).toContain("{ text: text.trim(), confirmResend: true }");
    expect(s).toContain('onConfirm={() => void act("send", true)}');
    expect(s).toContain("isUnconfirmedAnswer(e)");
    expect(s).toContain('act("resolve")');
  });
});

describe("R1410 QA a notification link opens its run, Recent runs always reachable", () => {
  const r = (id: string, status: RunStatus) => ({ id, status });
  test("only an id-shaped ?run= is used", () => {
    expect(linkedRunId("cmabc123xyz0001")).toBe("cmabc123xyz0001");
    expect(linkedRunId(["cmabc123xyz0001", "other"])).toBe("cmabc123xyz0001");
    for (const bad of [undefined, null, "", "short", "../../x/abcdefgh", "a b c d e f g h", "x".repeat(65)]) expect(linkedRunId(bad)).toBeNull();
  });
  test("the linked or tapped run is kept over the active run, even when it is finished", () => {
    expect(shownRun(r("L", "awaiting_info"), r("A", "running"), "L")).toEqual(r("L", "awaiting_info"));
    expect(shownRun(r("L", "completed"), r("A", "running"), "L")).toEqual(r("L", "completed"));
  });
  test("without a pin a finished run gives way to the active one, a working one stays", () => {
    expect(shownRun(r("C", "completed"), r("A", "running"), null)).toEqual(r("A", "running"));
    expect(shownRun(r("C", "awaiting_info"), r("A", "running"), null)).toEqual(r("C", "awaiting_info"));
    expect(shownRun(null, r("A", "running"), null)).toEqual(r("A", "running"));
    expect(shownRun(r("A", "running"), r("A", "awaiting_approval"), "A")).toEqual(r("A", "awaiting_approval"));
    expect(shownRun(r("C", "completed"), null, null)).toEqual(r("C", "completed"));
  });
  test("the page reads ?run= and the list is not gated on an empty card", () => {
    const page = read("app/(studio)/agent/page.tsx");
    expect(page).toContain("linkedRun={linkedRunId(run)}");
    const v = read(`${DIR}/AgentView.tsx`);
    expect(v).toContain("if (linkedRun) void open(linkedRun, true);");
    expect(v).toContain("shownRun(r, h.activeRun, pinned.current)");
    expect(v).not.toContain("!run && home.runs.length > 0");
    // R1572: one history of chats; a run is reached through its chat (or its ?run= link), never a second list.
    expect(v).not.toContain("runs={home.runs}");
    const h = read(`${DIR}/HistoryPanel.tsx`);
    expect(h).not.toContain("Recent tasks");
    expect(v).toContain("if (v.conversationId && v.conversationId !== convRef.current) openConvRef.current(v.conversationId);");
  });
});

describe("R1410 QA columns never grow past their track", () => {
  test("both AgentView columns and the page grid carry an explicit minmax(0,...) track", () => {
    const v = read(`${DIR}/AgentView.tsx`);
    // R1572: a flex row of fixed-width side panels; the conversation is the min-w-0 flex-1 column between them.
    expect(v).toContain('<section aria-label="Conversation" className="relative flex min-h-0 min-w-0 flex-1 flex-col');
    expect(v).toContain('className={cn("flex w-[264px] shrink-0 flex-col');
    expect(v).toContain('className={cn("flex w-[320px] shrink-0 flex-col');
    const core = read(`${DIR}/agent-core.ts`);
    const cols = [...core.matchAll(/return "(xl:grid-cols-\[[^"]+\])"/g)].map((m) => m[1]!);
    expect(cols.length).toBe(4);
    for (const c of cols) expect(c).toContain("_minmax(0,1fr)_");
  });
  test("no content grid in components/agent is left with an auto track", () => {
    for (const [f, s] of all.filter(([f]) => f.startsWith(DIR))) {
      for (const m of s.matchAll(/className="([^"]*)"/g)) {
        const t = m[1]!.split(/\s+/);
        if (!t.includes("grid") || t.includes("place-items-center")) continue;
        expect([f, t.some((x) => x.startsWith("grid-cols-"))]).toEqual([f, true]);
      }
      expect([f, /grid-cols-\[[^\]]*(?<!minmax\(0,)1fr/.test(s)]).toEqual([f, false]);
    }
  });
});

describe("R1410 small helpers", () => {
  test("unwrap and runOf read both answer shapes", () => {
    const run = { id: "r", steps: [] };
    expect(runOf({ run })).toEqual(run as never);
    expect(runOf(run)).toEqual(run as never);
    expect(runOf({ ok: true })).toBeNull();
    expect(unwrap<{ a: number }>({ settings: { a: 1 } }, "settings")).toEqual({ a: 1 });
  });
  test("settings PATCH carries only what changed", () => {
    const a = settings();
    expect(settingsPatch(a, a)).toEqual({});
    expect(settingsPatch(a, { ...a, replyMode: "suggest" })).toEqual({ replyMode: "suggest" });
    const p = { ...a.permissions, dmReplies: true };
    expect(settingsPatch(a, { ...a, permissions: p })).toEqual({ permissions: p });
  });
  test("usage, clocks, client keys", () => {
    expect(usageLine(3, 10)).toBe("3 of 10");
    expect(usageLine(0, 0)).toBe("Not on your plan");
    expect(usagePct(15, 10)).toBe(100);
    expect(validClock("09:30")).toBe(true);
    expect(validClock("24:00")).toBe(false);
    expect(newClientKey(() => "x", 0)).toBe("ui-0-x");
    expect(newClientKey()).not.toBe(newClientKey());
  });
});

describe("step outcome note", () => {
  test("a step that ended another way never repeats what its tool last reported", () => {
    expect(outcomeNote("skipped", "needs_approval")).toBeNull();
    expect(outcomeNote("cancelled", "waiting")).toBeNull();
    expect(outcomeNote("done", "needs_client")).toBeNull();
    expect(outcomeNote("done", "ok")).toBeNull();
    expect(outcomeNote("running", null)).toBeNull();
  });
  test("a live or failed step keeps its note", () => {
    expect(outcomeNote("waiting_approval", "needs_approval")).toBe("needs_approval");
    expect(outcomeNote("waiting", "needs_info")).toBe("needs_info");
    expect(outcomeNote("blocked", "not_supported")).toBe("not_supported");
    expect(outcomeNote("failed", "failed")).toBe("failed");
    expect(outcomeNote("ready", "rate_limited")).toBe("rate_limited");
  });
  test("the run card goes through outcomeNote, never the raw outcome", () => {
    const src = readFileSync(join(import.meta.dir, "..", "components", "agent", "RunCard.tsx"), "utf8");
    expect(src).toContain("outcomeNote(step.status, step.outcome)");
    expect(src).not.toContain("OUTCOME_LABEL[step.outcome]");
  });
});

describe("R1410 QA a decision in the run card updates the lists beside it", () => {
  test("the run card hands its changes to a handler that also reloads approvals, the badge and recent runs", () => {
    const src = readFileSync(join(import.meta.dir, "..", "components", "agent", "AgentView.tsx"), "utf8");
    expect(src).toMatch(/const onRun = \(next: RunView\) => \{\s*setRun\(next\);\s*void refresh\(\);\s*\};/);
    expect(src).toContain("onRun={onRun}");
    expect(src).not.toContain("onRun={setRun}");
  });
});
