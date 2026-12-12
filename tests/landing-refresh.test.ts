import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { db } from "@/lib/db";
import { invalidate } from "@/lib/cache";
import { exportUser } from "@/lib/account";
import { renderExportPdf } from "@/lib/export-pdf";
import { appReviewInput, MAX_PUBLIC_REVIEWS } from "@/lib/marketing/app-review-core";
import { appReviewQueue, moderateAppReview, ownAppReview, publicAppReviews, reviewEligibility, submitAppReview, withdrawAppReview } from "@/lib/marketing/app-reviews";
import { publishProof } from "@/lib/marketing/publish-proof";
import { Testimonials } from "@/components/marketing/Testimonials";
import { hiddenAnchors, LANDING_DEFAULT, LANDING_SECTIONS } from "@/lib/landing";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const input = { quote: "The publishing workflow helped me keep the same content organized.", byline: "A creator", consent: true } as const;
const self = (id: string) => ({ id, actor: null, viewAs: null });
async function person(patch: Partial<Prisma.UserCreateInput> = {}) {
  const email = patch.email ?? `${randomUUID()}@example.invalid`;
  return db.user.create({ data: { name: "Fixture account", email, emailVerifiedFor: email, emailVerifiedAt: new Date(), createdAt: new Date(Date.now() - 90 * 86_400_000), ...patch } });
}
async function sent(userId: string, patch: Partial<Prisma.PostTargetUncheckedCreateWithoutPostInput> = {}) {
  return db.post.create({ data: { userId, targets: { create: { platform: "instagram", platformStatus: "published", platformPostId: randomUUID(), publishedAt: new Date(), ...patch } } } });
}
const current = (userId: string) => db.appReview.findUniqueOrThrow({ where: { userId } });

