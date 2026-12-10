/*
 * R1425: a post to X can be text alone. The help centre keeps its answers in the database, so a row that still holds
 * the R1374 X answer is moved to today's once; an answer an admin wrote, and a row added after the move, stay.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

mock.module("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));

const { db } = await import("../lib/db");
const content = await import("../lib/marketing/content");
const { ensureFaq, OLD_X_ANSWERS } = await import("../lib/support/faq");

const KEY = "migrate:faq-x-text-1425";
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
let hadKey = false;
const clean = () => db.faqItem.deleteMany({ where: { question: { startsWith: "r1425 " } } });

beforeAll(async () => {
  hadKey = !!(await db.setting.findUnique({ where: { key: KEY } }));
}, 60_000);
afterAll(async () => {
  await clean();
  if (!hadKey) await db.setting.deleteMany({ where: { key: KEY } });
});

describe("R1425 the saved X answer", () => {
  test("the old and the new wording differ only by the text post", () => {
    expect(OLD_X_ANSWERS).toEqual([{ old: content.X_FAQ_A_1374, answer: content.X_FAQ_A }]);
    expect(content.X_FAQ_A_1374).toContain("A post to X carries a video of up to 140 seconds or up to 4 photos");
    expect(content.X_FAQ_A).toContain("A post to X is text alone, a video of up to 140 seconds or up to 4 photos");
    expect(content.X_FAQ_A).toMatch(/paid plans/);
    expect(/[\u2013\u2014]/.test(content.X_FAQ_A)).toBe(false);
  });

  test("a row with the R1374 answer gets today's once; an admin's answer and a later row stay", async () => {
    await db.setting.deleteMany({ where: { key: KEY } });
    await clean();
    // ensureFaq only migrates a table that already has rows
    await db.faqItem.create({ data: { category: "Publishing", question: "r1425 old", answer: content.X_FAQ_A_1374 } });
    await db.faqItem.create({ data: { category: "Publishing", question: "r1425 admin", answer: "Our own words about X." } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1425 old" } }))?.answer).toBe(content.X_FAQ_A);
    expect((await db.faqItem.findFirst({ where: { question: "r1425 admin" } }))?.answer).toBe("Our own words about X.");
    expect(await db.setting.findUnique({ where: { key: KEY } })).not.toBeNull();
    await db.faqItem.create({ data: { category: "Publishing", question: "r1425 again", answer: content.X_FAQ_A_1374 } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1425 again" } }))?.answer).toBe(content.X_FAQ_A_1374);
  }, 30_000);

  test("the move runs after the platform answers and before the seed-only steps", () => {
    expect(read("lib/support/faq.ts")).toMatch(/await fixPlatformAnswers\(\);\n\s+await fixXTextAnswer\(\);/);
  });
});
