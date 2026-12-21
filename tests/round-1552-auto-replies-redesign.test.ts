/**
 * R1552: the Auto-replies redesign. One state per automation, filters, search and sort, a compact flow per automation
 * with honest rates, the four delivery states of the activity panel, a clash warning in the builder, and a five step
 * builder. Pure parts from lib/auto-replies/view-core.ts, then the wiring in the source.
 */
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as v from "../lib/auto-replies/view-core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const stats = (o: Partial<{ matched: number; sent: number; dms: number; replies: number; failed: number; clicks: number; tapped: number; lastAt: string | null }> = {}) => ({ matched: 0, sent: 0, dms: 0, replies: 0, failed: 0, clicks: 0, tapped: 0, lastAt: null, ...o });
const ok = { allowed: true, lostAccounts: new Set<string>() };

describe("R1552 one state per automation", () => {
  test("plan first, then a signed-out account, then failures, else on or off", () => {
    const r = { active: true, socialAccountId: "a", stats: stats({ matched: 8, failed: 2 }) };
    expect(v.ruleHealth(r, ok).state).toBe("active");
    expect(v.ruleHealth({ ...r, active: false }, ok).state).toBe("paused");
    expect(v.ruleHealth(r, { allowed: false, lostAccounts: new Set(["a"]) })).toMatchObject({ state: "restricted", cause: "plan" });
    expect(v.ruleHealth(r, { allowed: true, lostAccounts: new Set(["a"]) })).toMatchObject({ state: "attention", cause: "account", fix: { href: "/accounts" } });
    const bad = { ...r, stats: stats({ matched: 10, failed: 3 }) };
    expect(v.ruleHealth(bad, ok)).toMatchObject({ state: "attention", cause: "failures" });
    expect(v.ruleHealth({ ...bad, stats: stats({ matched: 20, failed: 3 }) }, ok).state).toBe("active"); // 15%: under the share
    expect(v.ruleHealth({ ...bad, active: false }, ok).state).toBe("paused"); // off: its old failures are not news
  });

  test("filters, search and sort", () => {
    expect(v.matchesFilter("restricted", "attention")).toBe(true);
    expect(v.matchesFilter("paused", "active")).toBe(false);
    expect(v.matchesFilter("paused", "all")).toBe(true);
    expect(v.isRuleFilter("attention")).toBe(true);
    expect(v.isRuleFilter("x")).toBe(false);
    expect(v.isRuleSort("performance")).toBe(true);
    const r = { name: "Guide drop", keywords: ["ebook"], mediaTitle: "Reel" };
    expect(v.matchesQuery(r, "@shop", "EBOOK")).toBe(true);
    expect(v.matchesQuery(r, "@shop", "shop")).toBe(true);
    expect(v.matchesQuery(r, "@shop", "nope")).toBe(false);
    const rows = [
      { id: "1", createdAt: "2026-12-01T00:00:00Z", stats: stats({ lastAt: null, dms: 5 }) },
      { id: "2", createdAt: "2026-12-02T00:00:00Z", stats: stats({ lastAt: "2026-12-20T00:00:00Z", dms: 1 }) },
      { id: "3", createdAt: "2026-12-03T00:00:00Z", stats: stats({ lastAt: "2026-12-10T00:00:00Z", dms: 1, clicks: 4 }) },
    ];
    expect(v.sortRules(rows, "recent").map((x) => x.id)).toEqual(["2", "3", "1"]);
    expect(v.sortRules(rows, "performance").map((x) => x.id)).toEqual(["1", "3", "2"]);
    expect(v.sortRules(rows, "created").map((x) => x.id)).toEqual(["3", "2", "1"]);
  });
});

