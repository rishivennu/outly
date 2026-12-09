/**
 * R1373: workspaces. A workspace is one client or brand of an owner (a client brand profile, R1246), and the whole
 * studio can be switched into it. The pick is a cookie; getCurrentUser narrows `scope` to the workspace's accounts,
 * so every page that already honours `scope` shows only that workspace. Switching needs the "Multiple workspaces"
 * perk; making a workspace does not.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { PERKS, PERK_LABEL, hasPerk, perkBlock } from "../lib/billing/plan-rules";
import { WORKSPACE_KEY_MAX, WSP_COOKIE, baseScopeOf, fileOrigin, isWorkspaceKey, narrowScope, sortWorkspaces, visibleWorkspaces } from "../lib/workspaces-core";

type Jar = Map<string, { value: string; opts: Record<string, unknown> }>;
const jar: Jar = ((globalThis as { __testCookieJar?: Jar }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string | { name: string }) => jar.delete(typeof k === "object" ? k.name : k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let auth: typeof import("../lib/auth");
let profiles: typeof import("../lib/profiles");
let spaces: typeof import("../lib/workspaces");
let team: typeof import("../lib/team/service");
let listRoute: typeof import("../app/api/workspaces/route");
let activeRoute: typeof import("../app/api/workspaces/active/route");
let WS_COOKIE = "";
let ACCT_COOKIE = "";

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  auth = await import("../lib/auth");
  profiles = await import("../lib/profiles");
  spaces = await import("../lib/workspaces");
  team = await import("../lib/team/service");
  listRoute = await import("../app/api/workspaces/route");
  activeRoute = await import("../app/api/workspaces/active/route");
  ({ WS_COOKIE } = await import("../lib/team/roles"));
  ACCT_COOKIE = profiles.ACCT_COOKIE;
}, 60_000);
beforeEach(() => jar.clear());
afterAll(() => jar.clear());

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const DAY = 864e5;
const WITH = JSON.stringify(["workspaces", "shared-library"]);
const WITHOUT = JSON.stringify(["weekly-digest"]);
let n = 0;
const tag = () => `${++n}-${Date.now()}`;

async function person(name = "Person") {
  return db.user.create({ data: { name: `${name} ${++n}`, email: `r1373w-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
}
/** An owner on a paid plan whose perk list is `perks` (a JSON list, as the plan row stores it). */
async function ownerOn(perks: string, planName = "Test Studio") {
  const u = await person("Owner");
  const plan = await db.plan.create({ data: { slug: `t1373w-${tag()}`, name: planName, priceMinor: 100, state: "hidden", perks } });
  await db.subscription.create({ data: { userId: u.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  return { u, plan };
}
async function account(userId: string, platform = "instagram", status = "connected") {
  return db.socialAccount.create({ data: { userId, platform, platformUserId: `${platform}-${tag()}`, username: `acct${n}`, accessToken: encrypt("tok"), status } });
}
async function space(ownerId: string, key: string, name: string, accountIds: string[]) {
  return db.brandProfile.create({ data: { ownerId, scopeKey: key, name, objective: "sales", accountIds: JSON.stringify(accountIds) } });
}
async function seat(ownerId: string, member: { id: string; email: string }, role: "editor" | "manager", accountIds: string[] | null) {
  return db.teamMember.create({ data: { ownerId, userId: member.id, email: member.email, role, status: "active", tokenHash: `r1373w-${tag()}`, accountIds: accountIds ? JSON.stringify(accountIds) : null } });
}
/** Sign in for real (a signed session cookie in the jar); `inTeamOf` puts the person inside that owner's team. */
async function signIn(u: { id: string }, inTeamOf?: string) {
  jar.clear();
  await auth.createSession(u.id, { silent: true });
  if (inTeamOf) cookieApi.set(WS_COOKIE, inTeamOf);
}
const me = async () => (await auth.getCurrentUser())!;
const sorted = (ids: readonly string[] | null) => (ids ? [...ids].sort() : ids);

const H = { "content-type": "application/json", origin: "http://localhost", host: "localhost" };
const ctx = { params: {} } as never;
const list = () => listRoute.GET(new NextRequest("http://localhost/api/workspaces", { headers: H }), ctx);
const pick = (body: unknown) => activeRoute.POST(new NextRequest("http://localhost/api/workspaces/active", { method: "POST", headers: H, body: JSON.stringify(body) }), ctx);

describe("R1373 workspace rules", () => {
  test("a workspace key is a short string with no spaces or control characters", () => {
    expect(WSP_COOKIE).toBe("ol_wsp");
    expect(WORKSPACE_KEY_MAX).toBe(100);
    expect(isWorkspaceKey("acme")).toBe(true);
    expect(isWorkspaceKey("a".repeat(100))).toBe(true);
    for (const bad of ["", "a".repeat(101), "a b", "a\nb", "a\tb", "a\u0000b", null, undefined, 7, {}]) expect([bad, isWorkspaceKey(bad)]).toEqual([bad, false]);
  });

  test("narrowing only ever shrinks: the workspace's accounts, cut to a limited member's own", () => {
    expect(narrowScope(null, ["a", "b", "a"])).toEqual(["a", "b"]);
    expect(narrowScope(["a", "c"], ["a", "b"])).toEqual(["a"]);
    expect(narrowScope(["c"], ["a", "b"])).toEqual([]);
    // No accounts means nothing, never everything (null).
    expect(narrowScope(null, [])).toEqual([]);
    expect(narrowScope(["a"], [])).toEqual([]);
  });

  test("the owner sees every workspace; a limited member only the ones holding an account of theirs", () => {
    const all = [
      { key: "acme", accountIds: ["a1", "a2"] },
      { key: "beta", accountIds: ["b1"] },
      { key: "empty", accountIds: [] },
    ];
    expect(visibleWorkspaces(all, null).map((w) => w.key)).toEqual(["acme", "beta", "empty"]);
    expect(visibleWorkspaces(all, ["a2"]).map((w) => w.key)).toEqual(["acme"]);
    expect(visibleWorkspaces(all, ["a1", "b1"]).map((w) => w.key)).toEqual(["acme", "beta"]);
    expect(visibleWorkspaces(all, [])).toEqual([]);
    expect(visibleWorkspaces(all, ["zz"])).toEqual([]);
  });

  test("the list is by name without regard to case, then by key", () => {
    const rows = [
      { key: "z", name: "beta" },
      { key: "b", name: "Acme" },
      { key: "a", name: "acme" },
      { key: "c", name: "Zeta" },
    ];
    expect(sortWorkspaces(rows).map((w) => w.key)).toEqual(["a", "b", "z", "c"]);
    expect(rows[0]!.key).toBe("z"); // the input is left alone
  });

  test("baseScopeOf is the scope before a workspace narrowed it; older objects carry only scope", () => {
    expect(baseScopeOf({ scope: ["a"], baseScope: null })).toBeNull();
    expect(baseScopeOf({ scope: ["a"], baseScope: ["a", "b"] })).toEqual(["a", "b"]);
    expect(baseScopeOf({ scope: ["a"] })).toEqual(["a"]);
    expect(baseScopeOf({ scope: null })).toBeNull();
  });

  test("a new upload records the person who sent it and the workspace they were in", () => {
    expect(fileOrigin({ id: "owner" })).toEqual({ uploadedById: "owner", workspaceKey: null });
    expect(fileOrigin({ id: "owner", actor: null, ws: null })).toEqual({ uploadedById: "owner", workspaceKey: null });
    expect(fileOrigin({ id: "owner", actor: { id: "member" }, ws: { key: "acme" } })).toEqual({ uploadedById: "member", workspaceKey: "acme" });
  });
});

describe("R1373 the two perks", () => {
  test("both exist, with the same words the Studio card has always shown", () => {
    expect(PERKS).toContain("workspaces");
    expect(PERKS).toContain("shared-library");
    expect(PERKS).toHaveLength(13); // R1410 added "agent"
    expect(PERK_LABEL.workspaces).toBe("Multiple workspaces");
    expect(PERK_LABEL["shared-library"]).toBe("Shared media library");
    const cards = read("lib/billing/plans.ts");
    expect(cards).toContain(`"${PERK_LABEL.workspaces}"`);
    expect(cards).toContain(`"${PERK_LABEL["shared-library"]}"`);
  });

  test("a plan with no perk list has every perk; a plan with a list has only what is on it", () => {
    expect(hasPerk({ perks: null }, "workspaces")).toBe(true);
    expect(hasPerk({ perks: ["workspaces"] }, "workspaces")).toBe(true);
    expect(hasPerk({ perks: ["workspaces"] }, "shared-library")).toBe(false);
    expect(hasPerk({ perks: [] }, "workspaces")).toBe(false);
    expect(perkBlock({ perks: [], planName: "Starter" }, "workspaces")).toBe("Multiple workspaces isn't part of Starter. Upgrade in Billing to turn it on.");
    expect(perkBlock({ perks: [], planName: "Starter" }, "shared-library")).toBe("Shared media library isn't part of Starter. Upgrade in Billing to turn it on.");
  });
});

describe("R1373 the picked workspace narrows the signed-in user", () => {
  test("owner on a plan with workspaces: scope is the workspace's accounts, baseScope stays everything", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const a2 = await account(o.id, "youtube");
    await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id, a2.id]);
    await signIn(o);
    let u = await me();
    expect([u.ws, u.scope, u.baseScope]).toEqual([null, null, null]);

    cookieApi.set(WSP_COOKIE, "acme");
    u = await me();
    expect(u.ws).toEqual({ key: "acme", name: "Acme" });
    expect(sorted(u.scope)).toEqual(sorted([a1.id, a2.id]));
    expect(u.baseScope).toBeNull();
    expect([u.id, u.role, u.actor]).toEqual([o.id, "owner", null]);
  });

  test("a pick is ignored when the plan has no workspaces, the key is another owner's, or it is junk", async () => {
    const { u: plain } = await ownerOn(WITHOUT, "Test Basic");
    const p1 = await account(plain.id);
    await space(plain.id, "acme", "Acme", [p1.id]);
    await signIn(plain);
    cookieApi.set(WSP_COOKIE, "acme");
    let u = await me();
    expect([u.ws, u.scope, u.baseScope]).toEqual([null, null, null]);
    expect(await spaces.resolveWorkspace(plain.id, "acme")).toBeNull();

    const { u: o } = await ownerOn(WITH);
    const { u: other } = await ownerOn(WITH);
    const x1 = await account(other.id);
    await space(other.id, "theirs", "Theirs", [x1.id]);
    await signIn(o);
    for (const key of ["theirs", "no-such-key", "bad key", "a".repeat(101)]) {
      cookieApi.set(WSP_COOKIE, key);
      u = await me();
      expect([key, u.ws, u.scope]).toEqual([key, null, null]);
    }
    expect(await spaces.resolveWorkspace(other.id, "theirs")).toEqual({ key: "theirs", name: "Theirs", accountIds: [x1.id] });
    expect(await spaces.resolveWorkspace(o.id, "theirs")).toBeNull();
    expect(await spaces.resolveWorkspace(o.id, "")).toBeNull();
    expect(await spaces.resolveWorkspace(o.id, null)).toBeNull();
  });

  test("a workspace with no accounts shows nothing, never everything", async () => {
    const { u: o } = await ownerOn(WITH);
    await account(o.id);
    await space(o.id, "empty", "Empty", []);
    await signIn(o);
    cookieApi.set(WSP_COOKIE, "empty");
    const u = await me();
    expect(u.ws).toEqual({ key: "empty", name: "Empty" });
    expect(u.scope).toEqual([]);
    expect(u.baseScope).toBeNull();
  });

  test("a member limited to some accounts: the workspace is cut to theirs, and one holding none of theirs is not entered", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const a2 = await account(o.id, "youtube");
    const b1 = await account(o.id);
    const c1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id, a2.id]);
    await space(o.id, "gamma", "Gamma", [c1.id]);
    const m = await person("Member");
    await seat(o.id, m, "editor", [a1.id, b1.id]);
    await signIn(m, o.id);

    let u = await me();
    expect([u.id, u.actor?.id, u.role, u.ws]).toEqual([o.id, m.id, "editor", null]);
    expect(sorted(u.scope)).toEqual(sorted([a1.id, b1.id]));
    expect(sorted(u.baseScope)).toEqual(sorted([a1.id, b1.id]));

    cookieApi.set(WSP_COOKIE, "acme");
    u = await me();
    expect(u.ws).toEqual({ key: "acme", name: "Acme" });
    expect(u.scope).toEqual([a1.id]);
    expect(sorted(u.baseScope)).toEqual(sorted([a1.id, b1.id]));
    // A link to a post in another workspace still opens: the check is against what the person may work on at all.
    expect(sorted(await profiles.requestScope(o.id))).toEqual(sorted([a1.id, b1.id]));

    cookieApi.set(WSP_COOKIE, "gamma");
    u = await me();
    expect(u.ws).toBeNull();
    expect(sorted(u.scope)).toEqual(sorted([a1.id, b1.id]));
  });

  test("a member with every account gets the whole workspace", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const a2 = await account(o.id, "youtube");
    await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id, a2.id]);
    const m = await person("Manager");
    await seat(o.id, m, "manager", null);
    await signIn(m, o.id);
    cookieApi.set(WSP_COOKIE, "acme");
    const u = await me();
    expect([u.id, u.role, u.ws?.key]).toEqual([o.id, "manager", "acme"]);
    expect(sorted(u.scope)).toEqual(sorted([a1.id, a2.id]));
    expect(u.baseScope).toBeNull();
    expect(await profiles.requestScope(o.id)).toBeNull();
  });

  test("the plan answer is kept for a minute, and a fresh read replaces it at once", async () => {
    const { u: o, plan } = await ownerOn(WITH);
    expect(await spaces.canUseWorkspaces(o.id)).toBe(true);
    await db.plan.update({ where: { id: plan.id }, data: { perks: WITHOUT } });
    expect(await spaces.canUseWorkspaces(o.id)).toBe(true); // still the kept answer
    expect(await spaces.workspacesOnPlan(o.id)).toEqual({ ok: false, planName: "Test Studio" });
    expect(await spaces.canUseWorkspaces(o.id)).toBe(false);
    await db.plan.update({ where: { id: plan.id }, data: { perks: WITH } });
    expect(await spaces.canUseWorkspaces(o.id)).toBe(false);
    spaces.forgetWorkspaceGate();
    expect(await spaces.canUseWorkspaces(o.id)).toBe(true);
  });
});

