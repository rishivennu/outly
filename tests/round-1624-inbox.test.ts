/** R1624 Inbox: one profile bar for both tabs, list orders, narrowed loads, badges per account and reply safety. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { clampList, commentScope, isInboxSort, LIST_DEFAULT, LIST_MAX, LIST_MIN, mergeComments, messageScope, shiftCounts, sortItems, threadNeedsReply, type CommentData, type InboxSort } from "@/lib/inbox-core";
import { inList, keptDmView, listQuery, visibleThreads } from "@/components/inbox/messages/status";
import { inboxReason, waitingByAccount } from "@/components/inbox/InboxView";
import { leaveSend, readSend, writeSend } from "@/components/inbox/sends";
import type { InboxAccount, InboxComment } from "@/lib/inbox";
import type { DmProfile, ThreadView } from "@/lib/messages/service";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const iso = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

const comment = (id: string, accountId: string, minute: number, extra: Partial<InboxComment> = {}) =>
  ({ id, targetId: `t-${accountId}`, accountId, platform: "instagram", authorName: "@fan", text: id, createdAt: iso(minute), canReply: true, read: null, archived: false, hidden: false, replies: [], owner: [], ...extra }) as unknown as InboxComment;
const account = (id: string, extra: Partial<InboxAccount> = {}) => ({ id, platform: "instagram", name: id, handle: `@${id}`, avatar: null, connected: true, username: id, status: "connected", ...extra }) as InboxAccount;
const data = (comments: InboxComment[], extra: Partial<CommentData> = {}): CommentData => ({ comments, errors: [], targets: 1, ...extra });
const thread = (id: string, accountId: string, minute: number, extra: Partial<ThreadView> = {}) =>
  ({ id, accountId, platform: "instagram", lastMessageAt: iso(minute), unread: 0, snippet: "You: ok", canReply: true, archivedAt: null, participantName: id, participantHandle: null, ...extra }) as ThreadView;
const profile = (id: string, extra: Partial<DmProfile> = {}): DmProfile => ({ id, platform: "instagram", username: id, displayName: null, avatar: null, status: "connected", ...extra });

describe("one reply, sent once", () => {
  test("a reply on its way is still on its way after leaving the comment and coming back", () => {
    writeSend("k1", { busy: true, state: "idle", err: null, waitUntil: 0 });
    leaveSend("k1");
    expect(readSend("k1").busy).toBe(true);
    expect(readSend("k2").busy).toBe(false);
    writeSend("k1", { busy: false, state: "failed", err: "No" });
    expect(readSend("k1")).toMatchObject({ busy: false, state: "failed", err: "No" });
    leaveSend("k1");
    expect(readSend("k1").state).toBe("idle");
  });
  test("a reply nobody could confirm keeps its warning, and a rate limit keeps holding the button", () => {
    writeSend("k3", { state: "unsure", err: "check first" });
    leaveSend("k3");
    expect(readSend("k3").state).toBe("unsure");
    writeSend("k4", { state: "failed", waitUntil: 5_000 });
    leaveSend("k4", 4_000);
    expect(readSend("k4").waitUntil).toBe(5_000);
    leaveSend("k4", 6_000);
    expect(readSend("k4").waitUntil).toBe(0);
  });
});

describe("list orders", () => {
  type Row = { id: string; m: number; unread?: boolean; waiting?: boolean };
  const rows: Row[] = [
    { id: "answered-new", m: 50 },
    { id: "waits-new", m: 40, waiting: true },
    { id: "unread-mid", m: 30, unread: true },
    { id: "waits-old", m: 10, waiting: true, unread: true },
    { id: "answered-old", m: 5 },
  ];
  const read = { key: (r: Row) => r.id, at: (r: Row) => iso(r.m), unread: (r: Row) => !!r.unread, waiting: (r: Row) => !!r.waiting };
  const ids = (s: InboxSort, held: Parameters<typeof sortItems>[3] = null) => sortItems(rows, s, read, held).map((r) => r.id);

  test("newest first is the default order", () => {
    expect(ids("recent")).toEqual(["answered-new", "waits-new", "unread-mid", "waits-old", "answered-old"]);
  });
  test("oldest unanswered: the longest wait first, answered ones after", () => {
    expect(ids("oldest")).toEqual(["waits-old", "waits-new", "answered-new", "unread-mid", "answered-old"]);
  });
  test("unread first and needs reply first, each newest first inside", () => {
    expect(ids("unread")).toEqual(["unread-mid", "waits-old", "answered-new", "waits-new", "answered-old"]);
    expect(ids("needs")).toEqual(["waits-new", "waits-old", "answered-new", "unread-mid", "answered-old"]);
  });
  test("the open item keeps the place it had when it was opened", () => {
    expect(ids("unread", { key: "answered-old", unread: true, waiting: false })[2]).toBe("answered-old");
    expect(ids("needs", { key: "waits-new", unread: false, waiting: false })[0]).toBe("waits-old");
  });
  test("the same moment keeps the given order, and the given list is not changed", () => {
    const same = [{ id: "a", m: 1 }, { id: "b", m: 1 }];
    expect(sortItems(same, "recent", read).map((r) => r.id)).toEqual(["a", "b"]);
    ids("oldest");
    expect(rows[0]!.id).toBe("answered-new");
  });
  test("only the four orders are accepted", () => {
    expect(isInboxSort("needs")).toBe(true);
    for (const v of ["", "newest", null, 3]) expect(isInboxSort(v)).toBe(false);
  });
});

describe("a narrowed load of comments", () => {
  const prev = data([comment("a-old", "a", 3), comment("b1", "b", 2)], { errors: [{ targetId: "t-a", platform: "instagram", postTitle: null, code: "NETWORK", accountId: "a" }, { targetId: "t-b", platform: "instagram", postTitle: null, code: "NETWORK", accountId: "b" }], targets: 5 });
  test("replaces only the accounts that were asked for, though both are on one platform", () => {
    const r = mergeComments(prev, data([comment("a-new", "a", 9)]), ["a"]);
    expect(r.comments.map((c) => c.id)).toEqual(["a-new", "b1"]);
    expect(r.errors.map((e) => e.accountId)).toEqual(["b"]);
    expect(r.targets).toBe(5);
  });
  test("an item of an account that was not asked for is never taken in", () => {
    expect(mergeComments(prev, data([comment("b-other", "b", 9)]), ["a"]).comments.map((c) => c.id)).toEqual(["b1"]);
  });
  test("asked for everything: the answer is the list", () => {
    expect(mergeComments(prev, data([comment("c1", "c", 1)]), []).comments.map((c) => c.id)).toEqual(["c1"]);
  });
  test("what was changed here while the answer was on its way stays: a new state, and a deleted comment stays gone", () => {
    const mine = data([comment("a1", "a", 3, { archived: true })]);
    const r = mergeComments(mine, data([comment("a1", "a", 3), comment("a2", "a", 2)]), ["a"], new Set(["t-a-a1", "t-a-a2"]));
    expect(r.comments.map((c) => [c.id, c.archived])).toEqual([["a1", true]]);
  });
});

describe("what the bar shows in Comments", () => {
  test("two accounts on one platform have their own badge; archived, hidden and answered ones do not count", () => {
    const list = [comment("1", "a", 1), comment("2", "a", 2), comment("3", "b", 3), comment("4", "b", 4, { archived: true }), comment("5", "b", 5, { hidden: true })];
    expect(waitingByAccount(list)).toEqual({ a: 2, b: 1 });
  });
  test("an ended sign-in stays pickable and is said once, with a link for that very account", () => {
    const s = commentScope(data([], { accounts: [account("a"), account("b", { status: "needs_reconnect", connected: false })] }), {}, inboxReason);
    expect(s.accounts.map((a) => [a.id, !!a.issue])).toEqual([["a", false], ["b", true]]);
    expect(s.problems).toHaveLength(1);
    expect(s.problems[0]!.fix!.href).toContain("expect=b");
    expect(s.problems[0]!.fix!.href).toContain("intent=reconnect");
  });
  test("posts that did not load are counted; a passing problem has nothing to fix", () => {
    const e = (n: number) => ({ targetId: `p${n}`, platform: "instagram" as const, postTitle: `Post ${n}`, code: "RATE_LIMITED" as const, accountId: "a" });
    const [p] = commentScope(data([], { accounts: [account("a")], errors: [e(1), e(2)] }), {}, inboxReason).problems;
    expect(p!.what).toStartWith("Comments on 2 posts did not load. ");
    expect(p!.fix).toBeUndefined();
  });
  test("a disconnected account is not in the bar; the server's reasons pass through", () => {
    const why = [{ id: "l", platform: "linkedin" as const, name: "Me", what: "LinkedIn does not give Outlly comments." }];
    const s = commentScope(data([], { accounts: [account("a"), account("z", { status: "disconnected" })], elsewhere: why }), {}, inboxReason);
    expect(s.accounts.map((a) => a.id)).toEqual(["a"]);
    expect(s.elsewhere).toEqual(why);
  });
});

describe("what the bar shows in Messages", () => {
  test("only accounts with messages can be picked; the others say why", () => {
    const s = messageScope([profile("ig"), profile("yt", { platform: "youtube", why: "unsupported" }), profile("fb", { platform: "facebook", why: "off" })], { ig: 3 }, []);
    expect(s.accounts.map((a) => a.id)).toEqual(["ig"]);
    expect(s.elsewhere.map((e) => e.id).sort()).toEqual(["fb", "yt"]);
    expect(s.elsewhere.find((e) => e.id === "yt")!.what).toBe("YouTube does not give Outlly messages.");
    expect(s.counts).toEqual({ ig: 3 });
  });
  test("a missing permission is fixed by reconnecting that account; its neighbour on the same platform is fine", () => {
    const s = messageScope([profile("a"), profile("b")], {}, [{ accountId: "b", platform: "instagram", code: "FORBIDDEN", message: "x" }]);
    expect(s.problems.map((p) => p.id)).toEqual(["b"]);
    expect(s.problems[0]!.what).toBe("Reconnect once to allow messages.");
    expect(s.problems[0]!.fix!.href).toContain("expect=b");
  });
});

describe("conversations follow the picked account ids", () => {
  const list = [thread("one", "a", 3), thread("two", "b", 2, { unread: 1 }), thread("three", "a", 1, { snippet: "price?" })];
  const f = (accounts: string[], view: "needs" | "unread" | "all" | "archived" = "all", sort: InboxSort = "recent") => ({ view, accounts, sort });
  test("two accounts on one platform are never mixed", () => {
    expect(visibleThreads(list, f(["a"]), "", null).map((t) => t.id)).toEqual(["one", "three"]);
    expect(visibleThreads(list, f(["b"]), "", null).map((t) => t.id)).toEqual(["two"]);
    expect(visibleThreads(list, f([]), "", null)).toHaveLength(3);
  });
  test("an open conversation of an account that is not picked is not listed", () => {
    expect(visibleThreads(list, f(["a"]), "", "two").map((t) => t.id)).not.toContain("two");
  });
  test("the order applies inside the view", () => {
    expect(visibleThreads(list, f([], "needs", "oldest"), "", null).map((t) => t.id)).toEqual(["three", "two"]);
  });
  test("the request names account ids", () => {
    expect(listQuery(f(["a", "b"]))).toBe("?account=a%2Cb");
    expect(listQuery(f([], "unread"))).toBe("?view=unread");
  });
  test("what is already loaded for a view", () => {
    const gone = thread("x", "a", 1, { archivedAt: iso(2) });
    expect(inList(gone, f(["a"], "archived"))).toBe(true);
    expect(inList(gone, f(["a"]))).toBe(false);
    expect(inList(list[1]!, f(["a"], "unread"))).toBe(false);
    expect(inList(list[1]!, f(["b"], "unread"))).toBe(true);
  });
  test("the view and the order are kept; a kept platform is dropped", () => {
    expect(keptDmView({ view: "unread", sort: "needs" })).toEqual({ view: "unread", sort: "needs" });
    expect(keptDmView({ view: "all", platform: "facebook" })).toEqual({ view: "all", sort: "recent" });
    expect(keptDmView({ view: "spam" })).toBeNull();
  });
});

describe("badges after one conversation changes here", () => {
  const counts = { needs: { a: 2, b: 1 }, unread: { a: 1 }, archived: {} };
  test("answering takes one off that account only", () => {
    const was = thread("t", "a", 1, { unread: 1, snippet: "hi" });
    expect(shiftCounts(counts, was, { ...was, unread: 0, snippet: "You: hello" })).toEqual({ needs: { a: 1, b: 1 }, unread: { a: 0 }, archived: {} });
  });
  test("archiving moves it to the archived count; nothing goes below zero", () => {
    const was = thread("t", "b", 1, { unread: 1, snippet: "hi" });
    expect(shiftCounts(counts, was, { ...was, archivedAt: iso(5) })).toEqual({ needs: { a: 2, b: 0 }, unread: { a: 1, b: 0 }, archived: { b: 1 } });
  });
  test("waiting: they wrote last and Meta still allows an answer, or it is unread", () => {
    expect(threadNeedsReply({ unread: 0, snippet: "hi", canReply: true })).toBe(true);
    expect(threadNeedsReply({ unread: 0, snippet: "hi", canReply: false })).toBe(false);
    expect(threadNeedsReply({ unread: 0, snippet: "You: hi", canReply: true })).toBe(false);
  });
});

test("the list width stays between its limits, and junk is the default", () => {
  expect([clampList(100), clampList(450.4), clampList(9_999)]).toEqual([LIST_MIN, 450, LIST_MAX]);
  for (const v of [null, "500", Number.NaN]) expect(clampList(v)).toBe(LIST_DEFAULT);
});

describe("reply safety and wiring", () => {
  test("both send the account they show, and the server checks it before anything goes out", () => {
    expect(src("components/inbox/InboxView.tsx")).toContain("accountId: comment.accountId");
    expect(src("components/inbox/MessagesView.tsx")).toContain("accountId: thread.accountId");
    const c = src("lib/inbox.ts");
    const reply = c.slice(c.indexOf("export async function replyToComment("));
    expect(reply.match(/assertAccount\(accountId, acct\.id, scope\);/g)?.length).toBe(2);
    expect(reply.indexOf("assertAccount(")).toBeLessThan(reply.indexOf("assertReplyFits("));
    expect(c).toContain('throw new HttpError(409, WRONG_ACCOUNT, "WRONG_ACCOUNT")');
    const m = src("lib/messages/service.ts");
    const dm = m.slice(m.indexOf("export async function replyToThread("));
    expect(dm.indexOf("accountId !== t.accountId")).toBeGreaterThan(0);
    expect(dm.indexOf("accountId !== t.accountId")).toBeLessThan(dm.indexOf('"NOT_CONNECTED"'));
  });
  test("both lists read ?account= inside what the person may see, and ?platform= still works", () => {
    for (const p of ["app/api/inbox/route.ts", "app/api/messages/route.ts"]) {
      expect(src(p)).toContain("pickInScope(asked, user.scope)");
      expect(src(p)).toContain('sp.get("platform")');
    }
  });
  test("one pick for the page, and a newer pick cancels the request before it", () => {
    expect(src("components/inbox/InboxView.tsx")).toContain('useProfilePick("inbox", everyone)');
    for (const p of ["components/inbox/InboxView.tsx", "components/inbox/MessagesView.tsx"]) {
      expect(src(p)).toContain("signal: turn.signal");
      expect(src(p)).toContain("if (!turn.live()) return;");
    }
  });
  test("the two panes resize with a keyboard too", () => {
    const r = src("components/inbox/ListResizer.tsx");
    for (const s of ['role="separator"', "aria-valuenow", "ArrowLeft", "Home", "End", "onDoubleClick"]) expect(r).toContain(s);
  });
  test("no em or en dashes in the new files", () => {
    for (const p of ["lib/inbox-core.ts", "components/inbox/ViewBar.tsx", "components/inbox/ListResizer.tsx", "components/inbox/drafts.ts", "components/inbox/messages/status.ts"]) expect(src(p)).not.toMatch(/[\u2013\u2014]/);
  });
});
