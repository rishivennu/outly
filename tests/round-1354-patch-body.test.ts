/**
 * R1354 (12-02): a PATCH of { quotaPolicy: "both" } to the Free plan also wrote postLimit 0, postPeriod "month",
 * maxUploadMb 0, replyLimit 0, captionVideos 0, burnCaptions true and note "" (restored from the November r2 preset
 * within two minutes). Zod 4's `.partial()` still fills every `.default()` for a missing key, and the route wrote the
 * whole parse. parsePatch / sentOnly keep only the keys the caller sent, at every PATCH that parsed a partial schema
 * with defaults: plans, FAQ, cost bills / recurring / budgets and workshops.
 * Also: Pip said to check usage "in the Content library". The studio map now says where usage really is.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PlanInput, FaqInput } from "@/lib/admin/schemas";
import { WorkshopPatch } from "@/lib/workshops/core";
import { parsePatch, sentOnly } from "@/lib/patch-body";
import { productBrief } from "@/lib/support/knowledge";

const src = (p: string) => readFileSync(p, "utf8");

describe("R1354 parsePatch", () => {
  test("the trap is real: Zod 4 partial() fills defaults for keys that were not sent", () => {
    const filled = PlanInput.partial().parse({ quotaPolicy: "both" }) as Record<string, unknown>;
    expect(filled.postLimit).toBe(0);
    expect(filled.burnCaptions).toBe(true);
  });

  test("only the keys that were sent come back", () => {
    expect(parsePatch(PlanInput, { quotaPolicy: "both" })).toEqual({ quotaPolicy: "both" });
    expect(parsePatch(FaqInput, { answer: "A long enough answer." })).toEqual({ answer: "A long enough answer." });
  });

  test("a key sent with its default value is kept, and sent keys are still validated and transformed", () => {
    expect(parsePatch(PlanInput, { postLimit: 0, note: "  Try it  " })).toEqual({ postLimit: 0, note: "Try it" });
    expect(() => parsePatch(PlanInput, { maxUploadMb: -1 })).toThrow();
    expect(() => parsePatch(PlanInput, { quotaPolicy: "nope" })).toThrow();
    expect(parsePatch(PlanInput, { perks: null, uploadMonthlyMb: null })).toEqual({ perks: null, uploadMonthlyMb: null });
  });

  test("odd bodies give nothing back instead of defaults", () => {
    expect(sentOnly({ a: 1 }, null)).toEqual({});
    expect(sentOnly({ a: 1 }, [1])).toEqual({});
    expect(sentOnly({ a: 1 }, "a")).toEqual({});
  });

  test("workshops: a capacity-only edit is only a capacity edit", () => {
    const raw = { capacity: 25 };
    const parsed = WorkshopPatch.parse(raw) as Record<string, unknown>;
    expect(parsed.timezone).toBe("Asia/Kolkata");
    expect(sentOnly(parsed, raw)).toEqual({ capacity: 25 });
  });

  test("no PATCH path parses a partial schema straight into an update any more", () => {
    for (const f of ["app/api/admin/plans/[id]/route.ts", "app/api/admin/faq/[id]/route.ts", "lib/costs/manual.ts"]) {
      expect(src(f)).not.toContain(".partial().parse(");
      expect(src(f)).toContain("parsePatch(");
    }
    expect(src("app/api/admin/workshops/[id]/route.ts")).toContain("sentOnly(body.workshop, (raw as { workshop?: unknown }).workshop)");
  });
});

describe("R1354 Pip knows where usage is", () => {
  test("the studio map names Home, Billing and Settings > Storage, and says Content is not it", async () => {
    const brief = await productBrief();
    expect(brief).toContain("Upload and storage usage is on Home, in Billing and in Settings > Storage; Content lists posts, not usage.");
    expect(brief).toContain("Storage: your files, what they take up, Trash and the upload meter");
    expect(brief).toContain("Billing (plan, invoices, cancel, and what you have used this period");
    expect(brief).toContain("Security: two-step sign-in and sign out everywhere, Data & Privacy: download my data, delete account");
  });
});
