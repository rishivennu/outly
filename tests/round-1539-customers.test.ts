/**
 * R1539: Admin, Users. A page per customer, flags and new columns on the list, guided setup progress, support
 * fixes (reset two-step, sign out everywhere, confirm link, delete), search by @handle / phone / id, staff notes
 * and a CSV export that matches the filters on screen.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  CSV_HEAD, JOINED, SORTS, TAGS, auditLabel, buildWhere, csvRow, filterQuery, narrowingCount, proven, readFilters, rowFlags, searchClause, setupLabel, signInWays, totals,
} from "../lib/admin/customers-core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const PLANS = [{ value: "", label: "Any plan" }, { value: "free", label: "Free" }, { value: "creator", label: "Creator" }];
const PLATS = [{ value: "", label: "Any platform" }, { value: "instagram", label: "Instagram" }];
const NOW = Date.UTC(2026, 11, 21, 6, 0, 0);
const base = { q: "", f: "", plan: "", joined: "", platform: "", tag: "", sort: "" };

/* ---------------- the pure half ---------------- */

describe("R1539 search: name and email, plus @handle, phone and account id", () => {
  test("nothing typed is no clause", () => {
    expect(searchClause("")).toBeNull();
    expect(searchClause("   ")).toBeNull();
  });
  test("a plain name searches name and email only, with the case option passed through", () => {
    const ci = { mode: "insensitive" };
    expect(searchClause("Asha Rao", ci)).toEqual({ OR: [{ name: { contains: "Asha Rao", mode: "insensitive" } }, { email: { contains: "Asha Rao", mode: "insensitive" } }] });
  });
  test("an @handle drops the @ and lowercases", () => {
    const s = searchClause("@Asha.R")!;
    expect(s.OR).toContainEqual({ handle: { contains: "asha.r" } });
  });
  test("a phone number in any spacing searches the digits, without the plus", () => {
    for (const q of ["+91 98765 43210", "+91-98765-43210", "(91) 9876543210", "919876543210"]) expect(searchClause(q)!.OR).toContainEqual({ phone: { contains: "919876543210" } });
    expect(searchClause("1234")!.OR.some((o) => "phone" in o)).toBe(false);
  });
  test("an exact account id (the fair-use link) finds that one account", () => {
    const id = "cm4x9k2a00001abcdefghijkl";
    expect(searchClause(id)!.OR).toContainEqual({ id });
    expect(searchClause("cat")!.OR.some((o) => "id" in o)).toBe(false);
  });
});

describe("R1539 filters: only known values get through, and the list and the export read the same ones", () => {
  test("junk in the URL reads as no filter", () => {
    const x = readFilters({ f: "everyone", plan: "gold", joined: "5", platform: "myspace", tag: "<script>", sort: "drop table" }, PLANS, PLATS);
    expect(x).toEqual(base);
    expect(narrowingCount(x)).toBe(0);
  });
  test("known values pass, the search is trimmed and capped at 120", () => {
    const x = readFilters({ q: `  ${"a".repeat(200)} `, f: "paying", plan: "creator", joined: "30", platform: "instagram", tag: "payfailed", sort: "name" }, PLANS, PLATS);
    expect(x.q.length).toBe(120);
    expect([x.f, x.plan, x.joined, x.platform, x.tag, x.sort]).toEqual(["paying", "creator", "30", "instagram", "payfailed", "name"]);
    expect(narrowingCount(x)).toBe(6);
  });
  test("filterQuery round-trips, and is empty with no filters", () => {
    const x = { ...base, q: "a b&c", tag: "reconnect", sort: "old" };
    const back = readFilters(Object.fromEntries(new URLSearchParams(filterQuery(x).slice(1))), PLANS, PLATS);
    expect(back).toEqual(x);
    expect(filterQuery(base)).toBe("");
  });
  test("the new flags are filters too", () => {
    for (const v of ["reconnect", "payfailed", "suspended"]) expect(TAGS.map((t) => t.value)).toContain(v);
    expect(JOINED[0].value).toBe("");
    expect(SORTS[0].value).toBe("");
  });
  test("buildWhere: one AND clause per filter, nothing at all when unfiltered", () => {
    const o = { now: NOW, sampleDomain: "@sample.test" };
    expect(buildWhere(base, o)).toEqual({});
    expect(buildWhere({ ...base, tag: "reconnect" }, o)).toEqual({ AND: [{ socialAccounts: { some: { status: "needs_reconnect" } } }] });
    expect(buildWhere({ ...base, tag: "suspended" }, o)).toEqual({ AND: [{ suspendedAt: { not: null } }] });
    expect(buildWhere({ ...base, tag: "payfailed" }, { ...o, payFailedIds: ["u1", "u2"] })).toEqual({ AND: [{ id: { in: ["u1", "u2"] } }] });
    expect(buildWhere({ ...base, tag: "payfailed" }, o)).toEqual({ AND: [{ payments: { some: { status: "failed", createdAt: { gte: new Date(NOW - 30 * 864e5) } } } }] });
    const both = buildWhere({ ...base, q: "ana", f: "dormant" }, o) as { AND: object[] };
    expect(both.AND.length).toBe(2);
  });
});

