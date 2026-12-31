/** R1628: the access card, the writing card and the caption review render what they must, with words for every state. */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccessNeed, AccountCapsView, OperationView, TaskView } from "../lib/agent/views";
import { TaskCard } from "../components/agent/TaskCard";

const account = (id: string, state: AccessNeed["accounts"][number]["state"], platform = "youtube") => ({ id, platform, handle: "brightmindstelugu", name: null, state, required: true });
const access = (accounts: AccessNeed["accounts"]): AccessNeed => ({ op: "edit_captions", action: "rewrite_captions", what: "Rewrite scheduled captions in Tenglish", unchanged: ["publishing times"], accounts });
const op = (x: Partial<OperationView> = {}): OperationView =>
  ({ id: "op1", kind: "rewrite_captions", what: "Rewrite scheduled captions in Tenglish", scope: "Scheduled posts · all dates", risk: "reversible", status: "preview", counts: { posts: 3, total: 3, done: 0, pending: 3, changed: 0, already: 0, flagged: 0, skipped: 0, failed: 0 }, platforms: ["instagram", "youtube"], accounts: ["@brightmindstelugu"], unchanged: ["publishing times"], examples: [], canUndo: false, canRetry: false, undo: null, truncated: false, editable: true, rev: "r1", createdAt: "2026-12-30T00:00:00.000Z", finishedAt: null, ...x }) as OperationView;
const task = (x: Partial<TaskView>): TaskView => ({ id: "t1", conversationId: "c1", status: "needs_permission", statusLabel: "Waiting for permissions", action: "rewrite_captions", objective: "change captions to tenglish", question: null, replies: [], scope: null, operation: null, list: null, note: null, error: null, createdAt: "2026-12-30T00:00:00.000Z", updatedAt: "2026-12-30T00:00:00.000Z", ...x }) as TaskView;
const draw = (t: TaskView, o: { canDecide?: boolean; accounts?: AccountCapsView[] } = {}) => renderToStaticMarkup(createElement(TaskCard, { task: t, disabled: false, canDecide: o.canDecide ?? true, accounts: o.accounts ?? [], onTask: () => {}, onSay: () => {}, onScope: () => {}, onGrant: () => {} } as never));

describe("R1628 the access card", () => {
  test("a connected account without permission: named, with one way on", () => {
    const html = draw(task({ access: access([account("yt1", "agent_denied")]) }));
    for (const t of ["data-agent-access-card", "Rewrite scheduled captions in Tenglish", "@brightmindstelugu", "Permission required", "Allow access", "Cancel"]) expect(html).toContain(t);
    expect(html).not.toContain("Reconnect");
    expect(html).not.toContain("not selected");
  });

  test("a sign-in that ran out offers Reconnect and no permission button", () => {
    const html = draw(task({ access: access([account("yt1", "expired")]) }));
    expect(html).toMatch(/<a href="[^"]*youtube[^"]*"[^>]*>Reconnect<\/a>/);
    expect(html).toContain("Check again");
    expect(html).not.toContain("Allow access");
  });

  test("an editor sees what is needed and who can give it, never the button", () => {
    const html = draw(task({ access: access([account("yt1", "agent_denied")]) }), { canDecide: false });
    expect(html).toContain("@brightmindstelugu");
    expect(html).not.toContain("Allow access");
  });
});

describe("R1628 writing, then the review", () => {
  test("while captions are written the card counts them and has no approval", () => {
    const html = draw(task({ status: "planning", statusLabel: "Preparing", operation: op({ status: "preparing", counts: { ...op().counts, pending: 1, writing: 2 } }) }));
    expect(html).toContain("Writing captions");
    expect(html).not.toContain("Approve");
  });

  test("the review names the change, its platforms and what stays, and has one approval", () => {
    const html = draw(task({ status: "awaiting_approval", statusLabel: "Waiting for approval", operation: op() }));
    for (const t of ["data-agent-caption-review", "Review caption changes", "Instagram", "YouTube", "Stays as it is: publishing times.", "Approve caption changes"]) expect(html).toContain(t);
    expect(html.match(/Approve caption changes/g)).toHaveLength(1);
  });

  test("captions that couldn't be written, and accounts held back, each have their own next step", () => {
    const html = draw(
      task({ status: "awaiting_approval", statusLabel: "Waiting for approval", access: access([account("yt1", "agent_denied")]), operation: op({ counts: { ...op().counts, pending: 1, blocked: 1, skipped: 1 }, result: { restricted: 1, reasons: [{ code: "not_written", posts: 1 }] } as never }) }),
    );
    expect(html).toContain("Try writing again");
    expect(html).toContain("Allow access");
  });
});