describe("verified and consented app reviews", () => {
  test("consent and text are validated without blocking ordinary international text", () => {
    expect(appReviewInput.parse({ ...input, byline: "  आशीष 👩‍💻  ", quote: input.quote.replace(" keep", "  \n keep") })).toEqual({ ...input, byline: "आशीष 👩‍💻" });
    for (const bad of [{ ...input, consent: false }, { ...input, consent: undefined }, { ...input, status: "published" }, { ...input, byline: "a\nb" }, { ...input, byline: "a\u202Eb" }, { ...input, quote: "a" + " ".repeat(30) + "b" }]) {
      expect(appReviewInput.safeParse(bad).success).toBe(false);
    }
  });
  test("real use requires a verified owner and a non-practice platform confirmation", async () => {
    const p = await person();
    for (const patch of [{ practice: true }, { platformPostId: "practice_example" }, { platformPostId: "" }, { platformPostId: null }, { publishedAt: null }, { publishedAt: new Date(Date.now() + 86_400_000) }, { platformStatus: "failed" }]) await sent(p.id, patch);
    expect(await reviewEligibility(self(p.id))).toContain("first real publish");
    await expect(submitAppReview(self(p.id), input)).rejects.toMatchObject({ status: 403 });
    await sent(p.id);
    expect(await reviewEligibility(self(p.id))).toBeNull();
    expect(await reviewEligibility({ ...self(p.id), actor: { id: "other", name: "Other", email: "other@example.invalid" } })).toContain("can’t submit");
    const viewing = { ...self(p.id), viewAs: { adminId: "admin-fixture", adminName: "Admin", adminLogin: "fixture", exp: Math.floor(Date.now() / 1000) + 60 } };
    await expect(submitAppReview(viewing, input)).rejects.toMatchObject({ status: 403, code: "REVIEW_NOT_ELIGIBLE" });
    await expect(withdrawAppReview(viewing)).rejects.toMatchObject({ status: 403, code: "REVIEW_OWNER" });
    const unverified = await person({ emailVerifiedFor: "old@example.invalid" });
    expect(await reviewEligibility(self(unverified.id))).toContain("Verify your email");
    const sample = await person({ email: "fake@SAMPLE.OUTLY.TEST" });
    expect(await reviewEligibility(self(sample.id))).toContain("can’t submit");
    const suspended = await person({ suspendedAt: new Date() });
    expect(await reviewEligibility(self(suspended.id))).toContain("can’t submit");
  });
  test("pending and edited reviews stay private, approvals are revision-safe, withdrawal and deletion remove them", async () => {
    const p = await person();
    await sent(p.id);
    expect(await publicAppReviews()).toEqual([]);
    expect(await submitAppReview(self(p.id), input)).toMatchObject({ status: "pending" });
    const original = await current(p.id);
    expect(await publicAppReviews()).toEqual([]);
    expect((await appReviewQueue()).find((r) => r.userId === p.id)?.user.email).toBe(p.email);
    await db.user.update({ where: { id: p.id }, data: { emailVerifiedFor: "different@example.invalid" } });
    await expect(moderateAppReview(p.id, "admin-fixture", { action: "publish", revision: original.revision })).rejects.toMatchObject({ status: 409 });
    await db.user.update({ where: { id: p.id }, data: { emailVerifiedFor: p.email } });
    await moderateAppReview(p.id, "admin-fixture", { action: "publish", revision: original.revision });
    expect(await publicAppReviews()).toEqual([{ quote: input.quote, byline: input.byline }]);
    await expect(moderateAppReview(p.id, "admin-fixture", { action: "publish", revision: original.revision })).rejects.toMatchObject({ status: 409 });
    await db.user.update({ where: { id: p.id }, data: { emailVerifiedFor: "different@example.invalid" } });
    expect(await publicAppReviews()).toEqual([]);
    await db.user.update({ where: { id: p.id }, data: { emailVerifiedFor: p.email, suspendedAt: new Date() } });
    expect(await publicAppReviews()).toEqual([]);
    await db.user.update({ where: { id: p.id }, data: { suspendedAt: null } });
    await db.postTarget.updateMany({ where: { post: { userId: p.id } }, data: { practice: true } });
    expect(await publicAppReviews()).toEqual([]);
    await db.postTarget.updateMany({ where: { post: { userId: p.id } }, data: { practice: false } });
    expect(await publicAppReviews()).toEqual([{ quote: input.quote, byline: input.byline }]);
    const beforeEdit = await current(p.id);
    const edited = { ...input, quote: `${input.quote} Scheduling helps too.` };
    await submitAppReview(self(p.id), edited);
    expect(await publicAppReviews()).toEqual([]);
    await expect(moderateAppReview(p.id, "admin-fixture", { action: "publish", revision: beforeEdit.revision })).rejects.toMatchObject({ status: 409 });
    await moderateAppReview(p.id, "admin-fixture", { action: "publish", revision: (await current(p.id)).revision });
    const exported = await exportUser(p.id);
    expect(exported.appReview?.consentAt).toBeInstanceOf(Date);
    expect(Number.isFinite(exported.appReview?.consentAt.getTime())).toBe(true);
    expect(exported.appReview).toMatchObject({ quote: edited.quote, byline: edited.byline, status: "published" });
    const pdf = renderExportPdf(exported).toString("latin1");
    expect(pdf).toContain("(App review)");
    expect(pdf).toContain(input.byline);
    expect(pdf).toContain("Scheduling helps too.");
    expect(pdf).not.toContain("admin-fixture");
    await moderateAppReview(p.id, "admin-fixture", { action: "hide", revision: (await current(p.id)).revision });
    expect(await publicAppReviews()).toEqual([]);
    await db.user.update({ where: { id: p.id }, data: { emailVerifiedAt: null } });
    await withdrawAppReview(self(p.id));
    expect(await ownAppReview(p.id)).toBeNull();
    await db.user.update({ where: { id: p.id }, data: { emailVerifiedAt: new Date() } });
    await submitAppReview(self(p.id), input);
    await moderateAppReview(p.id, "admin-fixture", { action: "publish", revision: (await current(p.id)).revision });
    await db.user.delete({ where: { id: p.id } });
    expect(await publicAppReviews()).toEqual([]);
    expect(await ownAppReview(p.id)).toBeNull();
  });
});