describe("R1539 what a row shows", () => {
  test("flags, most urgent first, only from facts", () => {
    expect(rowFlags({ suspendedAt: new Date(), reconnect: 2, failedPayAt: new Date(), proven: false }).map((f) => f.key)).toEqual(["hold", "reconnect", "payfailed", "unproven"]);
    expect(rowFlags({ suspendedAt: null, reconnect: 1, failedPayAt: null, proven: true }).map((f) => f.label)).toEqual(["1 account to reconnect"]);
    expect(rowFlags({ suspendedAt: null, reconnect: 3, failedPayAt: null, proven: true })[0].label).toBe("3 accounts to reconnect");
    expect(rowFlags({ suspendedAt: null, reconnect: 0, failedPayAt: null, proven: true })).toEqual([]);
  });
  test("proven means this exact address, in any case; a changed email is unproven", () => {
    const at = new Date();
    expect(proven({ email: "A@x.dev", emailVerifiedAt: at, emailVerifiedFor: "a@x.dev" })).toBe(true);
    expect(proven({ email: "new@x.dev", emailVerifiedAt: at, emailVerifiedFor: "old@x.dev" })).toBe(false);
    expect(proven({ email: "a@x.dev", emailVerifiedAt: null, emailVerifiedFor: "a@x.dev" })).toBe(false);
  });
  test("sign-in methods linked to the account", () => {
    expect(signInWays({ passwordHash: "h", appleSub: "s", phoneVerifiedAt: new Date() })).toEqual(["Password", "Apple", "WhatsApp"]);
    expect(signInWays({ authId: "sb" })).toEqual(["Password"]);
    expect(signInWays({})).toEqual([]);
  });
  test("totals add up per currency, biggest first", () => {
    expect(totals([{ currency: "INR", minor: 49900 }, { currency: "USD", minor: 900 }, { currency: "INR", minor: 100 }])).toEqual([{ currency: "INR", minor: 50000 }, { currency: "USD", minor: 900 }]);
    expect(totals([])).toEqual([]);
  });
  test("setup reads as Finished, Not started or n of total", () => {
    expect(setupLabel(null, false)).toBe("Unknown");
    expect(setupLabel({ done: 6, total: 6, finished: true }, true)).toBe("Finished");
    expect(setupLabel({ done: 0, total: 6, finished: false }, false)).toBe("Not started");
    expect(setupLabel({ done: 0, total: 6, finished: false }, true)).toBe("0 of 6");
    expect(setupLabel({ done: 2, total: 6, finished: false }, false)).toBe("2 of 6");
  });
  test("history wording, with a readable fallback", () => {
    expect(auditLabel("account.2fa_reset")).toBe("Two-step sign-in reset");
    expect(auditLabel("user.viewas")).toBe("Opened View as");
    expect(auditLabel("users.export")).toBe("users export");
  });
  test("a CSV row lines up with the header; money in major units, dates as UTC days", () => {
    const r = csvRow({
      name: "Ana", email: "ana@x.dev", plan: "Creator", priceMinor: 49900, currency: "INR", periodEnd: new Date(Date.UTC(2027, 0, 5)), cancelling: true,
      paid: "INR 499.00", createdAt: new Date(Date.UTC(2026, 10, 2, 23, 0)), seenAt: null, country: "IN", city: "Vizag", setup: "3 of 6", platforms: ["instagram", "youtube"], reconnect: 1,
      posts: 4, tickets: 0, foundingNo: 7, twoStep: true, proven: false, onHold: false, source: "direct",
    });
    expect(r.length).toBe(CSV_HEAD.length);
    const at = (k: string) => r[CSV_HEAD.indexOf(k)];
    expect([at("plan"), at("price"), at("renews_or_ends"), at("cancelling"), at("joined"), at("last_seen"), at("connected"), at("needs_reconnect"), at("two_step"), at("email_proven")]).toEqual(["Creator", "499.00", "2027-01-05", "yes", "2026-11-02", "", "instagram youtube", 1, "yes", ""]);
    const free = csvRow({ name: "B", email: "b@x.dev", plan: null, priceMinor: null, currency: null, periodEnd: null, cancelling: false, paid: "", createdAt: new Date(NOW), seenAt: null, country: null, city: null, setup: "Not started", platforms: [], reconnect: 0, posts: 0, tickets: 0, foundingNo: null, twoStep: false, proven: true, onHold: true, source: null });
    expect([free[CSV_HEAD.indexOf("plan")], free[CSV_HEAD.indexOf("price")], free[CSV_HEAD.indexOf("on_hold")]]).toEqual(["Free", "", "yes"]);
  });
});

