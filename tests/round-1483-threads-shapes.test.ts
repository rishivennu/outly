/**
 * R1483: a real Threads delivery read as "field unknown". Every plausible body shape now gives the reply, the docs shape
 * reads exactly as before, and the body's outline (shapeOf) is kept with the last delivery and logged, with no PII in it.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { parseThreadsWebhook, shapeOf } from "../lib/threads/webhook";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");

const VALUE = { id: "9100001", username: "replier_one", text: "Hello there", media_type: "TEXT_POST", replied_to: { id: "9100000" }, root_post: { id: "9100000", owner_id: "7700001", username: "owner_one" }, timestamp: "2026-01-02T03:04:05+0000" };
const DOC = { app_id: "5500001", topic: "moderate", target_id: "7700001", time: 1767323045, subscription_id: "6600001", has_uid_field: false, values: { value: VALUE, field: "replies" } };
const EXPECTED = { ownerId: "7700001", ownerUsername: "owner_one", replyId: "9100001", mediaId: "9100000", parentId: null, text: "Hello there", username: "replier_one", sentAt: new Date("2026-01-02T03:04:05Z") };
const ids = (b: unknown) => parseThreadsWebhook(b).replies.map((r) => r.replyId);
/** Every value in VALUE and DOC (ids, names, text, times), none of which may show in a shape. */
const PII = ["9100001", "9100000", "7700001", "5500001", "6600001", "replier_one", "owner_one", "Hello", "moderate", "TEXT_POST", "2026", "1767323045"];
const clean = (s: string) => PII.filter((p) => s.includes(p));

const SHAPES: Record<string, unknown> = {
  "values as an array": { ...DOC, values: [{ field: "replies", value: VALUE }] },
  "entry items with values": { object: "threads", entry: [{ time: 1767323045, values: { field: "replies", value: VALUE } }] },
  "entry items with values as an array": { entry: [{ values: [{ field: "replies", value: VALUE }] }] },
  "entry items with a direct field and value": { object: "threads", entry: [{ id: "7700001", time: 1767323045, field: "replies", value: VALUE }] },
  "a top-level field and value": { app_id: "5500001", time: 1767323045, field: "replies", value: VALUE },
  "an empty field with a reply value": { ...DOC, values: { field: "", value: VALUE } },
  "no field with a reply value": { ...DOC, values: { value: VALUE } },
  "values as the reply itself": { ...DOC, values: VALUE },
  "values as an array of replies": { ...DOC, values: [VALUE] },
  "a value sent as a JSON string": { ...DOC, values: { field: "replies", value: JSON.stringify(VALUE) } },
  "values sent as a JSON string": { ...DOC, values: JSON.stringify({ field: "replies", value: VALUE }) },
  "a bare reply": VALUE,
};

describe("parseThreadsWebhook, every shape", () => {
  test("the docs shape reads exactly as before", () => {
    const w = parseThreadsWebhook(DOC);
    expect(w.fields).toEqual(["replies"]);
    expect(w.replies).toEqual([EXPECTED]);
  });
  for (const [name, body] of Object.entries(SHAPES))
    test(name, () => {
      const w = parseThreadsWebhook(body);
      expect(w.fields).toEqual(["replies"]);
      expect(w.replies).toEqual([{ ...EXPECTED, sentAt: w.replies[0]?.sentAt ?? EXPECTED.sentAt }]);
      expect(w.replies[0].sentAt.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    });
  test("a value that is not a reply, with no field, gives no reply and stays unknown", () => {
    expect(parseThreadsWebhook({ values: { value: { id: "1" } } })).toMatchObject({ fields: ["unknown"], replies: [] });
    expect(parseThreadsWebhook({ values: { value: { root_post: { id: "1", owner_id: "2" } } } }).replies).toEqual([]);
    expect(parseThreadsWebhook({ entry: [{ value: { text: "x" } }] }).replies).toEqual([]);
  });
  test("an odd field name is stored and logged as #: an id, an @name, text with spaces", () => {
    const odd = ["9100001", "@owner_one", "Hello there friend", "a".repeat(60)];
    const w = parseThreadsWebhook(odd.map((field) => ({ values: { field, value: { id: "1" } } })));
    expect(w.fields).toEqual(["#"]);
    expect(clean(w.fields.join(","))).toEqual([]);
    expect(parseThreadsWebhook({ values: { field: "replies_v2", value: {} } }).fields).toEqual(["replies_v2"]);
  });
  test("a named field other than replies is kept, even with a reply-like value", () => {
    expect(parseThreadsWebhook({ values: { field: "mentions", value: VALUE } })).toMatchObject({ fields: ["mentions"], replies: [] });
  });
  test("the same reply in two places of one body counts once", () => {
    expect(ids({ ...DOC, field: "replies", value: VALUE, entry: [{ values: [VALUE] }] })).toEqual(["9100001"]);
  });
  test("a huge body is capped, never a throw", () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ field: "replies", value: { ...VALUE, id: `r${i}` } }));
    expect(ids({ values: many }).length).toBeLessThanOrEqual(500);
    for (const b of [{ values: "{oops" }, { values: { value: "[1," } }, { entry: [null, 1, "x", { values: null }] }]) expect(parseThreadsWebhook(b).replies).toEqual([]);
  });
});