describe("R1552 honest rates", () => {
  test("no rate from nothing; capped at 100", () => {
    expect(v.stageRate(3, 0)).toBeNull();
    expect(v.stageRate(null, 5)).toBeNull();
    expect(v.stageRate(2, 8)).toBe(25);
    expect(v.stageRate(9, 5)).toBe(100);
    expect(v.rateWords(null)).toBe("Not available yet");
    expect(v.rateWords(40)).toBe("40%");
  });

  test("flow: matched, messages, unique taps; an unknown tap count stays unknown", () => {
    expect(v.ruleFlow({ matched: 10, dms: 5, tapped: 2 })).toEqual([
      { label: "Comments matched", value: 10, rate: null },
      { label: "Messages sent", value: 5, rate: 50 },
      { label: "Tapped the button", value: 2, rate: 40 },
    ]);
    const old = v.ruleFlow({ matched: 4, dms: 0 } as { matched: number; dms: number; tapped?: number });
    expect(old[2]).toEqual({ label: "Tapped the button", value: null, rate: null });
    expect(old[1].rate).toBe(0);
  });
});

describe("R1552 activity", () => {
  test("six engine states read as four", () => {
    expect(["sent", "failed", "expired", "skipped", "pending", "sending"].map(v.deliveryOf)).toEqual(["delivered", "failed", "skipped", "skipped", "pending", "pending"]);
    expect(v.ACTIVITY_FILTERS).toEqual(["all", "delivered", "pending", "failed", "skipped"]);
  });

  test("what each answer did, and whether it is retried", () => {
    expect(v.hitActions({ replyStatus: "sent", dmStatus: "failed", clicks: 0 })).toEqual(["Public reply posted", "Message not sent"]);
    expect(v.hitActions({ replyStatus: "", dmStatus: "sent", clicks: 3 })).toEqual(["Message sent", "Button tapped 3 times"]);
    expect(v.retryWords({ status: "pending", attempts: 2 })).toContain("trying again");
    expect(v.retryWords({ status: "pending", attempts: 0 })).toBe("Waiting to send.");
    expect(v.retryWords({ status: "failed" })).toContain("Not retried");
    expect(v.retryWords({ status: "expired" })).toContain("7 days");
  });
});

describe("R1552 builder helpers", () => {
  const base = { id: "r1", name: "Guide", socialAccountId: "a", postMode: "specific" as const, mediaId: "M1", keywords: ["guide"], active: true };
  test("a clash needs the same account, the same posts and a shared word (or any comment)", () => {
    const d = { socialAccountId: "a", postMode: "specific" as const, mediaId: "M1", keywords: ["Guide"] };
    expect(v.overlapping(d, [base]).map((r) => r.id)).toEqual(["r1"]);
    expect(v.overlapping(d, [base], "r1")).toEqual([]);
    expect(v.overlapping(d, [{ ...base, active: false }])).toEqual([]);
    expect(v.overlapping(d, [{ ...base, socialAccountId: "b" }])).toEqual([]);
    expect(v.overlapping({ ...d, mediaId: "M2" }, [base])).toEqual([]);
    expect(v.overlapping({ ...d, keywords: ["price"] }, [base])).toEqual([]);
    expect(v.overlapping({ ...d, keywords: [] }, [base]).length).toBe(1);
    expect(v.overlapping({ ...d, postMode: "any", mediaId: null, keywords: ["guide"] }, [base]).length).toBe(1);
    expect(v.overlapping({ ...d, postMode: "next", mediaId: null }, [base])).toEqual([]);
  });

  test("arrow keys along a radio group wrap; other keys do nothing", () => {
    const l = ["all", "active", "paused"] as const;
    expect(v.radioStep(l, "all", "ArrowRight")).toBe("active");
    expect(v.radioStep(l, "all", "ArrowLeft")).toBe("paused");
    expect(v.radioStep(l, "paused", "ArrowDown")).toBe("all");
    expect(v.radioStep(l, "active", "Home")).toBe("all");
    expect(v.radioStep(l, "all", "End")).toBe("paused");
    expect(v.radioStep(l, "all", "a")).toBeNull();
    expect(v.radioStep([], "x", "ArrowRight")).toBeNull();
  });

  test("a copy is named once, inside the limit", () => {
    expect(v.copyName("Guide", "x")).toBe("Copy of Guide");
    expect(v.copyName("Copy of Guide", "x")).toBe("Copy of Guide");
    expect(v.copyName("  ", "Any comment")).toBe("Copy of Any comment");
    expect(v.copyName("a".repeat(80), "x").length).toBeLessThanOrEqual(60);
  });

  test("an account pick narrows the person's own scope, never widens it", async () => {
    const { narrowScope } = await import("../lib/auto-replies/store");
    expect(narrowScope(null, null)).toBeNull();
    expect(narrowScope(null, "a")).toEqual(["a"]);
    expect(narrowScope(["a", "b"], "b")).toEqual(["b"]);
    expect(narrowScope(["a"], "z")).toEqual([]);
  });
});

