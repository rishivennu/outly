/**
 * R1498 Outreach inbox: the founder's outreach job posts its leads and emails to /api/outreach/sync, and
 * /admin/outreach shows every email and reply in one place. Rules (words, filters, tiles, reply link, batch shape),
 * the ingest (upsert by email, one message per key, unread on a person's reply, read again on the founder's own
 * reply, whatever order they arrive in), one bad item never refusing the rest, and the route's switch and bearer check. Run with TEST_DB=r1498-a.db.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { clip, FILTERS, inFilter, preview, readBatch, readEngine, replyHref, STATUS_WORD, OUTREACH_STATUSES, totals } from "../lib/outreach/shape";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const T0 = "2026-12-16T10:00:00+00:00";
const later = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

describe("R1498 rules", () => {
  test("every status has a word and a tone", () => {
    for (const s of OUTREACH_STATUSES) expect(STATUS_WORD[s].label.length).toBeGreaterThan(2);
    expect(STATUS_WORD.opted_out.label).toBe("Said no");
  });
  test("filters pick the right threads", () => {
    const r = (status: string, unread = false) => ({ status, unread });
    expect(inFilter("new", r("replied", true))).toBe(true);
    expect(inFilter("new", r("replied"))).toBe(false);
    expect(inFilter("sent", r("followed"))).toBe(true);
    expect(inFilter("no", r("opted_out"))).toBe(true);
    expect(inFilter("problem", r("failed"))).toBe(true);
    expect(inFilter("problem", r("sent"))).toBe(false);
    expect(FILTERS.map((f) => f.id)).toEqual(["all", "new", "replied", "no", "sent", "ready", "problem"]);
  });
  test("tiles: a no counts as a reply, bounces are not delivered", () => {
    const t = totals({ sent: 6, followed: 2, replied: 1, opted_out: 1, bounced: 2, ready: 9, rejected: 40 }, 1);
    expect(t).toEqual({ contacted: 12, replied: 1, saidNo: 1, bounced: 2, waiting: 9, unread: 1, replyRate: 0.2 });
    expect(totals({ ready: 3 }, 0).replyRate).toBeNull();
    expect(totals({ bounced: 2 }, 0).replyRate).toBeNull();
  });
  test("preview folds space and cuts at a word", () => {
    expect(preview("  hi\n\nthere  ")).toBe("hi there");
    const p = preview("word ".repeat(60), 50);
    expect(p.endsWith("...")).toBe(true);
    expect(p.length).toBeLessThanOrEqual(53);
    expect(preview(null)).toBe("");
  });
  test("reply link: Re: once, subject encoded", () => {
    expect(replyHref("a@b.example", "Quick question")).toBe("mailto:a@b.example?subject=Re%3A%20Quick%20question");
    expect(replyHref("a@b.example", "RE: Quick question")).toBe("mailto:a@b.example?subject=RE%3A%20Quick%20question");
    expect(replyHref("a@b.example", "")).toBe("mailto:a@b.example");
  });
  test("batch: emails lower-cased, unknown kind falls back, a bad item is named and the rest kept", () => {
    const ok = readBatch({ leads: [{ email: "Hello@Studio.Example", kind: "robot", status: "sent", sentAt: T0 }, { email: "x@y.example", status: "spam" }] });
    expect(ok.leads.map((l) => [l.email, l.kind])).toEqual([["hello@studio.example", "creator"]]);
    expect(ok.rejected).toEqual(["x@y.example"]);
    expect(ok.messages).toEqual([]);
    expect(ok.engine).toBeNull();
    const m = readBatch({ messages: [{ key: "<k1@x>", email: "x@y.example", direction: "sideways", kind: "first", body: "b", at: T0 }, { nope: 1 }], engine: { enabled: "yes" } });
    expect(m.rejected).toEqual(["<k1@x>", "messages#1", "engine"]);
    expect(() => readBatch({ leads: Array.from({ length: 501 }, (_, i) => ({ email: `l${i}@y.example`, status: "ready" })) })).toThrow();
    expect(() => readBatch({ leads: "nope" })).toThrow();
  });
  test("long text is cut, never refused, and an emoji is never split", () => {
    const b = readBatch({ messages: [{ key: "<long@x>", email: "x@y.example", direction: "in", kind: "reply", subject: "s".repeat(299) + "\u{1F600}", body: "b".repeat(25_000), at: T0 }] });
    expect(b.rejected).toEqual([]);
    expect(b.messages[0].body.length).toBe(20_000);
    expect(b.messages[0].subject).toBe("s".repeat(299));
    expect(clip("ab", 5)).toBe("ab");
  });
  test("engine line: unreadable = never synced", () => {
    expect(readEngine(null)).toBeNull();
    expect(readEngine("{")).toBeNull();
    expect(readEngine(JSON.stringify({ enabled: true }))).toBeNull();
    const e = { enabled: true, pausedReason: null, sentToday: 3, cap: 20, found: 30, rejected: 5, ranAt: T0 };
    expect(readEngine(JSON.stringify(e))).toEqual(e);
  });
});

let db: typeof import("../lib/db").db;
let ingest: typeof import("../lib/outreach/ingest").ingest;
const feed = (raw: unknown) => ingest(readBatch(raw));
beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ ingest } = await import("../lib/outreach/ingest"));
}, 60_000);

describe("R1498 ingest", () => {
  const email = "studio@lead.example";
  const lead = (status: string, extra: Record<string, unknown> = {}) => ({ email, brand: "Lead Studio", kind: "agency", country: "AU", status, subject: "Quick question", draft: "Hi there", ...extra });
  const msg = (key: string, direction: "out" | "in", kind: string, at: string, body = "text") => ({ key, email, direction, kind, subject: "Quick question", body, at });

  test("a lead, its first email, a reply and the founder's answer", async () => {
    let r = await feed(({ leads: [lead("ready", { foundAt: T0 })] }));
    expect(r).toEqual({ leads: 1, added: 0, orphans: [] });
    let row = await db.outreachLead.findUniqueOrThrow({ where: { email } });
    expect([row.status, row.unread, row.kind]).toEqual(["ready", false, "agency"]);

    r = await feed(({ leads: [lead("sent", { sentAt: later(5) })], messages: [msg("<first@x>", "out", "first", later(5))] }));
    expect(r.added).toBe(1);
    row = await db.outreachLead.findUniqueOrThrow({ where: { email } });
    expect([row.status, row.unread, row.lastAt.toISOString()]).toEqual(["sent", false, later(5)]);

    // the same batch again adds nothing
    r = await feed(({ messages: [msg("<first@x>", "out", "first", later(5))] }));
    expect(r.added).toBe(0);

    r = await feed(({ leads: [lead("replied", { sentAt: later(5), repliedAt: later(60) })], messages: [msg("<reply@y>", "in", "reply", later(60), "Sounds good,\n  tell me more")] }));
    row = await db.outreachLead.findUniqueOrThrow({ where: { email } });
    expect([row.status, row.unread, row.snippet]).toEqual(["replied", true, "Sounds good, tell me more"]);

    // an auto-reply never marks it unread on its own, and an older message never moves lastAt back
    await db.outreachLead.update({ where: { email }, data: { unread: false } });
    await feed(({ messages: [msg("<auto@y>", "in", "auto", later(30))] }));
    row = await db.outreachLead.findUniqueOrThrow({ where: { email } });
    expect([row.unread, row.lastAt.toISOString()]).toEqual([false, later(60)]);

    await db.outreachLead.update({ where: { email }, data: { unread: true } });
    await feed(({ messages: [msg("<mine@x>", "out", "manual", later(90))] }));
    row = await db.outreachLead.findUniqueOrThrow({ where: { email } });
    expect(row.unread).toBe(false);

    const all = await db.outreachMessage.findMany({ where: { leadId: row.id }, orderBy: { at: "asc" } });
    expect(all.map((m) => m.kind)).toEqual(["first", "auto", "reply", "manual"]);
  });

  test("a message with no lead comes back by key, and is taken once the lead arrives", async () => {
    const m = { key: "<o@z>", email: "nobody@lead.example", direction: "in", kind: "reply", body: "hi", at: T0 };
    const r = await feed({ messages: [m] });
    expect([r.added, r.orphans]).toEqual([0, ["<o@z>"]]);
    const r2 = await feed({ leads: [{ email: "nobody@lead.example", status: "replied", sentAt: T0 }], messages: [m] });
    expect([r2.added, r2.orphans]).toEqual([1, []]);
  });

  test("first sync of a thread already answered: the founder's reply after theirs marks it read", async () => {
    const e = "late@lead.example";
    // the job's repliedAt is its poll time, later than both emails
    await feed({ leads: [{ email: e, status: "replied", sentAt: later(0), repliedAt: later(300) }], messages: [
      { key: "<l1@x>", email: e, direction: "out", kind: "first", body: "hi", at: later(0) },
      { key: "<l2@y>", email: e, direction: "in", kind: "reply", body: "Tell me more", at: later(100) },
      { key: "<l3@x>", email: e, direction: "out", kind: "manual", body: "Here you go", at: later(200) },
    ] });
    const row = await db.outreachLead.findUniqueOrThrow({ where: { email: e } });
    expect([row.unread, row.snippet, row.lastAt.toISOString(), row.lastInAt?.toISOString()]).toEqual([false, "Tell me more", later(200), later(100)]);
  });

  test("an older reply arriving late never takes the preview or reopens the thread", async () => {
    const e = "order@lead.example";
    await feed({ leads: [{ email: e, status: "replied", sentAt: later(0) }], messages: [{ key: "<n2@y>", email: e, direction: "in", kind: "reply", body: "Second reply", at: later(50) }] });
    await db.outreachLead.update({ where: { email: e }, data: { unread: false } });
    await feed({ messages: [{ key: "<n1@y>", email: e, direction: "in", kind: "reply", body: "First reply", at: later(20) }] });
    const row = await db.outreachLead.findUniqueOrThrow({ where: { email: e } });
    expect([row.unread, row.snippet, row.lastAt.toISOString()]).toEqual([false, "Second reply", later(50)]);
  });

  test("the engine line is kept in Setting", async () => {
    await feed(({ engine: { enabled: false, pausedReason: "bounce rate 9%", sentToday: 4, cap: 20, found: 10, rejected: 2, ranAt: T0 } }));
    const s = await db.setting.findUniqueOrThrow({ where: { key: "outreach.engine" } });
    expect(readEngine(s.value)?.pausedReason).toBe("bounce rate 9%");
  });
});

describe("R1498 sync route", () => {
  const call = async (auth: string | null, body: unknown = { leads: [] }) => {
    const { POST } = await import("../app/api/outreach/sync/route");
    const { NextRequest } = await import("next/server");
    const h: Record<string, string> = { "content-type": "application/json" };
    if (auth) h.authorization = auth;
    return POST(new NextRequest("http://localhost/api/outreach/sync", { method: "POST", headers: h, body: typeof body === "string" ? body : JSON.stringify(body) }));
  };
  test("off without a long secret, 401 on a wrong one, 400 on a bad batch, 200 on a good one", async () => {
    const { env } = await import("../lib/env");
    const keep = env.OUTREACH_SYNC_SECRET;
    try {
      (env as { OUTREACH_SYNC_SECRET: string }).OUTREACH_SYNC_SECRET = "short";
      expect((await call("Bearer short")).status).toBe(503);
      const secret = "s".repeat(32);
      (env as { OUTREACH_SYNC_SECRET: string }).OUTREACH_SYNC_SECRET = secret;
      expect((await call(null)).status).toBe(401);
      expect((await call(`Bearer ${"x".repeat(32)}`)).status).toBe(401);
      expect((await call(`Bearer ${secret}`, "{nope")).status).toBe(400);
      expect((await call(`Bearer ${secret}`, { leads: "nope" })).status).toBe(400);
      const part = await call(`Bearer ${secret}`, { leads: [{ email: "not-an-email", status: "sent" }, { email: "fine@lead.example", status: "ready" }] });
      expect(await part.json()).toEqual({ ok: true, leads: 1, added: 0, orphans: [], rejected: ["not-an-email"] });
      const ok = await call(`Bearer ${secret}`, { leads: [{ email: "route@lead.example", status: "ready" }] });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ ok: true, leads: 1, added: 0, orphans: [], rejected: [] });
    } finally {
      (env as { OUTREACH_SYNC_SECRET: string }).OUTREACH_SYNC_SECRET = keep;
    }
  });
});

describe("R1498 wiring", () => {
  test("growth area, nav entry, both schemas, plain-text thread", () => {
    expect(read("app/admin/(panel)/outreach/page.tsx")).toContain('requireAdmin("growth")');
    expect(read("app/api/admin/outreach/route.ts")).toContain('adminRoute("growth"');
    expect(read("components/admin/AdminShell.tsx")).toContain('{ href: "/admin/outreach", label: "Outreach inbox", icon: Send, area: "growth", group: "Insights" }');
    for (const f of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const s = read(f);
      expect(s).toContain("model OutreachLead {");
      expect(s).toContain("model OutreachMessage {");
    }
    const v = read("components/admin/OutreachView.tsx");
    expect(v).not.toContain("dangerouslySetInnerHTML");
    expect(v).not.toContain("srcDoc");
    expect(v).toContain('url.protocol === "https:" || url.protocol === "http:"');
  });
});
