/** R1595 lane C: agent logs are redacted before they are stored, and every event of a turn carries its correlation id. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { digest, isCorrelationId, redactData, redactText, sha8 } from "../lib/agent/redact-core";

const CAPTION = "Sunrise run on the beach, swipe for the playlist #morning";
const EMAIL = "maya.k+test@example.dev";
const PHONE = "+91 98765 43210";
const TOKEN = "EAAGm0PX4ZCpsBAKZCwd1ZBq9ZA7Xz3ZCqABCDEF1234567890abcdef";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";

describe("redact-core", () => {
  test("a caption body becomes its length and a short hash", () => {
    expect(digest(CAPTION)).toEqual({ len: CAPTION.length, sha8: sha8(CAPTION) });
    expect(sha8(CAPTION)).toMatch(/^[0-9a-f]{8}$/);
    expect(sha8(CAPTION)).not.toBe(sha8(`${CAPTION}!`));
  });

  test("emails, phone numbers and tokens are stripped from free text", () => {
    const out = redactText(`mail ${EMAIL} or call ${PHONE}; Bearer ${TOKEN}; jwt ${JWT}; access_token=abc123`);
    for (const s of [EMAIL, PHONE, TOKEN, JWT, "abc123"]) expect(out).not.toContain(s);
    expect(out).toContain("[email]");
    expect(out).toContain("[phone]");
    expect(out).toContain("[token]");
  });

  test("R1595 review S5: correlation ids, uuids and cuids under id keys survive; a key under an id key is still caught", () => {
    const cid = randomUUID().replace(/-/g, "");
    const uuid = randomUUID();
    const out = redactData({ cid, correlationId: cid, id: uuid, mediaId: uuid, postIds: ["cmy5hn79800ajbvs0la4oj34j", uuid], taskId: "cmy5hyf8o00brp7hnowrl1fhc", sessionId: cid, mediaKey: TOKEN, ownerId: TOKEN });
    expect(out).toMatchObject({ cid, correlationId: cid, id: uuid, mediaId: uuid, postIds: ["cmy5hn79800ajbvs0la4oj34j", uuid], taskId: "cmy5hyf8o00brp7hnowrl1fhc" });
    expect(out.sessionId).toBe("[redacted]");
    expect(out.ownerId).toBe("[token]");
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  test("R1595 review N9: free-text entity keys are digested; a service's code name stays", () => {
    const words = "post about my sister's wedding";
    const keys = ["query", "tags", "keywords", "topic", "name", "filename", "handle", "handles", "note", "notes", "input"];
    const out = redactData(Object.fromEntries(keys.map((k) => [k, words])));
    for (const k of keys) expect(out[k]).toEqual(digest(words));
    expect(redactData({ name: "scheduledTargets" })).toEqual({ name: "scheduledTargets" });
    expect(redactData({ name: "Maya Rao" }).name).toEqual(digest("Maya Rao"));
  });

  test("R1595 review N12: a 13-digit epoch-ms stamp is not a phone number; real numbers still are", () => {
    expect(redactText("ts 1798352111753 ms 42")).toBe("ts 1798352111753 ms 42");
    expect(redactText("at 1700000000000")).toBe("at 1700000000000");
    for (const n of ["+91 98765 43210", "9876543210", "+1 (415) 555-0100", "+919876543210"]) expect(redactText(`call ${n}`)).toBe("call [phone]");
  });

  test("ids, counts and dates survive", () => {
    const out = redactData({ operationId: "cmabc1234567890abcdefghij", total: 57, at: new Date("2026-12-27T10:00:00Z"), kind: "generate_captions", tokensIn: 120 });
    expect(out).toEqual({ operationId: "cmabc1234567890abcdefghij", total: 57, at: "2026-12-27T10:00:00.000Z", kind: "generate_captions", tokensIn: 120 });
  });

  test("nested payloads: bodies hashed, secrets dropped, emails gone", () => {
    const out = redactData({
      changes: [{ targetId: "t1", before: "", after: CAPTION }, { targetId: "t2", caption: CAPTION }],
      account: { handle: "brand_main", accessToken: TOKEN, email: EMAIL },
      headers: { authorization: `Bearer ${TOKEN}` },
      note: `ping ${EMAIL}`,
      captions: [CAPTION, CAPTION],
    });
    const s = JSON.stringify(out);
    for (const x of [CAPTION, TOKEN, EMAIL]) expect(s).not.toContain(x);
    expect(s).toContain(sha8(CAPTION));
    expect((out.account as Record<string, unknown>).handle).toEqual(digest("brand_main"));
    expect((out.account as Record<string, unknown>).accessToken).toBe("[redacted]");
  });

  test("redactData does not change its input", () => {
    const input = { caption: CAPTION };
    redactData(input);
    expect(input.caption).toBe(CAPTION);
  });

  test("correlation ids are checked before they are stored", () => {
    expect(isCorrelationId("3f2a9c1e-4b7d-4c2a-9f1e-8d7c6b5a4f3e")).toBe(true);
    expect(isCorrelationId("x")).toBe(false);
    expect(isCorrelationId("a b c d e f g h")).toBe(false);
    expect(isCorrelationId(null)).toBe(false);
  });
});

describe("agentEvent stores only redacted data, with the correlation id", () => {
  let db: typeof import("../lib/db").db;
  let audit: typeof import("../lib/agent/audit");
  let ownerId = "";
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    audit = await import("../lib/agent/audit");
    const t = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    ownerId = (await db.user.create({ data: { name: "R", email: `r1595c-${t}@test.dev`, passwordHash: "x" } })).id;
  }, 60_000);
  afterAll(async () => {
    await db.$disconnect();
  });

  test("no caption, token, email or phone reaches the row", async () => {
    const cid = "3f2a9c1e-4b7d-4c2a-9f1e-8d7c6b5a4f3e";
    await audit.agentEvent(ownerId, {
      actor: "agent",
      type: "service.captions",
      summary: `Wrote captions for ${EMAIL} (${PHONE})`,
      correlationId: cid,
      data: { inspected: 3, changes: [{ targetId: "t1", after: CAPTION }], token: TOKEN, owner: { email: EMAIL } },
    });
    const row = await db.agentEvent.findFirstOrThrow({ where: { ownerId, type: "service.captions" } });
    const stored = JSON.stringify(row);
    for (const x of [CAPTION, TOKEN, EMAIL, PHONE]) expect(stored).not.toContain(x);
    expect(row.correlationId).toBe(cid);
    expect(JSON.parse(row.data!)).toMatchObject({ inspected: 3, cid, token: "[redacted]", changes: [{ targetId: "t1", after: { len: CAPTION.length, sha8: sha8(CAPTION) } }] });
  });

  test("a bad correlation id is not stored; an oversized body keeps only the marker and the id", async () => {
    await audit.agentEvent(ownerId, { actor: "agent", type: "bad.cid", summary: "x", correlationId: "not ok!" });
    expect((await db.agentEvent.findFirstOrThrow({ where: { ownerId, type: "bad.cid" } })).correlationId).toBeNull();
    const big = audit.eventData({ data: { list: Array.from({ length: 40 }, (_, i) => `row ${i} ${"word ".repeat(16)}`) }, correlationId: "abcdef12" });
    expect(JSON.parse(big!)).toEqual({ truncated: true, cid: "abcdef12" });
  });
});