describe("R1552 wiring", () => {
  test("page: header, account picker, optimistic switch with rollback, a confirmed delete, remembered filters", () => {
    const s = src("components/auto-replies/AutoRepliesView.tsx");
    // review M1-M3: only the newest read lands, the server's account is shown, the builder stays on the account in view
    expect(s).toContain("if (n !== seq.current) return;");
    expect(s).toContain("setAccount(h.account ?? null);");
    expect(s).toContain("const builderAccounts = account ? real.filter((a) => a.id === account) : real;");
    expect(s).toContain("canEdit && access.allowed && builderAccounts.length > 0");
    // review N1: a change made while a read is out asks the read again once every change has its answer
    expect(s).toContain("if (changes.current !== at) {");
    expect(s).toContain("if (!on && busyRef.current === 0 && again.current) {");
    expect(s).toContain("if (n === seq.current && !rerun) setLoading(false);");
    expect(s.indexOf("again.current = null; // this read is newer")).toBeLessThan(s.indexOf("if (changes.current !== at) {"));
    expect(s).toContain("if (!account || rule.socialAccountId === account) putRule(rule);");
    expect(src("app/(studio)/auto-replies/page.tsx")).toContain('{ account: typeof account === "string" ? account.slice(0, 40) : null }');
    expect(s).toContain("Turn comments into conversations, automatically.");
    expect(s).toContain("<ScopePicker");
    expect(s).toContain("New automation");
    expect(s).toContain("outlly:ar-ui");
    expect(s).toContain("<ConfirmDialog");
    expect(s).toContain("active: false");
    expect(s).not.toMatch(/[\u2013\u2014]/);
  });

  test("builder: five steps, a clash warning, a preview, and the save only after the server answers", () => {
    const b = src("components/auto-replies/RuleBuilder.tsx");
    expect(b).toContain('const STEPS = ["Content", "Trigger", "Response", "Preview", "Review"] as const;');
    expect(b).toContain("overlapping(");
    expect(b).toContain("function PreviewStep(");
    expect(b).toContain("LIMITS.rulesPerAccount");
    expect(b).toContain('id="ar-name"');
    expect(b.indexOf("await arApi<{ rule: RuleView }>")).toBeLessThan(b.indexOf("toast(!res.rule.active"));
    // QA 375px: a long @username widened the whole sheet; fieldsets keep min-content unless told otherwise
    expect(b).not.toContain('<fieldset className="grid gap-2">');
    expect(b).toContain('<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">');
    expect(b).toContain('const OPTION = "flex min-h-11 min-w-0 ');
    expect(b).not.toMatch(/[\u2013\u2014]/);
  });

  test("activity panel and rule cards", () => {
    const a = src("components/auto-replies/ActivityPanel.tsx");
    expect(a).toContain("ACTIVITY_FILTERS");
    expect(a).toContain("retryWords(");
    const c = src("components/auto-replies/RuleCard.tsx");
    expect(c).toContain("ruleFlow(");
    expect(c).toContain("StateChip");
    const route = src("app/api/auto-replies/route.ts");
    expect(route).toContain("account: a.success ? a.data : null, hits: h.success ? h.data : undefined");
    expect(a).toContain('d === "delivered" ? "Time not recorded" : "Not delivered"');
    expect(a).toContain("radioStep(ACTIVITY_FILTERS, filter, e.key)");
  });
});