describe("R1373 posting from inside a workspace", () => {
  test("an account named outright is checked against the person; one picked for them comes from the workspace", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const b1 = await account(o.id);
    await account(o.id, "youtube");
    const inAcme = { id: o.id, scope: [a1.id], baseScope: null, ws: { name: "Acme" } };
    expect(await profiles.pinTargets(inAcme, [{ platform: "instagram", accountId: b1.id }], {})).toEqual({ instagram: b1.id });
    expect(await profiles.pinTargets(inAcme, [{ platform: "instagram" }], {})).toEqual({ instagram: a1.id });
    // A destination that already has an account keeps it.
    expect(await profiles.pinTargets(inAcme, [{ platform: "instagram" }], { instagram: b1.id })).toEqual({});

    // The workspace has no YouTube account, though the owner has one: the message names the workspace.
    const none = await profiles.pinTargets(inAcme, [{ platform: "youtube" }], {}).then(
      () => null,
      (e: { status: number; code: string; message: string }) => e,
    );
    expect(none).toMatchObject({ status: 403, code: "WORKSPACE" });
    expect(none!.message).toContain("Acme has no account on that platform");

    // A member limited to a1 can't name b1, in a workspace or out of one, and has no YouTube account at all.
    const limited = { id: o.id, scope: [a1.id], baseScope: [a1.id], ws: { name: "Acme" } };
    await expect(profiles.pinTargets(limited, [{ platform: "instagram", accountId: b1.id }], {})).rejects.toMatchObject({ status: 403, code: "ROLE" });
    await expect(profiles.pinTargets(limited, [{ platform: "youtube" }], {})).rejects.toMatchObject({ status: 403, code: "ROLE" });
  });

  test("the composer keeps the account a post is tied to when the person may work on it", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const b1 = await account(o.id);
    await account(o.id, "youtube");
    const inAcme = { id: o.id, scope: [a1.id], baseScope: null };
    expect((await profiles.composerAccounts(inAcme)).map((a) => a.id)).toEqual([a1.id]);
    expect((await profiles.composerAccounts(inAcme, { instagram: b1.id })).map((a) => a.id)).toEqual([b1.id]);
    const limited = { id: o.id, scope: [a1.id], baseScope: [a1.id] };
    expect((await profiles.composerAccounts(limited, { instagram: b1.id })).map((a) => a.id)).toEqual([]);
  });
});

