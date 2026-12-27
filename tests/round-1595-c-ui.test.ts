/** R1595 lane C: the v2 card parts render what the spec lists, with words (not colour) for every state, and the task card uses them. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TargetRow } from "../lib/agent/contract";
import type { TaskView } from "../lib/agent/views";
import { ScheduledList } from "../components/agent/ScheduledList";
import { CaptionSummary } from "../components/agent/CaptionSummary";
import { AccountActionChip } from "../components/agent/AccountActionChip";
import { DiagnosticsPanel } from "../components/agent/DiagnosticsPanel";
import { TaskCard } from "../components/agent/TaskCard";
import { accountChip, cardKind, type TaskCards } from "../components/agent/task-card-core";

const ROOT = join(import.meta.dir, "..");
const row = (i: number, o: Partial<TargetRow> = {}): TargetRow => ({
  postId: `p${i}`,
  targetId: `t${i}`,
  platform: "instagram",
  accountId: "a1",
  handle: "brand_main",
  scheduledAt: "2027-01-02T03:30:00.000Z",
  status: "pending",
  title: `Post ${i}`,
  thumbnailUrl: `/thumb/${i}.jpg`,
  contentType: "reel",
  caption: { state: i % 2 ? "placeholder_series" : "ok", field: "caption", length: 12, seriesTag: i % 2 ? "Part 1 of 10" : null },
  ...o,
});
const label = (p: string) => p;

describe("ScheduledList", () => {
  test("rows: thumbnail, title, a time element with no server-zone text, platform + account, caption badge, Edit link; Show more", () => {
    const html = renderToStaticMarkup(createElement(ScheduledList, { taskId: "task1", titleId: "x", card: { rows: [row(1), row(2)], total: 57, nextCursor: "c2", restricted: [{ accountId: "a2", handle: "brightpixel_studio", count: 45 }], unlinked: 0 } }));
    expect(html).toContain('src="/thumb/1.jpg"');
    expect(html).toContain("Post 1");
    // Server HTML carries only the instant: the date and time are written in the browser, on the viewer's clock.
    expect(html).toContain('<time dateTime="2027-01-02T03:30:00.000Z"></time>');
    expect(html).not.toMatch(/Jan 2|Sat/);
    expect(html).toContain("@brand_main");
    expect(html).toContain("Only a series tag");
    expect(html).toContain("Caption ready");
    expect(html).toContain('href="/create?post=p1"');
    expect(html).toContain('aria-label="Edit Post 1 on Instagram"');
    expect(html).toContain("Show more (2 of 57 shown)");
    expect(html).toContain("45 more scheduled posts are on @brightpixel_studio");
    expect(html).toContain("57 scheduled posts");
  });

  test("the last page has no Show more", () => {
    const html = renderToStaticMarkup(createElement(ScheduledList, { taskId: "task1", titleId: "x", card: { rows: [row(1)], total: 1, nextCursor: null, restricted: [], unlinked: 0 } }));
    expect(html).not.toContain("Show more");
  });
});

describe("CaptionSummary, AccountActionChip, DiagnosticsPanel", () => {
  test("caption summary: six counts and the three actions", () => {
    const html = renderToStaticMarkup(createElement(CaptionSummary, { card: { inspected: 12, missing: 5, generated: 5, preserved: 7, blocked: 0, failed: 0, operationId: "op1", canUndo: true }, busy: false, viewing: false, onView: () => {}, onUndo: () => {} }));
    for (const k of ["inspected", "missing", "generated", "preserved", "blocked", "failed"]) expect(html).toContain(`data-agent-caption-count="${k}"`);
    for (const a of ["View captions", "Open Calendar", "Undo"]) expect(html).toContain(a);
    expect(html).toContain('href="/calendar"');
  });

  test("chips: Grant Access is a button, Reconnect is a link to the connect flow", () => {
    const grant = accountChip({ id: "a2", platform: "instagram", handle: "brightpixel_studio", state: "not_selected" }, label)!;
    expect(renderToStaticMarkup(createElement(AccountActionChip, { chip: grant, onGrant: () => {} }))).toMatch(/<button[^>]*>.*Grant Access<\/button>/);
    const re = accountChip({ id: "a5", platform: "youtube", handle: "brand_yt", state: "needs_reconnect" }, label)!;
    expect(renderToStaticMarkup(createElement(AccountActionChip, { chip: re }))).toContain('href="/api/accounts/youtube/connect?returnTo=%2Fagent"');
  });

  test("diagnostics are collapsed by default, with a 44px summary", () => {
    const html = renderToStaticMarkup(createElement(DiagnosticsPanel, { d: { objective: "retrieve_scheduled", accounts: [], filters: {}, counts: { total: 57 }, correlationId: "cid-12345678" } }));
    expect(html).toMatch(/<details(?![^>]*open)/);
    expect(html).toContain("min-h-11");
    expect(html).toContain("cid-12345678");
  });
});

const task = (cards: TaskCards, o: Partial<TaskView> = {}): TaskView & { cards: TaskCards } => ({
  id: "task1",
  conversationId: "c1",
  status: "completed",
  statusLabel: "Done",
  action: "list",
  objective: "Give me all scheduled posts",
  question: null,
  replies: [],
  scope: null,
  operation: null,
  list: null,
  note: null,
  error: null,
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
  cards,
  ...o,
});

describe("TaskCard picks the v2 card", () => {
  test("cardKind: scheduled, captions, accounts; old tasks without cards are unchanged", () => {
    expect(cardKind(task({ scheduled: { rows: [], total: 0, nextCursor: null, restricted: [], unlinked: 0 } }))).toBe("scheduled");
    expect(cardKind(task({ captions: { inspected: 3, missing: 0, generated: 0, preserved: 3, blocked: 0, failed: 0, operationId: null, canUndo: false } }))).toBe("captions");
    expect(cardKind(task({ resolution: { status: "resolved", accounts: [{ id: "a2", platform: "instagram", handle: "x", state: "not_selected" }], refs: [] } }))).toBe("accounts");
    expect(cardKind(task({ resolution: { status: "ambiguous", accounts: [], candidates: [], refs: [] } }, { status: "awaiting_clarification" }))).toBe("accounts");
    expect(cardKind(task({}))).toBeNull();
    expect(cardKind({ ...task({}), cards: undefined } as unknown as TaskView)).toBeNull();
  });

  test("a scheduled task renders the list with its account step and diagnostics", () => {
    const t = task({
      scheduled: { rows: [row(2)], total: 1, nextCursor: null, restricted: [], unlinked: 0 },
      resolution: { status: "resolved", accounts: [{ id: "a2", platform: "instagram", handle: "brightpixel_studio", state: "not_selected" }], refs: [] },
      diagnostics: { objective: "retrieve_scheduled", accounts: [], filters: {}, counts: {}, correlationId: "cid-12345678" },
    });
    const html = renderToStaticMarkup(createElement(TaskCard, { task: t, disabled: false, canDecide: true, onTask: () => {}, onSay: () => {}, onScope: () => {}, onGrant: () => {} }));
    expect(html).toContain("data-agent-scheduled");
    expect(html).toContain("Grant Access");
    expect(html).toContain("isn&#x27;t allowed to use it yet");
    expect(html).toContain("data-agent-diagnostics");
  });

  test("R1595 review N10: the captions card renders its changes target always (hidden) and its Undo asks first", () => {
    const t = task({ captions: { inspected: 5, missing: 3, generated: 3, preserved: 2, blocked: 0, failed: 0, operationId: "op1", canUndo: true } });
    const html = renderToStaticMarkup(createElement(TaskCard, { task: t, disabled: false, canDecide: true, onTask: () => {}, onSay: () => {}, onScope: () => {} }));
    const controls = /aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(controls).toBe("agent-task-captions-task1");
    expect(html).toMatch(new RegExp(`id="${controls}" hidden=""`));
    const card = readFileSync(join(ROOT, "components/agent/TaskCard.tsx"), "utf8");
    const branch = card.slice(card.indexOf('kind === "captions" && v2?.captions'), card.indexOf('if (kind === "accounts")'));
    expect(branch).toContain("onUndo={() => setAskUndo(true)}");
    expect(branch).toContain("<ConfirmDialog");
    expect(branch).toContain("body={UNDO_BODY}");
    expect(card).not.toContain('act("undo", "/undo", {}, "Put back.")');
  });

  test("source: TaskCard uses the four parts; AgentView wires Grant Access to permissions and Select Account to the pick", () => {
    const card = readFileSync(join(ROOT, "components/agent/TaskCard.tsx"), "utf8");
    for (const c of ["<ScheduledList", "<CaptionSummary", "<AccountActionChip", "<DiagnosticsPanel"]) expect(card).toContain(c);
    const view = readFileSync(join(ROOT, "components/agent/AgentView.tsx"), "utf8");
    expect(view).toContain('onGrant={() => openSettings("permissions")}');
    expect(view).toContain("onPicked={setPicked}");
  });
});