describe("shapeOf", () => {
  test("the docs shape", () => {
    expect(shapeOf(DOC)).toBe("top {app_id,has_uid_field,subscription_id,target_id,time,topic,values} ; values {field,value} ; value {id,media_type,replied_to,root_post,text,timestamp,username}");
  });
  test("entry, changes, arrays and strings", () => {
    expect(shapeOf({ object: "threads", entry: [{ id: "1", changes: [{ field: "replies", value: VALUE }] }] })).toBe("top {entry,object} ; entry[0] {changes,id} ; changes[0] {field,value} ; value {id,media_type,replied_to,root_post,text,timestamp,username}");
    expect(shapeOf([DOC, DOC])).toStartWith("top array(2) ; [0] {app_id,");
    expect(shapeOf({ values: [{ field: "replies", value: "x" }] })).toBe("top {values} ; values array(1) ; value string");
    expect(shapeOf({ values: JSON.stringify({ field: "replies", value: VALUE }) })).toContain("values {field,value} ; value {id,");
    for (const b of [null, 1, "x", []]) expect(shapeOf(b)).toMatch(/^top (null|number|string|array\(0\))$/);
  });
  test("no value of any shape gets in: no ids, names, text or times", () => {
    for (const body of [DOC, ...Object.values(SHAPES)]) expect(clean(shapeOf(body))).toEqual([]);
  });
  test("a key that is not a plain name (an id, an email) shows as #, and the line is capped", () => {
    const s = shapeOf({ values: { "7700001": VALUE, "someone@example.com": 1, field: "replies" } });
    expect(s).toBe("top {values} ; values {#,field}");
    const wide = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`key_${"k".repeat(30)}_${i}`, 1]));
    expect(shapeOf({ ...wide, values: wide }).length).toBeLessThanOrEqual(400);
  });
});

describe("the route keeps and logs the shape", () => {
  const SECRET = "threads-secret-1483";
  let ingest: typeof import("../lib/threads/ingest");
  let route: typeof import("../app/api/webhooks/threads/route");
  let keys: typeof import("../lib/social/keys");
  beforeAll(async () => {
    const settings = await import("../lib/settings");
    keys = await import("../lib/social/keys");
    ingest = await import("../lib/threads/ingest");
    route = await import("../app/api/webhooks/threads/route");
    await settings.saveConfig("platforms", { threads: { clientId: "th-id-1483", clientSecret: SECRET } });
  }, 60_000);
  afterAll(() => keys.__setKeys(undefined));
  const post = (raw: string) => route.POST(new NextRequest("http://localhost/api/webhooks/threads", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}` } }));

  test("a new shape: the reply is read, the shape is stored and logged once, with no PII", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      const raw = JSON.stringify(SHAPES["entry items with a direct field and value"]);
      expect((await post(raw)).status).toBe(200);
      const logged = info.mock.calls.filter((c) => String(c[0]).startsWith("[threads webhook] shape"));
      expect(logged).toHaveLength(1);
      expect(clean(logged[0].map(String).join(" "))).toEqual([]);
      expect(logged[0].slice(1)).toEqual(["top {entry,object} ; entry[0] {field,id,time,value} ; value {id,media_type,replied_to,root_post,text,timestamp,username}", "fields", "replies"]);
      const last = await ingest.lastDelivery();
      expect(last).toMatchObject({ fields: ["replies"], replies: 1, matched: false });
      expect(last!.shape).toBe(logged[0][1]);
      expect(clean(last!.shape)).toEqual([]);
    } finally {
      info.mockRestore();
    }
  });
  test("an unreadable body still logs its outline and says no fields", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      expect((await post(JSON.stringify({ hello: [1, 2] }))).status).toBe(200);
      expect(info.mock.calls.find((c) => String(c[0]).startsWith("[threads webhook] shape"))!.slice(1)).toEqual(["top {hello}", "fields", "none"]);
      expect(await ingest.lastDelivery()).toMatchObject({ fields: [], replies: 0, shape: "top {hello}" });
    } finally {
      info.mockRestore();
    }
  });
  test("an older stored delivery without a shape reads as an empty shape", async () => {
    const { db } = await import("../lib/db");
    const value = JSON.stringify({ at: new Date().toISOString(), fields: ["replies"], replies: 1, matched: true });
    await db.setting.upsert({ where: { key: ingest.LAST_DELIVERY_KEY }, create: { key: ingest.LAST_DELIVERY_KEY, value }, update: { value } });
    expect((await ingest.lastDelivery())!.shape).toBe("");
  });
  test("the admin card shows the shape after the field", () => {
    const form = src("components/admin/PlatformKeysForm.tsx");
    expect(form).toContain("matched: boolean; shape?: string }");
    expect(form).toContain('{last.shape ? <>, shape <code className="break-all text-xs">{last.shape}</code></> : null}');
  });
});