describe("R1373 /api/workspaces and /api/workspaces/active", () => {
  test("the list is by name with a count of accounts, and says whether the plan can switch", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const a2 = await account(o.id, "youtube");
    const z1 = await account(o.id);
    await space(o.id, "zeta", "Zeta", [z1.id]);
    await space(o.id, "acme", "acme co", [a1.id, a2.id]);
    await db.brandProfile.create({ data: { ownerId: o.id, scopeKey: "", objective: "sales" } }); // the own brand is not a workspace
    await signIn(o);
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({
      workspaces: [
        { key: "acme", name: "acme co", accounts: 2 },
        { key: "zeta", name: "Zeta", accounts: 1 },
      ],
      active: null,
      canSwitch: true,
      planName: "Test Studio",
      owner: true,
    });
  });

  test("switching sets a long-lived, http-only cookie and drops the profile picked on Home", async () => {
    const { u: o } = await ownerOn(WITH);
    const z1 = await account(o.id);
    await space(o.id, "zeta", "Zeta", [z1.id]);
    await signIn(o);
    const res = await pick({ key: "zeta" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, active: "zeta" });
    expect(res.cookies.get(WSP_COOKIE)).toMatchObject({ value: "zeta", path: "/", httpOnly: true, sameSite: "lax", maxAge: 60 * 60 * 24 * 180 });
    expect(res.cookies.get(ACCT_COOKIE)).toMatchObject({ value: "", maxAge: 0 });

    cookieApi.set(WSP_COOKIE, "zeta");
    expect((await (await list()).json()).active).toBe("zeta");
    expect((await me()).scope).toEqual([z1.id]);

    // Back to everything.
    const back = await pick({ key: null });
    expect(back.status).toBe(200);
    expect(await back.json()).toEqual({ ok: true, active: null });
    expect(back.cookies.get(WSP_COOKIE)).toMatchObject({ value: "", maxAge: 0 });
    expect(back.cookies.get(ACCT_COOKIE)).toMatchObject({ value: "", maxAge: 0 });
  });

  test("a workspace that is not this owner's is a 404 and sets nothing; a broken body is a 400", async () => {
    const { u: o } = await ownerOn(WITH);
    const { u: other } = await ownerOn(WITH);
    await space(o.id, "mine", "Mine", [(await account(o.id)).id]);
    await space(other.id, "theirs", "Theirs", [(await account(other.id)).id]);
    await signIn(o);
    for (const key of ["theirs", "gone"]) {
      const res = await pick({ key });
      expect([key, res.status]).toEqual([key, 404]);
      expect((await res.json()).code).toBe("NOT_FOUND");
      expect(res.cookies.get(WSP_COOKIE)).toBeUndefined();
    }
    for (const body of [{ key: "" }, { key: "a".repeat(101) }, { key: 5 }, {}]) {
      const res = await pick(body);
      expect([JSON.stringify(body).slice(0, 20), res.status]).toEqual([JSON.stringify(body).slice(0, 20), 400]);
      expect(res.cookies.get(WSP_COOKIE)).toBeUndefined();
    }
  });

  test("without the perk: the list still loads, switching is the upgrade popup, and leaving always works", async () => {
    const { u: o } = await ownerOn(WITHOUT, "Test Basic");
    await space(o.id, "acme", "Acme", [(await account(o.id)).id]);
    await signIn(o);
    expect(await (await list()).json()).toMatchObject({ workspaces: [{ key: "acme", name: "Acme", accounts: 1 }], canSwitch: false, planName: "Test Basic", active: null });
    const res = await pick({ key: "acme" });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: "PLAN_LIMIT", feature: "perk", upgrade: "/billing", error: "Multiple workspaces isn't part of Test Basic. Upgrade in Billing to turn it on." });
    expect(res.cookies.get(WSP_COOKIE)).toBeUndefined();
    // A cookie left from a plan that had it reads as "All workspaces".
    cookieApi.set(WSP_COOKIE, "acme");
    expect((await (await list()).json()).active).toBeNull();
    const out = await pick({ key: null });
    expect(out.status).toBe(200);
    expect(out.cookies.get(WSP_COOKIE)).toMatchObject({ value: "", maxAge: 0 });
  });

  test("a limited member lists and enters only the workspaces that hold an account of theirs", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const a2 = await account(o.id, "youtube");
    const c1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id, a2.id]);
    await space(o.id, "gamma", "Gamma", [c1.id]);
    const m = await person("Editor");
    await seat(o.id, m, "editor", [a1.id]);
    await signIn(m, o.id);
    expect(await (await list()).json()).toEqual({ workspaces: [{ key: "acme", name: "Acme", accounts: 1 }], active: null, canSwitch: true, planName: "Test Studio", owner: false });
    const ok = await pick({ key: "acme" });
    expect(ok.status).toBe(200);
    expect(ok.cookies.get(WSP_COOKIE)?.value).toBe("acme");
    const no = await pick({ key: "gamma" });
    expect(no.status).toBe(404);
    expect(no.cookies.get(WSP_COOKIE)).toBeUndefined();
  });

  test("signed out: 401 on both", async () => {
    expect((await list()).status).toBe(401);
    expect((await pick({ key: "acme" })).status).toBe(401);
  });
});

