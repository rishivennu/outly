/**
 * R1481: the pure parts of Threads webhooks (lib/threads/webhook.ts) and auto hide (lib/threads/auto-hide-core.ts),
 * plus the short webhook URL and the setup note.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseThreadsWebhook, replyFrom } from "../lib/threads/webhook";
import { AUTO_HIDE, autoHideAction, cleanWords, EMPTY_RULE, hideHit, parseRule, remember, sweepDue, toUnhide, type HiddenReply } from "../lib/threads/auto-hide-core";
import { routeHost, WEBHOOK_ROUTES } from "../lib/hosts";

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");

// The documented sample (developers.facebook.com/docs/threads/webhooks), field "replies".
const DOC = {
  app_id: "123456",
  topic: "moderate",
  target_id: "78901",
  time: 1723226877,
  subscription_id: "234567",
  has_uid_field: false,
  values: {
    value: { id: "8901234", username: "test_username", text: "Reply", media_type: "TEXT_POST", permalink: "https://www.threads.com/@test_username/post/Pp", replied_to: { id: "567890" }, root_post: { id: "123456", owner_id: "123456", username: "test_username_2" }, shortcode: "Pp", timestamp: "2024-08-07T10:33:16+0000" },
    field: "replies",
  },
};
const value = (extra: Record<string, unknown> = {}) => ({ ...DOC.values.value, ...extra });

describe("parseThreadsWebhook", () => {
  test("the documented replies payload", () => {
    const w = parseThreadsWebhook(DOC);
    expect(w.fields).toEqual(["replies"]);
    expect(w.replies).toEqual([{ ownerId: "123456", ownerUsername: "test_username_2", replyId: "8901234", mediaId: "123456", parentId: "567890", text: "Reply", username: "test_username", sentAt: new Date("2024-08-07T10:33:16Z") }]);
  });
  test("a reply to the post itself has no parent", () => {
    expect(replyFrom(value({ replied_to: { id: "123456" } }))!.parentId).toBeNull();
    expect(replyFrom(value({ replied_to: undefined }))!.parentId).toBeNull();
  });
  test("an array body and the classic Graph shape read the same", () => {
    expect(parseThreadsWebhook([DOC, { ...DOC, values: { field: "replies", value: value({ id: "2" }) } }]).replies.map((r) => r.replyId)).toEqual(["8901234", "2"]);
    const classic = { object: "threads", entry: [{ id: "123456", time: 1723226877, changes: [{ field: "replies", value: DOC.values.value }] }] };
    expect(parseThreadsWebhook(classic).replies.map((r) => r.replyId)).toEqual(["8901234"]);
  });
  test("other fields are noted and ignored; a retry inside one body counts once", () => {
    const w = parseThreadsWebhook([{ values: { field: "delete", value: { id: "1" } } }, { values: { field: "mentions", value: value() } }, { values: { field: "publish", value: {} } }, DOC, DOC]);
    expect(w.fields).toEqual(["delete", "mentions", "publish", "replies"]);
    expect(w.replies).toHaveLength(1);
  });
  test("unknown shapes give nothing, never a throw", () => {
    for (const b of [null, 1, "x", [], {}, { values: null }, { entry: "x" }, { entry: [{ changes: [null, 1] }] }, { values: { field: "replies", value: "x" } }]) expect(parseThreadsWebhook(b).replies).toEqual([]);
  });
  test("missing ids and the owner's own reply are left out", () => {
    expect(replyFrom(value({ id: undefined }))).toBeNull();
    expect(replyFrom(value({ root_post: undefined }))).toBeNull();
    expect(replyFrom(value({ root_post: { id: "123456" } }))).toBeNull();
    expect(replyFrom(value({ username: "Test_Username_2" }))).toBeNull();
  });
  test("no owner id: the username is the fallback", () => {
    const r = replyFrom(value({ root_post: { id: "9", username: "@maya" } }))!;
    expect(r).toMatchObject({ ownerId: null, ownerUsername: "maya", mediaId: "9" });
  });
  test("no timestamp: the delivery time", () => {
    expect(replyFrom(value({ timestamp: undefined }), 1723226877)!.sentAt.getTime()).toBe(1723226877000);
  });
});

describe("auto hide rule", () => {
  const h = (id: string, word: string): HiddenReply => ({ id, mediaId: "m", word, text: "t", author: "a", at: 1 });
  test("whole word or phrase, any case; off matches nothing", () => {
    const rule = { on: true, words: ["scam", "dm me"] };
    expect(hideHit(rule, "This is a SCAM")).toBe("scam");
    expect(hideHit(rule, "Dm  me now")).toBe("dm me");
    expect(hideHit(rule, "scammer here")).toBeNull();
    expect(hideHit({ ...rule, on: false }, "scam")).toBeNull();
    expect(hideHit({ on: true, words: [] }, "scam")).toBeNull();
  });
  test("words are trimmed, deduped, capped at 30 x 60", () => {
    expect(cleanWords([" Scam ", "scam", "", "spam"])).toEqual(["Scam", "spam"]);
    expect(cleanWords(Array.from({ length: 40 }, (_, i) => `w${i}`))).toHaveLength(AUTO_HIDE.words);
    expect(cleanWords(["x".repeat(90)])[0]).toHaveLength(AUTO_HIDE.wordChars);
  });
  test("off shows every reply it hid; a dropped word shows only its own", () => {
    const hidden = [h("1", "scam"), h("2", "Spam")];
    expect(toUnhide({ on: false, words: ["scam"], hidden, checkedAt: null }).map((x) => x.id)).toEqual(["1", "2"]);
    expect(toUnhide({ on: true, words: ["spam"], hidden, checkedAt: null }).map((x) => x.id)).toEqual(["1"]);
    expect(toUnhide({ on: true, words: ["SCAM", "spam"], hidden, checkedAt: null })).toEqual([]);
  });
  test("the list keeps the newest 200, no repeats", () => {
    let list: HiddenReply[] = [];
    for (let i = 0; i < 230; i++) list = remember(list, h(String(i), "w"));
    list = remember(list, h("229", "w"));
    expect(list).toHaveLength(AUTO_HIDE.remembered);
    expect(list[0].id).toBe("229");
    expect(list.filter((x) => x.id === "229")).toHaveLength(1);
  });
  test("a broken or empty stored value is an off rule", () => {
    expect(parseRule(null)).toEqual(EMPTY_RULE);
    expect(parseRule("{nope")).toEqual(EMPTY_RULE);
    expect(parseRule(JSON.stringify({ on: "yes", words: [1, "a"], hidden: [{ id: 1 }, h("x", "a")] }))).toEqual({ on: false, words: ["a"], hidden: [h("x", "a")], checkedAt: null });
  });
  test("the background check runs at most every 3 minutes, and only with something to do", () => {
    const now = 10_000_000;
    expect(sweepDue({ ...EMPTY_RULE }, now)).toBe(false);
    expect(sweepDue({ on: true, words: [], hidden: [], checkedAt: null }, now)).toBe(false);
    expect(sweepDue({ on: true, words: ["a"], hidden: [], checkedAt: null }, now)).toBe(true);
    expect(sweepDue({ on: true, words: ["a"], hidden: [], checkedAt: now - 60_000 }, now)).toBe(false);
    expect(sweepDue({ on: true, words: ["a"], hidden: [], checkedAt: now - AUTO_HIDE.everyMs }, now)).toBe(true);
    expect(sweepDue({ on: false, words: [], hidden: [h("1", "a")], checkedAt: now - AUTO_HIDE.everyMs }, now)).toBe(true);
  });
  test("action body is strict", () => {
    expect(autoHideAction.safeParse({ accountId: "c".padEnd(25, "a"), action: "check" }).success).toBe(true);
    expect(autoHideAction.safeParse({ accountId: "c".padEnd(25, "a"), action: "delete" }).success).toBe(false);
    expect(autoHideAction.safeParse({ accountId: "x", action: "check" }).success).toBe(false);
  });
});

describe("wiring", () => {
  test("webhooks host: /threads rewrites to the route", () => {
    expect(WEBHOOK_ROUTES["/threads"]).toBe("/api/webhooks/threads");
    expect(routeHost("webhooks.outlly.com", "/threads", "", { APP_URL: "https://www.outlly.com" } as never)).toEqual({ kind: "rewrite", path: "/api/webhooks/threads" });
  });
  test("the Threads setup note names the webhooks sub use case and the replies field", () => {
    const note = src("lib/social/platform-setup.ts").split("\n").find((l) => l.trimStart().startsWith("threads:"))!;
    expect(note).toContain("Get real-time notifications with Threads Webhooks");
    expect(note).toContain("subscribe to replies");
    expect(note).not.toMatch(/[\u2013\u2014]/);
  });
  test("the sweeper runs auto hide every tick, skipped when shed and never fatal", () => {
    const s = src("app/api/cron/sweep/route.ts");
    expect(s).toContain('const autoHide = shed ? null : await import("@/lib/threads/auto-hide").then((m) => m.sweepAutoHide(now)).catch(');
    expect(s).toMatch(/autoReplies, autoHide,/);
  });
  test("the rule route refuses editors and is wrapped in route()", () => {
    const s = src("app/api/inbox/auto-hide/route.ts");
    expect(s.match(/user\.role === "editor"/g)).toHaveLength(2);
    expect(s.match(/= route\(/g)).toHaveLength(3);
    expect(src("lib/threads/auto-hide.ts")).toContain("parsePatch(RuleFields, body)");
  });
  test("the admin card shows the Threads webhook URL, the verify token and the last delivery", () => {
    const f = src("components/admin/PlatformKeysForm.tsx");
    expect(f).toContain('<CopyRow label="Threads webhook URL" value={setup.webhook} />');
    expect(f).toContain("Last delivery at");
    expect(src("app/admin/(panel)/platforms/page.tsx")).toContain("webhook: `${base}/api/webhooks/threads`, verifyToken: webhookVerifyToken(), last: threadsLast");
  });
});