/* ---------------- the server half, against the test database ---------------- */

let db: typeof import("../lib/db").db;
let cx: typeof import("../lib/admin/customers");
let n = 0;
const stamp = () => `${Date.now()}${++n}`;
const SUPER = { id: "adm_super", name: "Sam Super", login: "sam", role: "super" as const };
const SUPPORT = { id: "adm_support", name: "Pat Support", login: "pat", role: "support" as const };
const mkUser = (extra: Record<string, unknown> = {}) => {
  const s = stamp();
  return db.user.create({ data: { name: `Cust ${s}`, email: `cust${s}@test.dev`, passwordHash: "x", ...extra } });
};

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  cx = await import("../lib/admin/customers");
  await (await import("../lib/billing/plans")).ensurePlans();
}, 60_000);

describe("R1539 batched reads for a page of the list", () => {
  test("guided setup: never opened, partly done, and set up the old way", async () => {
    const fresh = await mkUser();
    const partial = await mkUser({ onboarding: JSON.stringify({ v: 1, steps: { welcome: "done", connect: "skipped" }, updatedAt: new Date().toISOString() }) });
    const old = await mkUser();
    await db.socialAccount.create({ data: { userId: old.id, platform: "instagram", platformUserId: `ig-${stamp()}`, username: "old", accessToken: "x", status: "connected" } });
    const m = await db.media.create({ data: { userId: old.id, originalFilename: "a.mp4", storageKey: `r1539/${stamp()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
    await db.post.create({ data: { userId: old.id, mediaId: m.id, status: "published", publishedAt: new Date() } });
    const s = await cx.setupFor([fresh.id, partial.id, old.id]);
    expect(setupLabel(s.get(fresh.id)?.view, !!s.get(fresh.id)?.started)).toBe("Not started");
    expect(setupLabel(s.get(partial.id)?.view, !!s.get(partial.id)?.started)).toBe(`1 of ${s.get(partial.id)!.view.total}`);
    expect(s.get(old.id)?.view.finished).toBe(true);
    expect((await cx.setupFor([])).size).toBe(0);
  });
  test("a practice account doesn't count as connected", async () => {
    const u = await mkUser();
    await db.socialAccount.create({ data: { userId: u.id, platform: "youtube", platformUserId: `mock-${stamp()}`, username: "p", accessToken: "x", status: "connected" } });
    const v = (await cx.setupFor([u.id])).get(u.id)!.view;
    expect(v.steps.find((x) => x.id === "connect")?.status).toBe("todo");
  });
  test("lifetime paid counts succeeded payments only, per currency", async () => {
    const u = await mkUser();
    for (const [amountMinor, currency, status] of [[49900, "INR", "succeeded"], [49900, "INR", "succeeded"], [900, "USD", "succeeded"], [49900, "INR", "refunded"], [49900, "INR", "failed"]] as const)
      await db.payment.create({ data: { userId: u.id, amountMinor, currency, provider: "mock", status } });
    expect((await cx.paidFor([u.id])).get(u.id)).toEqual([{ currency: "INR", minor: 99800 }, { currency: "USD", minor: 900 }]);
  });
  test("a failed payment stays open until a later one goes through; older than 30 days is not open", async () => {
    const now = new Date();
    const open = await mkUser();
    const fixed = await mkUser();
    const stale = await mkUser();
    const pay = (userId: string, status: string, daysAgo: number) => db.payment.create({ data: { userId, amountMinor: 100, currency: "INR", provider: "mock", status, createdAt: new Date(now.getTime() - daysAgo * 864e5) } });
    await pay(open.id, "succeeded", 5);
    await pay(open.id, "failed", 2);
    await pay(fixed.id, "failed", 3);
    await pay(fixed.id, "succeeded", 1);
    await pay(stale.id, "failed", 40);
    const m = await cx.openPaymentFailures(now, [open.id, fixed.id, stale.id]);
    expect([...m.keys()]).toEqual([open.id]);
    const where = await cx.listWhere({ ...base, tag: "payfailed" });
    const ids = (await db.user.findMany({ where, select: { id: true } })).map((r) => r.id);
    expect(ids).toContain(open.id);
    expect(ids).not.toContain(fixed.id);
  });
  test("the list's where finds someone by handle, phone and id", async () => {
    const s = stamp();
    const u = await mkUser({ handle: `h${s}`, phone: `+9198${s.slice(-8)}` });
    for (const q of [`@h${s}`, `98${s.slice(-8)}`, u.id]) {
      const rows = await db.user.findMany({ where: await cx.listWhere({ ...base, q }), select: { id: true } });
      expect({ q, found: rows.some((r) => r.id === u.id) }).toEqual({ q, found: true });
    }
  });
});

describe("R1539 the customer page's read", () => {
  test("never carries the password hash or sign-in ids; teams and seats are the right shapes", async () => {
    const u = await mkUser({ appleSub: `apple-${stamp()}`, emailVerifiedAt: new Date() });
    await db.user.update({ where: { id: u.id }, data: { emailVerifiedFor: u.email } });
    const owner = await mkUser();
    await db.teamMember.create({ data: { ownerId: owner.id, userId: u.id, email: u.email, role: "manager", status: "active", tokenHash: `t${stamp()}` } });
    const c = (await cx.customerDetail(u.id))!;
    expect(c.user.passwordHash).toBeUndefined();
    expect(c.user.authId).toBeUndefined();
    expect(c.user.appleSub).toBeUndefined();
    expect(c.user.signIn).toEqual(["Password", "Apple"]);
    expect(c.user.proven).toBe(true);
    expect(c.team).toEqual([{ role: "manager", owner: { id: owner.id, name: owner.name } }]);
    expect(c.seats).toBe(0);
    expect((await cx.customerDetail(owner.id))!.seats).toBe(1);
    expect(await cx.customerDetail("nope")).toBeNull();
  });
});

describe("R1539 staff notes", () => {
  test("an admin adds a note; empty is refused and long notes are cut to 2000", async () => {
    const u = await mkUser();
    await expect(cx.addNote(u.id, SUPPORT, "   ")).rejects.toMatchObject({ status: 400 });
    const a = await cx.addNote(u.id, SUPPORT, `  ${"x".repeat(2500)}  `);
    expect(a.body.length).toBe(2000);
    expect(a.authorName).toBe("Pat Support");
    await expect(cx.addNote("missing", SUPPORT, "hi")).rejects.toMatchObject({ status: 404 });
  });
  test("only the author or a super admin deletes it, and the trail keeps that it happened, not the words", async () => {
    const u = await mkUser();
    const mine = await cx.addNote(u.id, SUPER, "private words here");
    await expect(cx.deleteNote(u.id, mine.id, SUPPORT)).rejects.toMatchObject({ status: 403 });
    const theirs = await cx.addNote(u.id, SUPPORT, "from support");
    await cx.deleteNote(u.id, theirs.id, SUPPORT);
    await cx.deleteNote(u.id, mine.id, SUPER);
    expect(await db.customerNote.count({ where: { userId: u.id } })).toBe(0);
    await expect(cx.deleteNote(u.id, mine.id, SUPER)).rejects.toMatchObject({ status: 404 });
    const trail = await db.auditLog.findMany({ where: { targetType: "user", targetId: u.id, action: "account.note_delete" } });
    expect(trail.length).toBe(2);
    expect(trail.some((t) => t.note.includes("private words"))).toBe(false);
  });
  test("a note on another customer can't be deleted through this one", async () => {
    const a = await mkUser();
    const b = await mkUser();
    const note = await cx.addNote(a.id, SUPER, "about a");
    await expect(cx.deleteNote(b.id, note.id, SUPER)).rejects.toMatchObject({ status: 404 });
  });
  test("notes go with the account", async () => {
    const u = await mkUser();
    await cx.addNote(u.id, SUPER, "bye");
    await db.user.delete({ where: { id: u.id } });
    expect(await db.customerNote.count({ where: { userId: u.id } })).toBe(0);
  });
});

describe("R1539 support actions", () => {
  test("sign out everywhere bumps the token version, empties sessions and forgets remembered devices", async () => {
    const u = await mkUser();
    await db.userSession.create({ data: { userId: u.id, label: "Chrome on Windows", expiresAt: new Date(Date.now() + 864e5) } });
    const r = await cx.runSupport(u.id, "sign_out", SUPPORT, { reason: "" });
    expect(r.message).toBe("Signed out of 1 device.");
    const after = await db.user.findUniqueOrThrow({ where: { id: u.id }, select: { tokenVersion: true } });
    expect(after.tokenVersion).toBe(1);
    expect(await db.userSession.count({ where: { userId: u.id } })).toBe(0);
    expect(await db.auditLog.count({ where: { targetId: u.id, action: "account.sign_out_all" } })).toBe(1);
  });
  test("reset two-step needs a reason, clears every totp field, and says so when it's already off", async () => {
    const u = await mkUser({ totpSecret: "enc", totpEnabledAt: new Date(), totpLastStep: 5, recoveryCodes: "[]" });
    await expect(cx.runSupport(u.id, "reset_2fa", SUPPORT, { reason: "" })).rejects.toMatchObject({ status: 400 });
    await cx.runSupport(u.id, "reset_2fa", SUPPORT, { reason: "lost phone, ticket T-1" });
    const after = await db.user.findUniqueOrThrow({ where: { id: u.id }, select: { totpSecret: true, totpEnabledAt: true, totpLastStep: true, recoveryCodes: true } });
    expect(after).toEqual({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null });
    const log = await db.auditLog.findFirstOrThrow({ where: { targetId: u.id, action: "account.2fa_reset" } });
    expect([log.actor, log.actorRole, log.note]).toEqual(["pat", "support", "lost phone, ticket T-1"]);
    await expect(cx.runSupport(u.id, "reset_2fa", SUPPORT, { reason: "again please" })).rejects.toMatchObject({ status: 409 });
  });
  test("the confirm link goes once per two minutes, and never to a proven address", async () => {
    const u = await mkUser();
    const r = await cx.runSupport(u.id, "send_confirm", SUPPORT, { reason: "" });
    expect(r.message).toContain(u.email);
    await expect(cx.runSupport(u.id, "send_confirm", SUPPORT, { reason: "" })).rejects.toMatchObject({ status: 429 });
    const p = await mkUser({ emailVerifiedAt: new Date() });
    await db.user.update({ where: { id: p.id }, data: { emailVerifiedFor: p.email } });
    await expect(cx.runSupport(p.id, "send_confirm", SUPPORT, { reason: "" })).rejects.toMatchObject({ status: 409 });
  });
  test("delete: super admins only, a reason, the exact email, and never while a plan renews by itself", async () => {
    const u = await mkUser();
    await expect(cx.runSupport(u.id, "delete", SUPPORT, { reason: "asked by email", confirm: u.email })).rejects.toMatchObject({ status: 403 });
    expect(cx.mayRun("support", "delete")).toBe(false);
    expect(cx.mayRun("support", "sign_out")).toBe(true);
    expect(cx.mayRun("finance", "sign_out")).toBe(false);
    expect(cx.mayRun("finance", "reset_2fa")).toBe(false);
    expect(cx.mayRun("finance", "send_confirm")).toBe(true);
    expect(cx.mayRun("finance", "delete")).toBe(false);
    expect(cx.mayRun("super", "delete")).toBe(true);
    await expect(cx.runSupport(u.id, "delete", SUPER, { reason: "", confirm: u.email })).rejects.toMatchObject({ status: 400 });
    await expect(cx.runSupport(u.id, "delete", SUPER, { reason: "asked by email", confirm: "someone@else.dev" })).rejects.toMatchObject({ status: 400 });
    const plan = await db.plan.findFirstOrThrow({ where: { slug: { not: "free" } } });
    const sub = await db.subscription.create({ data: { userId: u.id, planId: plan.id, status: "active", priceMinor: 49900, currency: "INR", interval: "month", provider: "razorpay", providerSubId: `sub_${stamp()}`, autoRenew: true, currentPeriodEnd: new Date(Date.now() + 20 * 864e5) } });
    await expect(cx.runSupport(u.id, "delete", SUPER, { reason: "asked by email", confirm: u.email })).rejects.toMatchObject({ status: 409, code: "LIVE_MANDATE" });
    await db.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: true } });
    const r = await cx.runSupport(u.id, "delete", SUPER, { reason: "asked by email", confirm: ` ${u.email.toUpperCase()} ` });
    expect(r.message).toBe("Account deleted.");
    expect(await db.user.findUnique({ where: { id: u.id } })).toBeNull();
    const log = await db.auditLog.findFirstOrThrow({ where: { targetId: u.id, action: "account.delete" } });
    expect(log.email).toBeNull();
    expect(log.note).toBe("asked by email");
  });
});

describe("R1539 the confirm link itself", () => {
  test("it proves the inbox and lands on Settings; opened again it says expired; a real send keeps no body in the Outbox", async () => {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("../app/api/founding/verify/route");
    const { claimToken, CONFIRM_SUBJECT } = await import("../lib/founding");
    const u = await mkUser();
    await cx.runSupport(u.id, "send_confirm", SUPPORT, { reason: "" });
    // Mock mode in dev keeps the body (the Outbox is the only inbox there); a real send stores none of a private mail.
    expect((await db.emailLog.findFirstOrThrow({ where: { to: u.email, subject: CONFIRM_SUBJECT } })).html).toContain("/api/founding/verify?for=email&t=");
    expect(src("lib/founding.ts")).toContain('kind: "security", private: true, subject: CONFIRM_SUBJECT');
    expect(src("lib/email/index.ts")).toContain('const logged = keep ? m.html : m.private ? "" :');
    const t = claimToken(u.id, u.email);
    const hit = () => GET(new NextRequest(`http://localhost/api/founding/verify?for=email&t=${encodeURIComponent(t)}`));
    const first = await hit();
    expect(first.status).toBe(303);
    expect(new URL(first.headers.get("location")!).pathname + new URL(first.headers.get("location")!).search).toBe("/settings?email=confirmed");
    expect(proven(await db.user.findUniqueOrThrow({ where: { id: u.id } }))).toBe(true);
    const again = await hit();
    expect(new URL(again.headers.get("location")!).search).toBe("?email=expired");
  });
});

/* ---------------- wiring ---------------- */

describe("R1539 wiring", () => {
  test("the fair-use alert and the hold alert open the customer's page", () => {
    expect(src("lib/billing/entitlements.ts")).toContain("`/admin/users/${encodeURIComponent(userId)}`");
    expect(src("app/api/admin/users/[id]/suspend/route.ts")).toContain("`/admin/users/${encodeURIComponent(id)}`");
  });
  test("the list links each person to their page, shows the flags and exports what it shows", () => {
    const p = src("app/admin/(panel)/users/page.tsx");
    expect(p).toContain("href={`/admin/users/${u.id}`}");
    expect(p).toContain("const where = await listWhere(x, now);");
    expect(p).toContain("orderBy: orderFor(sort),");
    expect(p).toContain("rowFlags({");
    expect(p).toContain("href={`/api/admin/users/export${filterQuery(x)}`}");
    expect(p).not.toContain("const ci =");
    const e = src("app/api/admin/users/export/route.ts");
    expect(e).toContain("const where = await listWhere(x);");
    expect(e).toContain("orderBy: orderFor(x.sort),");
    expect(e).toContain('action: "users.export"');
    expect(e).toContain("toCsv(");
  });
  test("the customer page: users area, 404 for a stranger, delete only offered to super admins", () => {
    const c = src("app/admin/(panel)/users/[id]/page.tsx");
    expect(c).toContain('await requireAdmin("users")');
    expect(c).toContain("if (!c) notFound();");
    expect(c).toContain('canDelete={admin.role === "super"}');
    expect(c).toContain('canSecure={mayRun(admin.role, "sign_out")}');
    expect(c).toContain("<CustomerNotes");
    expect(c).toContain("<CustomerActions");
    expect(c).not.toMatch(/toLocale(Date|Time)?String\(\)/);
  });
  test("the routes: users area, rate limits, and the server half does the checks", () => {
    expect(src("app/api/admin/users/[id]/support/route.ts")).toContain("}, [10, 60_000]);");
    expect(src("app/api/admin/users/[id]/notes/route.ts")).toContain('adminRoute<{ params: { id: string } }>("users"');
    expect(src("lib/admin/customers.ts")).toContain('import "server-only";');
  });
  test("both schema files carry the notes table", () => {
    for (const f of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const s = src(f);
      expect(s).toContain("model CustomerNote {");
      expect(s).toContain("customerNotes      CustomerNote[]");
    }
  });
});