describe("real aggregates and landing presentation", () => {
  test("small cohorts and fake, future and old sends do not count; large cohorts are rounded down", async () => {
    await db.post.deleteMany();
    const first = await person();
    await sent(first.id);
    for (let i = 1; i < 9; i++) await sent((await person()).id);
    await sent((await person({ email: "seed@sample.outly.test" })).id);
    await sent((await person()).id, { practice: true });
    await sent((await person()).id, { platformPostId: "practice_fixture" });
    await sent((await person()).id, { publishedAt: new Date(Date.now() - 31 * 86_400_000) });
    await sent((await person()).id, { publishedAt: new Date(Date.now() + 86_400_000) });
    expect(await publishProof()).toBeNull();
    const tenth = await person();
    const nearBoundary = await sent(tenth.id, { publishedAt: new Date(Date.now() - 29 * 86_400_000) });
    invalidate("landing-publish-proof");
    expect(await publishProof()).toEqual({ publishers: 10, deliveries: 10 });
    await db.post.delete({ where: { id: nearBoundary.id } });
    for (let i = 0; i < 10; i++) await sent(first.id);
    invalidate("landing-publish-proof");
    expect(await publishProof()).toBeNull(); // many deliveries alone do not make a large enough cohort
    await sent(tenth.id);
    invalidate("landing-publish-proof");
    expect(await publishProof()).toEqual({ publishers: 10, deliveries: 20 });
    await sent((await person()).id);
    invalidate("landing-publish-proof");
    expect(await publishProof()).toEqual({ publishers: 10, deliveries: 20 });
  });
  test("public output is capped at twelve and never includes internal author fields", async () => {
    const ownerIds = [];
    try {
      for (let i = 0; i < MAX_PUBLIC_REVIEWS + 2; i++) {
        const owner = await person();
        ownerIds.push(owner.id);
        await sent(owner.id);
        await submitAppReview(self(owner.id), { ...input, byline: `Local creator ${i}` });
        await moderateAppReview(owner.id, "admin-fixture", { action: "publish", revision: (await current(owner.id)).revision });
      }
      const publicRows = await publicAppReviews();
      expect(publicRows).toHaveLength(MAX_PUBLIC_REVIEWS);
      expect(publicRows.map((row) => Object.keys(row).sort())).toEqual(Array.from({ length: MAX_PUBLIC_REVIEWS }, () => ["byline", "quote"]));
    } finally {
      await db.user.deleteMany({ where: { id: { in: ownerIds } } });
    }
  });
  test("zero approved quotes means no section; motion starts only when both rows can use distinct reviews", () => {
    const render = (n: number) => renderToStaticMarkup(createElement(Testimonials, { reviews: Array.from({ length: n }, (_, i) => ({ quote: `Fixture ${i} <b> text`, byline: `Fixture name ${i}` })) }));
    expect(render(0)).toBe("");
    expect(render(1)).toContain("Fixture 0 &lt;b&gt; text");
    expect(render(5)).toContain('data-marquee="false"');
    expect(render(5)).not.toContain("Pause reviews");
    expect(render(6)).toContain('data-marquee="true"');
    expect(render(6)).toContain("Pause reviews");
    expect(render(MAX_PUBLIC_REVIEWS).match(/<ul aria-hidden="true"/g)).toHaveLength(2);
  });
  test("retired sections do not render; review visibility switch does not add a public anchor", () => {
    const home = read("app/(marketing)/page.tsx");
    expect(home).toContain('on("reviews") && <Suspense fallback={null}><LandingTestimonials />');
    for (const retired of ["WhyOutlly", "GrowthEngine", "IntelligenceEngine", "Difference", "TimeSaved", "Comparison", "FinalCta", "Demo"]) expect(home).not.toContain(`<${retired}`);
    expect(LANDING_SECTIONS.map((s) => s.id)).toEqual(["hero", "platforms", "how", "try", "features", "trust", "reviews", "pricing", "faq"]);
    expect(hiddenAnchors({ ...LANDING_DEFAULT, sections: { ...LANDING_DEFAULT.sections, reviews: false } })).toContain("testimonials");
  });
});