describe("R1373 a member can be limited to one workspace", () => {
  test("the team card gets the workspaces that still have a connected account, with only those accounts", async () => {
    const { u: o } = await ownerOn(WITH);
    const a1 = await account(o.id);
    const gone = await account(o.id, "youtube", "disconnected");
    await space(o.id, "acme", "Acme", [a1.id, gone.id]);
    await space(o.id, "ghost", "Ghost", [gone.id]);
    await space(o.id, "empty", "Empty", []);
    const t = await team.teamFor(o.id);
    expect(t.spaces).toEqual([{ key: "acme", name: "Acme", accountIds: [a1.id] }]);
    const card = read("components/settings/TeamCard.tsx");
    expect(card).toContain("spaces={team.spaces ?? []}");
    expect(card).toContain("Only {w.name}");
  });
});

describe("R1373 the studio shows it", () => {
  test("the bar sits in the layout, lists the workspaces and reloads the page after a switch", () => {
    const layout = read("app/(studio)/layout.tsx");
    expect(layout).toContain('import { WorkspaceSwitcher } from "@/components/shell/WorkspaceSwitcher";');
    expect(layout).toContain("studioWorkspaces(user).catch(() => ({ list: [], canSwitch: false }))");
    expect(layout).toContain("<WorkspaceSwitcher list={spaces.list} canSwitch={spaces.canSwitch} />");
    expect(layout).toContain("ws: user.ws }}>");
    const bar = read("components/shell/WorkspaceSwitcher.tsx");
    expect(bar).toContain("if (!ws && (!canSwitch || list.length === 0)) return null;");
    expect(bar).toContain("data-workspace-bar");
    expect(bar).toContain('<label htmlFor="ws-pick"');
    expect(bar).toContain('<option value="">All workspaces</option>');
    expect(bar).toContain('api("/api/workspaces/active", { method: "POST", json: { key: key || null } })');
    expect(bar).toContain("window.location.reload();");
    expect(bar).toContain('role="status"');
  });

  test("what the browser keeps is keyed by the workspace too, so one workspace never shows another's cached answers", () => {
    const ctxSrc = read("components/shell/UserContext.tsx");
    expect(ctxSrc).toContain("ws?: { key: string; name: string } | null;");
    expect(ctxSrc).toContain('${u.ws ? `|${u.ws.key}` : ""}');
  });

  test("Settings calls the section Workspaces and says what the plan allows", () => {
    const card = read("components/settings/BrandProfileCard.tsx");
    expect(card).toContain('<h3 id="bp-clients-h" className="text-lg font-semibold tracking-tight">Workspaces</h3>');
    expect(card).toContain("No workspaces yet. Add one to see its numbers on their own.");
    expect(card).toContain('api<{ canSwitch: boolean; planName: string }>("/api/workspaces")');
    expect(card).toContain("Switching the whole studio into one workspace is not on the {plan.planName} plan.");
    expect(card).toContain("router.refresh()");
    // Members never manage workspaces (R1246).
    expect(card).toContain("{!workspace && <ClientsSection");
  });

  test("inside a workspace, Content Intelligence opens on that client and does not offer another", () => {
    expect(read("app/(studio)/intelligence/page.tsx")).toContain("workspaceClient={client}");
    expect(read("components/intelligence/IntelligenceView.tsx")).toContain("<ClientSwitcher value={client} onChange={switchClient} locked={!!workspaceClient} initial={initialProfiles} />");
    expect(read("components/intelligence/ClientSwitcher.tsx")).toContain("data-intel-workspace");
  });

  test("the new routes are open to team members: they are not under an owner-only path", async () => {
    const { memberBlock } = await import("../lib/team/roles");
    for (const role of ["editor", "manager"] as const) {
      expect(memberBlock(role, "GET", "/api/workspaces")).toBeNull();
      expect(memberBlock(role, "POST", "/api/workspaces/active")).toBeNull();
      expect(memberBlock(role, "GET", "/api/library")).toBeNull();
      expect(memberBlock(role, "PATCH", "/api/library/abc")).toBeNull();
      // Making or removing a workspace stays with the owner.
      expect(memberBlock(role, "PUT", "/api/settings/brand")).toBe("Only the workspace owner can change this.");
      expect(memberBlock(role, "DELETE", "/api/settings/brand")).toBe("Only the workspace owner can change this.");
    }
  });
});
