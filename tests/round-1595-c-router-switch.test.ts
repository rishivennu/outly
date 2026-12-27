/**
 * R1595 review 2 (S3): the router v2/legacy kill switch is listed by configChanges (audit row, admin bell, `changed`),
 * only a super admin can flip it, and Admin > Agent shows it as a labelled switch with a confirm before legacy.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

let db: typeof import("../lib/db").db;
let adminAuth: typeof import("../lib/admin/auth");
let route: typeof import("../app/api/admin/agent/route");
let config: typeof import("../lib/agent/config");
let core: typeof import("../lib/agent/admin-core");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  adminAuth = await import("../lib/admin/auth");
  route = await import("../app/api/admin/agent/route");
  config = await import("../lib/agent/config");
  core = await import("../lib/agent/admin-core");
}, 60_000);
afterAll(() => jar.clear());

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const req = (method: string, path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
async function signIn(role: "super" | "support") {
  jar.clear();
  const a = await db.adminUser.create({ data: { login: `r1595c-${role}-${tag()}`, name: `Admin ${role}`, role, passwordHash: "hash" } });
  await adminAuth.createAdminSession(a);
  return a;
}
const ctx = { params: {} } as never;
const patchAgent = (body: unknown) => route.PATCH(req("PATCH", "/api/admin/agent", body), ctx);

describe("router kill switch: config changes", () => {
  test("configChanges names the router flip both ways and nothing when it is unchanged", () => {
    const base = config.AgentConfig.parse({});
    expect(base.router).toBe("v2");
    expect(core.configChanges(base, { ...base, router: "legacy" })).toEqual(["router v2 -> legacy"]);
    expect(core.configChanges({ ...base, router: "legacy" }, base)).toEqual(["router legacy -> v2"]);
    expect(core.configChanges(base, { ...base })).toEqual([]);
  });

  test("support cannot flip it (403, still v2)", async () => {
    await signIn("support");
    expect((await patchAgent({ router: "legacy" })).status).toBe(403);
    expect((await config.agentConfig()).router).toBe("v2");
  });

  test("super flips to legacy: changed, audit row and bell list it; back to v2 the same way", async () => {
    const a = await signIn("super");
    expect((await patchAgent({ router: "old" })).status).toBe(400);
    const off = await patchAgent({ router: "legacy" });
    expect(off.status).toBe(200);
    const ob = await off.json();
    expect(ob.changed).toEqual(["router v2 -> legacy"]);
    expect(ob.config).toMatchObject({ router: "legacy", enabled: true });
    expect((await config.agentConfig()).router).toBe("legacy");
    const log = await db.auditLog.findFirst({ where: { action: "agent.config", targetType: "config" }, orderBy: { createdAt: "desc" } });
    expect(log).toMatchObject({ actor: a.login, actorRole: "super" });
    expect(JSON.stringify(log)).toContain("legacy");
    const bell = await db.adminEvent.findFirst({ where: { kind: "agent_config" }, orderBy: { createdAt: "desc" } });
    expect(bell?.body).toContain("router v2 -> legacy");
    const on = await patchAgent({ router: "v2" });
    expect((await on.json()).changed).toEqual(["router legacy -> v2"]);
    expect((await config.agentConfig()).router).toBe("v2");
    expect((await (await patchAgent({ router: "v2" })).json()).changed).toEqual([]);
  });
});

describe("router kill switch: Admin > Agent control", () => {
  const src = readFileSync("components/admin/AgentControls.tsx", "utf8");

  test("the switch is super-admin locked and legacy goes through a confirm", () => {
    expect(src).toMatch(/router: "v2" \| "legacy"/);
    expect(src).toMatch(/on=\{cfg\.router === "v2"\}[\s\S]{0,120}locked=\{locked\}\s*lockedNote="Super admin only"/);
    expect(src).toMatch(/v \? save\(\{ router: "v2" \}[^)]*\) : setAskLegacy\(true\)/);
    expect(src).toMatch(/open=\{askLegacy\}[\s\S]{0,400}onConfirm=\{\(\) => save\(\{ router: "legacy" \}/);
  });

  test("renders a labelled router row with text for the current state, read-only for non-super", async () => {
    const { AgentControls } = await import("../components/admin/AgentControls");
    const cfg = { enabled: true, autopilot: true, maxRunsPerTick: 2, sweepBudgetMs: 6000, maxStepsPerRun: 20, note: "" };
    const html = (router: "v2" | "legacy", canChange: boolean) =>
      renderToStaticMarkup(createElement(AgentControls, { initial: { config: { ...cfg, router }, changedAt: null, changedBy: null }, canChange }));
    const v2 = html("v2", true);
    expect(v2).toContain("Request router: v2 (new)");
    expect(v2).toContain("understood by the v2 router");
    const legacy = html("legacy", false);
    expect(legacy).toContain("Request router: legacy (old rules)");
    expect(legacy).toContain("use the old rules and planner");
    expect(legacy).toContain("Super admin only");
  });
});
