/**
 * R1388b: the Suspended state. An admin puts one account on hold: accessFor returns the Free floor (no paid plan, no
 * grant), checkout and top-ups refuse with 403 ACCOUNT_SUSPENDED, and restoring brings the same plan straight back.
 * Nothing is cancelled. The admin route is pinned by source because admin sessions need the shared cookie jar.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const DAY = 86_400_000;
let db: typeof import("../lib/db").db;
let access: typeof import("../lib/billing/access");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  await (await import("../lib/billing/plans")).ensurePlans();
  access = await import("../lib/billing/access");
}, 60_000);
afterAll(() => jar.clear());

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const actor = { login: "support@outlly.test", role: "support" };
const failure = async (p: Promise<unknown>) => p.then(() => null, (e) => e as { status?: number; code?: string; message?: string });
async function person(verified = false) {
  const email = `r1388b-${tag()}@test.dev`;
  return db.user.create({ data: { name: `R ${tag()}`, email, passwordHash: "x", ...(verified ? { emailVerifiedAt: new Date(), emailVerifiedFor: email } : {}) } });
}
async function onPlan() {
  const p = await db.plan.create({ data: { slug: `r1388b-${tag()}`, name: "Quiet", priceMinor: 100, state: "hidden", aiDaily: 5, aiMonthly: 20 } });
  const u = await person(true);
  await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  return { u, p };
}
const src = (f: string) => readFileSync(f, "utf8");

describe("accessFor while suspended", () => {
  test("a paid account on hold gets the Free floor; restoring brings the plan back", async () => {
    const { u, p } = await onPlan();
    expect((await access.accessFor(u.id)).best).toMatchObject({ source: "paid" });
    expect((await access.accessFor(u.id)).best?.plan.slug).toBe(p.slug);

    const held = await access.setSuspended(u.id, true, actor, "chargeback");
    expect(held.changed).toBe(true);
    const now = await access.accessFor(u.id);
    expect(now.best?.source).toBe("free");
    expect(now.best?.plan.slug).toBe("free");
    expect(now.live).toEqual([]);
    expect(await db.subscription.count({ where: { userId: u.id, status: "active" } })).toBe(1);

    const back = await access.setSuspended(u.id, false, actor);
    expect(back.changed).toBe(true);
    expect((await access.accessFor(u.id)).best).toMatchObject({ source: "paid" });
    expect((await access.accessFor(u.id)).best?.plan.slug).toBe(p.slug);
  });

  test("an admin grant is ignored while on hold and works again after the restore", async () => {
    const u = await person(true);
    await access.createGrant({ email: u.email, plan: "creator", days: 14, note: "test" }, actor);
    expect((await access.accessFor(u.id)).best).toMatchObject({ source: "admin" });
    await access.setSuspended(u.id, true, actor);
    expect((await access.accessFor(u.id)).best?.source).toBe("free");
    await access.setSuspended(u.id, false, actor);
    expect((await access.accessFor(u.id)).best).toMatchObject({ source: "admin" });
  });

  test("a null suspendedAt changes nothing", async () => {
    const { u } = await onPlan();
    const row = await db.user.findUnique({ where: { id: u.id }, select: { suspendedAt: true } });
    expect(row?.suspendedAt).toBeNull();
    const before = await access.accessFor(u.id);
    expect(before.best?.source).toBe("paid");
    expect(before.live.length).toBe(1);
    expect(await failure(access.assertNotSuspended(u.id))).toBeNull();
    expect((await access.accessByEmail(u.email)).user?.suspendedAt).toBeNull();
  });
});

describe("setSuspended", () => {
  test("is idempotent and writes one audit row per real change, with the admin and reason", async () => {
    const u = await person();
    const a = await access.setSuspended(u.id, true, actor, "  abuse report  ");
    const b = await access.setSuspended(u.id, true, actor, "again");
    expect([a.changed, b.changed]).toEqual([true, false]);
    expect(b.suspendedAt?.getTime()).toBe(a.suspendedAt?.getTime());
    const rows = await db.auditLog.findMany({ where: { targetId: u.id, action: "account.suspend" } });
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ actor: actor.login, actorRole: "support", targetType: "user", note: "abuse report" });
    expect((await access.setSuspended(u.id, false, actor)).changed).toBe(true);
    expect((await access.setSuspended(u.id, false, actor)).changed).toBe(false);
    expect(await db.auditLog.count({ where: { targetId: u.id, action: "account.restore" } })).toBe(1);
  });

  test("an unknown account is a 404", async () => {
    expect(await failure(access.setSuspended("no-such-user", true, actor))).toMatchObject({ status: 404 });
  });

  test("assertNotSuspended refuses with 403 ACCOUNT_SUSPENDED and the plain copy", async () => {
    const u = await person();
    await access.setSuspended(u.id, true, actor);
    const e = await failure(access.assertNotSuspended(u.id));
    expect(e).toMatchObject({ status: 403, code: "ACCOUNT_SUSPENDED", message: "Your account is on hold. Contact support to restore it." });
    await access.setSuspended(u.id, false, actor);
    expect(await failure(access.assertNotSuspended(u.id))).toBeNull();
  });
});

describe("source pins", () => {
  test("checkout and top-ups refuse before the service is called", () => {
    for (const [f, call] of [["app/api/billing/checkout/route.ts", "startCheckout("], ["app/api/billing/topups/route.ts", "startTopUp("]] as const) {
      const s = src(f);
      const guard = s.indexOf("await assertNotSuspended(user.id)");
      expect([f, guard > 0]).toEqual([f, true]);
      expect([f, guard < s.lastIndexOf(call)]).toEqual([f, true]);
    }
  });

  test("auto-renew, beta code, trial and founding seat refuse on hold, before the service call", () => {
    for (const [f, call] of [["app/api/billing/autorenew/route.ts", "setAutoRenew("], ["app/api/billing/beta/route.ts", "redeemBetaCode("], ["app/api/billing/trial/route.ts", "startTrial("], ["app/api/founding/route.ts", "claimFounding("]] as const) {
      const s = src(f);
      const guard = s.indexOf("await assertNotSuspended(user.id)");
      expect([f, s.includes('import { assertNotSuspended } from "@/lib/billing/access"')]).toEqual([f, true]);
      expect([f, guard > 0 && guard < s.indexOf(`await ${call}`)]).toEqual([f, true]);
    }
    expect(src("app/api/billing/autorenew/route.ts")).toMatch(/if \(on\) await assertNotSuspended\(user\.id\)/);
    const t = src("app/api/billing/trial/route.ts");
    expect(t.indexOf("assertNotSuspended(user.id)")).toBeGreaterThan(t.indexOf("cancelTrial("));
    const fd = src("app/api/founding/route.ts");
    expect(fd.indexOf("assertNotSuspended(user.id)")).toBeGreaterThan(fd.indexOf("dismissFoundingPromo("));
    expect(fd.indexOf("assertNotSuspended(user.id)")).toBeLessThan(fd.indexOf("sendClaimLink(user.id)"));
  });

  test("the admin route needs the users permission and goes through setSuspended", () => {
    const s = src("app/api/admin/users/[id]/suspend/route.ts");
    expect(s).toMatch(/adminRoute<[^>]*>\("users"/);
    expect(s).toContain("setSuspended(");
    expect(s).toContain("adminEvent(");
    expect(s).not.toMatch(/export const (GET|PATCH|DELETE)/);
  });

  test("accessFor reads suspendedAt in the same parallel batch", () => {
    const s = src("lib/billing/access.ts");
    expect(s).toMatch(/Promise\.all\(\[[\s\S]*suspendedAt: true[\s\S]*\]\);/);
  });

  test("the admin panel mounts the control with a confirm", () => {
    expect(src("components/admin/PlanGrantsPanel.tsx")).toContain("<SuspendControl");
    expect(src("components/admin/SuspendControl.tsx")).toContain("<ConfirmDialog");
  });
});
