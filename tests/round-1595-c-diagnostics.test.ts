/** R1595 lane C: Admin > Agent > Diagnostics groups router v2 turns by correlation id and shows only redacted data. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const CAPTION = "Our new reel about chai and code, link in bio";
const EMAIL = "owner.real@example.dev";

let db: typeof import("../lib/db").db;
let audit: typeof import("../lib/agent/audit");
let diag: typeof import("../lib/admin/agent-diagnostics");
let ownerId = "";
const T = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const CID1 = `c1-${T}`.replace(/[^A-Za-z0-9_-]/g, "");
const CID2 = `c2-${T}`.replace(/[^A-Za-z0-9_-]/g, "");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  audit = await import("../lib/agent/audit");
  diag = await import("../lib/admin/agent-diagnostics");
  ownerId = (await db.user.create({ data: { name: "D", email: `r1595d-${T}@test.dev`, passwordHash: "x" } })).id;
  const log = (cid: string, stage: "route" | "state" | "service" | "outcome", data: Record<string, unknown>) => audit.agentLog(ownerId, { correlationId: cid, stage, data });
  await log(CID1, "route", { kind: "new", objective: "retrieve_scheduled", source: "rules", confidence: 1 });
  await log(CID1, "state", { before: null, after: { objective: "retrieve_scheduled", platforms: ["instagram"] } });
  await log(CID1, "service", { name: "scheduledTargets", counts: { total: 57, restricted: 45 }, ms: 12 });
  await log(CID1, "outcome", { status: "done", inspected: 57, changed: 0 });
  await log(CID2, "route", { kind: "new", objective: "generate_missing_captions", source: "model", confidence: 0.8 });
  await log(CID2, "service", { name: "bulk.preview", changes: [{ targetId: "t1", after: CAPTION }], counts: { inspected: 10, generated: 4 } });
  // A row written before redaction existed: raw caption and email in data, cid only inside the JSON.
  await db.agentEvent.create({ data: { ownerId, actor: "agent", type: "v2.outcome", summary: `Mailed ${EMAIL}`, data: JSON.stringify({ cid: CID2, status: "partial", caption: CAPTION, email: EMAIL }) } });
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

describe("agent diagnostics", () => {
  test("turns by correlation id: route output, state before/after, service calls, counts, outcome", async () => {
    const d = await diag.agentDiagnostics({ window: "24h", role: "super", ownerId });
    const t1 = d.turns.find((t) => t.correlationId === CID1)!;
    expect(t1.route).toMatchObject({ kind: "new", objective: "retrieve_scheduled" });
    expect(t1.stateBefore).toBeNull();
    expect(t1.stateAfter).toMatchObject({ objective: "retrieve_scheduled" });
    expect(t1.services).toHaveLength(1);
    expect(t1.counts).toMatchObject({ total: 57, restricted: 45, inspected: 57, changed: 0 });
    expect(t1.outcome).toMatchObject({ status: "done" });
    expect(t1.events.map((e) => e.stage)).toEqual(["route", "state", "service", "outcome"]);
    expect(t1.owner).toBe(`r1595d-${T}@test.dev`);
  });

  test("nothing unredacted reaches the page, old rows included; support sees a masked email", async () => {
    const d = await diag.agentDiagnostics({ window: "24h", role: "support", ownerId });
    const s = JSON.stringify(d);
    expect(s).not.toContain(CAPTION);
    expect(s).not.toContain(EMAIL);
    expect(s).not.toContain(`r1595d-${T}@test.dev`);
    const t2 = d.turns.find((t) => t.correlationId === CID2)!;
    expect(t2.outcome).toMatchObject({ status: "partial", email: "[redacted]" });
    expect((t2.outcome as { caption: unknown }).caption).toMatchObject({ len: CAPTION.length });
  });

  test("R1595 review S5: the page shows the real correlation id and uuid-valued ids, not [token]", async () => {
    const cid = randomUUID().replace(/-/g, "");
    const mediaId = randomUUID();
    await audit.agentLog(ownerId, { correlationId: cid, stage: "service", data: { name: "scheduledTargets", mediaId, counts: { total: 1 } } });
    await audit.agentLog(ownerId, { correlationId: cid, stage: "outcome", data: { status: "done" } });
    const d = await diag.agentDiagnostics({ window: "24h", role: "super", correlationId: cid });
    expect(d.turns.map((t) => t.correlationId)).toEqual([cid]);
    const shown = JSON.stringify(d.turns[0]);
    expect(shown).not.toContain("[token]");
    expect(d.turns[0]!.events.every((e) => (e.data as { cid?: string } | null)?.cid === cid)).toBe(true);
    expect(d.turns[0]!.services[0]).toMatchObject({ name: "scheduledTargets", mediaId });
    expect(d.capped).toBe(false);
  });

  test("one turn by its correlation id", async () => {
    const d = await diag.agentDiagnostics({ window: "24h", role: "super", correlationId: CID2 });
    expect(d.turns.map((t) => t.correlationId)).toEqual([CID2]);
    expect(d.turns[0]!.events).toHaveLength(3);
  });

  test("turnsOf skips events with no correlation id and orders newest turn first", () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 27, 0, 0, s));
    const rows = [
      { id: "1", ownerId: "o", createdAt: at(1), type: "v2.route", level: "info", summary: "route", data: null, correlationId: "aaaaaaaa" },
      { id: "2", ownerId: "o", createdAt: at(5), type: "v2.route", level: "info", summary: "route", data: null, correlationId: "bbbbbbbb" },
      { id: "3", ownerId: "o", createdAt: at(2), type: "task.started", level: "info", summary: "x", data: null, correlationId: null },
    ];
    expect(diag.turnsOf(rows).map((t) => t.correlationId)).toEqual(["bbbbbbbb", "aaaaaaaa"]);
    expect(diag.stageOf("v2.service")).toBe("service");
    expect(diag.stageOf("task.started")).toBe("other");
  });

  test("source: super + support only, no-store on the route, page is dynamic and redacted", () => {
    const perms = readFileSync(join(ROOT, "lib/admin/perms.ts"), "utf8");
    expect(perms).toMatch(/agent: \["super", "support"\]/);
    const route = readFileSync(join(ROOT, "app/api/admin/agent/diagnostics/route.ts"), "utf8");
    expect(route).toContain('adminRoute("agent"');
    expect(route).toContain('"Cache-Control": "no-store"');
    expect(route).not.toMatch(/export const (POST|PATCH|PUT|DELETE)/);
    const page = readFileSync(join(ROOT, "app/admin/(panel)/agent/diagnostics/page.tsx"), "utf8");
    expect(page).toContain('requireAdmin("agent")');
    expect(page).toContain('dynamic = "force-dynamic"');
    expect(page).toContain("noStore()");
    // R1595 review N11, N14: the JSON blocks can be scrolled by keyboard, warnings and errors are "problems", a capped scan says so.
    expect(page).toMatch(/<pre tabIndex=\{0\} aria-label=\{label\}/);
    expect(page).toContain("focus-visible:outline");
    expect(page).toContain("problems");
    expect(page).not.toContain("warnings</Pill>");
    expect(page).toContain("d.capped");
  });
});
