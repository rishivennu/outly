/**
 * R1594 Digital Products Store, the pure rules: what a payment must match before it pays an order, the access and
 * preview tokens, the purchase terms and FAQ words the brief asked for, the editor's text forms, the structured data
 * and the analytics URL scrubber. No database, no network.
 */
import { describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { majorToMinor, minorToMajor, pagesToText, textToList, textToPages, textToToc, tocToText } from "../components/admin/store/form";
import { scrubPrivateUrl } from "../lib/analytics/track";
import {
  DOWNLOAD_ERRORS,
  POLICY_LINKS,
  RESERVED_SLUGS,
  STORE_POLICY,
  chargeMinor,
  downloadError,
  isSlug,
  onPromo,
  parseToc,
  pickUtm,
  publishProblems,
  riskyClaims,
  slugify,
  sourceOf,
  standardFaqs,
} from "../lib/store/core";
import { verifyStoreWebhook } from "../lib/store/dodo";
import {
  REF_RE,
  accessToken,
  csvCell,
  isFullRefund,
  linkFresh,
  maskEmail,
  newOrderRef,
  nextAttemptAt,
  previewOk,
  previewToken,
  storeVerdict,
} from "../lib/store/rules";
import { majorUnits, productJsonLd } from "../lib/store/seo";

const ROOT = join(import.meta.dir, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

describe("R1594 purchase terms and FAQs, word for word", () => {
  test("the six standard questions, in the brief's order and words", () => {
    expect(standardFaqs({ supportEmail: "help@example.com", pageCount: 42 }).map((f) => f.q)).toEqual([
      "How will I receive my PDF?",
      "Do I need an Outlly account?",
      "Can I access it on my phone?",
      "What happens if I don't receive the email?",
      "What is the refund policy?",
      "Is this a recurring payment?",
    ]);
  });
  test("answers name the support address and the page count, and never promise a no-refunds ban", () => {
    const f = standardFaqs({ supportEmail: "help@example.com", pageCount: 42 });
    expect(f[2].a).toContain("42 pages");
    expect(f[3].a).toContain("help@example.com");
    expect(f[4].a).toMatch(/consumer protection/);
    expect(f.map((x) => x.a).join(" ")).not.toMatch(/no refunds|non-refundable/i);
    expect(f[5].a).toMatch(/pay once/i);
  });
  test("seven terms, each the brief asked for; the refund one is not an unconditional ban", () => {
    expect(STORE_POLICY.map((t) => t.title)).toEqual(["Digital product", "Delivery", "Personal-use licence", "Refund policy", "Delivery issues", "Disclaimer", "Privacy"]);
    const refund = STORE_POLICY[3].text;
    expect(refund).toMatch(/may be restricted/);
    expect(refund).toMatch(/consumer protection law/);
    expect(POLICY_LINKS.map((l) => l.href)).toEqual(["/store/terms", "/store/terms#refunds", "/terms", "/privacy", "/contact"]);
  });
});

describe("R1594 price, slug and copy rules", () => {
  test("a promo price charges only when it is lower than the price", () => {
    expect(chargeMinor({ priceMinor: 49900, promoPriceMinor: 13000 })).toBe(13000);
    expect(onPromo({ priceMinor: 49900, promoPriceMinor: 13000 })).toBe(true);
    expect(chargeMinor({ priceMinor: 49900, promoPriceMinor: 59900 })).toBe(49900);
    expect(chargeMinor({ priceMinor: 49900, promoPriceMinor: 0 })).toBe(49900);
    expect(chargeMinor({ priceMinor: 49900, promoPriceMinor: null })).toBe(49900);
  });
  test("slugs are readable and never one of the store's own paths", () => {
    expect(slugify("The Creator's Playbook: 2027 & Beyond")).toBe("the-creator-s-playbook-2027-and-beyond");
    expect(slugify("Order")).toBe("order-guide");
    expect(slugify("index")).toBe("index-guide");
    for (const r of RESERVED_SLUGS) expect(isSlug(r)).toBe(false);
    expect(isSlug("reels-playbook")).toBe(true);
    expect(isSlug("a--b")).toBe(false);
  });
  test("the AI and the editor flag invented claims, not ordinary words", () => {
    expect(riskyClaims(["Guaranteed results in 7 days", "Earn ₹50000 a month", "Read 1,000 customer reviews", "Plan a month of reels"])).toEqual([
      "Guaranteed results in 7 days",
      "Earn ₹50000 a month",
      "Read 1,000 customer reviews",
    ]);
  });
  test("publishing needs the essentials", () => {
    const ok = { title: "T", summary: "S", priceMinor: 13000, currency: "INR", currentVersionId: "v1", coverUrl: "https://x/c.jpg", benefits: '["a"]', toc: '[{"title":"a","items":[]}]' };
    expect(publishProblems(ok)).toEqual([]);
    expect(publishProblems({ ...ok, currentVersionId: null }).length).toBeGreaterThan(0);
  });
  test("UTM: only the known keys, trimmed and cleaned; the source falls back to ref, then direct", () => {
    const u = pickUtm({ utm_source: " Instagram ", utm_campaign: "launch<script>", evil: "x", ref: "bio" });
    expect(u).toEqual({ utm_source: "Instagram", utm_campaign: "launchscript", ref: "bio" });
    expect(sourceOf(u)).toBe("instagram");
    expect(sourceOf({ ref: "WhatsApp" })).toBe("whatsapp");
    expect(sourceOf({})).toBe("direct");
  });
  test("a stored table of contents survives bad JSON", () => {
    expect(parseToc("not json")).toEqual([]);
    expect(parseToc('[{"title":" A ","page":3,"items":[" x ",""]},{"title":""}]')).toEqual([{ title: "A", page: 3, items: ["x"] }]);
  });
});

describe("R1594 the editor's text forms", () => {
  test("prices in major units, without floating point", () => {
    expect(majorToMinor("130")).toBe(13000);
    expect(majorToMinor("₹ 499.5")).toBe(49950);
    expect(majorToMinor("999,99")).toBe(99999);
    expect(majorToMinor("12.345")).toBeNull();
    expect(majorToMinor("abc")).toBeNull();
    expect(minorToMajor(13000)).toBe("130");
    expect(minorToMajor(49950)).toBe("499.50");
  });
  test("table of contents round-trips", () => {
    const toc = [
      { title: "Getting started", page: 3, items: ["Why reels", "Your first week"] },
      { title: "Appendix", page: null, items: [] },
    ];
    expect(textToToc(tocToText(toc))).toEqual(toc);
  });
  test("lists drop bullets and blanks; pages read ranges", () => {
    expect(textToList("- one\n\n* two\n• three")).toEqual(["one", "two", "three"]);
    expect(textToPages("1, 3-5, 9")).toEqual([1, 3, 4, 5, 9]);
    expect(pagesToText([1, 3, 4, 5, 9])).toBe("1, 3-5, 9");
  });
});

describe("R1594 tokens", () => {
  test("order references use the look-alike-free alphabet", () => {
    for (let i = 0; i < 200; i++) expect(newOrderRef()).toMatch(REF_RE);
    expect(REF_RE.test("OS-0O1IL000")).toBe(false);
  });
  test("a preview link is signed per product and expires", () => {
    const now = Date.now();
    const t = previewToken("s3cret", "p1", now + 60_000);
    expect(previewOk("s3cret", "p1", t, now)).toBe(true);
    expect(previewOk("s3cret", "p2", t, now)).toBe(false);
    expect(previewOk("other", "p1", t, now)).toBe(false);
    expect(previewOk("s3cret", "p1", t, now + 120_000)).toBe(false);
    expect(previewOk("s3cret", "p1", `${now + 60_000}.forged`, now)).toBe(false);
  });
  test("a new issue time makes a different access link; links age out", () => {
    const a = accessToken("s", "e1", new Date(1_000));
    expect(a).not.toBe(accessToken("s", "e1", new Date(2_000)));
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(linkFresh(new Date(0), 30, 29 * 86_400_000)).toBe(true);
    expect(linkFresh(new Date(0), 30, 31 * 86_400_000)).toBe(false);
  });
  test("email retries back off, then give up", () => {
    const t0 = 0;
    expect(nextAttemptAt(1, t0)?.getTime()).toBe(60_000);
    expect(nextAttemptAt(5, t0)?.getTime()).toBe(240 * 60_000);
    expect(nextAttemptAt(6, t0)).toBeNull();
  });
  test("emails are masked; CSV cells cannot start a formula", () => {
    expect(maskEmail("reader@example.com")).not.toContain("reader");
    expect(csvCell("=HYPERLINK(1)")).not.toMatch(/^"?=/);
    expect(csvCell('a "b"')).toBe('"a ""b"""');
  });
});

describe("R1594 when a Dodo payment pays an order", () => {
  const order = { id: "ord1", dodoProductId: "pdt_1", currency: "INR", amountMinor: 13000, mode: "test" };
  const pay = (o: Record<string, unknown> = {}) =>
    ({ payment_id: "pay_1", status: "succeeded", total_amount: 13000, currency: "INR", product_cart: [{ product_id: "pdt_1", quantity: 1 }], metadata: { storeOrderId: "ord1" }, customer: { email: "Reader@Example.com" }, tax: 1983, ...o }) as any;
  test("a full match pays, with Dodo's email lower-cased", () => {
    expect(storeVerdict(order, pay(), "test")).toEqual({ ok: true, paymentId: "pay_1", email: "reader@example.com", taxMinor: 1983, method: "" });
  });
  test("every mismatch is refused", () => {
    expect(storeVerdict(order, pay(), "live")).toMatchObject({ ok: false, mismatch: true });
    expect(storeVerdict(order, pay({ metadata: { storeOrderId: "ord2" } }), "test")).toMatchObject({ ok: false, mismatch: true });
    expect(storeVerdict(order, pay({ total_amount: 100 }), "test")).toMatchObject({ ok: false, mismatch: true });
    expect(storeVerdict(order, pay({ currency: "USD" }), "test")).toMatchObject({ ok: false, mismatch: true });
    expect(storeVerdict(order, pay({ product_cart: [{ product_id: "pdt_9", quantity: 1 }] }), "test")).toMatchObject({ ok: false, mismatch: true });
    expect(storeVerdict(order, pay({ product_cart: [{ product_id: "pdt_1", quantity: 2 }] }), "test")).toMatchObject({ ok: false, mismatch: true });
    expect(storeVerdict(order, null, "test")).toMatchObject({ ok: false });
  });
  test("pending and failed are told apart from paid", () => {
    expect(storeVerdict(order, pay({ status: "processing" }), "test")).toMatchObject({ ok: false, pending: true });
    expect(storeVerdict(order, pay({ status: "failed" }), "test")).toMatchObject({ ok: false, failed: true });
    expect(storeVerdict(order, pay({ status: "cancelled" }), "test")).toMatchObject({ ok: false, failed: true });
  });
  test("a full refund ends access, a partial one does not", () => {
    expect(isFullRefund({ refund_status: "full" }, 13000)).toBe(true);
    expect(isFullRefund({ refund_status: "partial" }, 13000)).toBe(false);
    expect(isFullRefund({ refunds: [{ amount: 13000, status: "succeeded" }] }, 13000)).toBe(true);
    expect(isFullRefund({ refunds: [{ amount: 3000, status: "succeeded" }] }, 13000)).toBe(false);
  });
});

describe("R1594 webhook signature (Standard Webhooks)", () => {
  const secret = `whsec_${randomBytes(24).toString("base64")}`;
  const sign = (id: string, ts: number, body: string, key = secret) => `v1,${createHmac("sha256", Buffer.from(key.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
  const h = (id: string, ts: number, sig: string) => new Headers({ "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": sig });
  const body = JSON.stringify({ type: "payment.succeeded", data: { payment_id: "pay_1" } });
  const now = Date.now();
  const ts = Math.floor(now / 1000);
  test("the exact raw body with a fresh timestamp passes", () => {
    expect(verifyStoreWebhook(secret, body, h("msg_1", ts, sign("msg_1", ts, body)), now)).toBe(true);
  });
  test("a changed body, another secret, a replayed old timestamp or missing headers fail", () => {
    expect(verifyStoreWebhook(secret, body.replace("pay_1", "pay_2"), h("msg_1", ts, sign("msg_1", ts, body)), now)).toBe(false);
    expect(verifyStoreWebhook(secret, body, h("msg_1", ts, sign("msg_1", ts, body, `whsec_${randomBytes(24).toString("base64")}`)), now)).toBe(false);
    expect(verifyStoreWebhook(secret, body, h("msg_1", ts - 3600, sign("msg_1", ts - 3600, body)), now)).toBe(false);
    expect(verifyStoreWebhook(secret, body, new Headers(), now)).toBe(false);
    expect(verifyStoreWebhook("", body, h("msg_1", ts, sign("msg_1", ts, body)), now)).toBe(false);
  });
});

describe("R1594 SEO and privacy", () => {
  const p = {
    id: "p1", slug: "reels-playbook", title: "Reels Playbook", subtitle: "Sub", headline: "", summary: "Summary", paragraphs: [], currency: "INR", priceMinor: 49900, chargeMinor: 13000, onPromo: true,
    benefits: [], outcomes: [], audience: [], problems: [], toc: [], faqs: [], terms: "", coverUrl: "", pageCount: 40, sizeBytes: 1000, previews: [], seoTitle: "", seoDescription: "", updatedAt: "", url: "",
  } as any;
  test("Product data: the price charged, in major units, and no ratings or reviews", () => {
    const j = productJsonLd(p, "https://www.example.com/", "https://www.example.com/og/store/reels-playbook.png") as any;
    expect(j["@type"]).toBe("Product");
    expect(j.offers).toMatchObject({ price: "130.00", priceCurrency: "INR", url: "https://www.example.com/store/reels-playbook", availability: "https://schema.org/InStock" });
    expect(JSON.stringify(j)).not.toMatch(/aggregateRating|review/i);
    expect(majorUnits(49950)).toBe("499.50");
  });
  test("analytics never sees a store link's key", () => {
    expect(scrubPrivateUrl("https://x.com/store/access/abcDEF_123-xyz?e=LIMIT")).toBe("https://x.com/store/access/-?e=LIMIT");
    expect(scrubPrivateUrl("https://x.com/store/order/confirmation?o=OS-ABCDEFGH&k=secretKey123")).toBe("https://x.com/store/order/confirmation?o=OS-ABCDEFGH&k=-");
    expect(scrubPrivateUrl("https://x.com/store/p?preview=123.sig&utm_source=ig")).toBe("https://x.com/store/p?preview=-&utm_source=ig");
  });
  test("every download refusal has words", () => {
    for (const c of ["EXPIRED", "NOT_FOUND", "LIMIT", "NO_ACCESS", "STORAGE_DOWN", "FILE_MISSING"]) expect(DOWNLOAD_ERRORS[c]).toBeTruthy();
    expect(downloadError("WHATEVER")).toMatch(/didn't start/);
    expect(downloadError(null)).toBe("");
  });
});

describe("R1594 wiring", () => {
  test("the store pages are public, private pages are noindex, and /api/store needs no session", () => {
    const mw = read("middleware.ts");
    expect(mw).toMatch(/const OPEN = \[[^\]]*"\/store"\]/);
    expect(mw).toMatch(/const OPEN_PREFIX = \[[^\]]*"\/store\/"\]/);
    expect(mw).toMatch(/const WAITLIST_OPEN = \[[^\]]*"\/store"\]/);
    expect(mw).toMatch(/const WAITLIST_PREFIX = \[[^\]]*"\/store\/"\]/);
    expect(mw).toMatch(/const NOINDEX = \[[^\]]*"\/store\/order", "\/store\/access", "\/store\/recover"\]/);
  });
  test("the confirmation page says the brief's two sentences, and only unlocks on the server's word", () => {
    const s = read("components/store/OrderStatus.tsx");
    expect(s).toContain("We&apos;re confirming your payment. Please wait a moment.");
    expect(s).toContain("Thank you for your purchase! Your PDF is ready.");
    expect(s).toContain('order.state === "paid"');
    expect(s).toContain("/api/store/order?");
  });
  test("checkout: affirmative tick, the policy version, the page's price only as a check", () => {
    const s = read("components/store/BuyBox.tsx");
    expect(s).toContain("Proceed to Secure Payment");
    expect(s).toContain("policyVersion: STORE_POLICY_VERSION");
    expect(s).toMatch(/useState\(false\)/);
    expect(read("lib/store/orders.ts")).toContain('"PRICE_CHANGED"');
  });
  test("the delivery email subject is the brief's", () => {
    expect(read("lib/store/orders.ts")).toContain("`Your purchase is ready! Download ${o.product.title}`");
  });
  test("a store purchase never touches subscriptions", () => {
    for (const f of ["lib/store/orders.ts", "lib/store/products.ts", "app/api/store/webhooks/dodo/route.ts"]) {
      const s = read(f);
      expect(s).not.toMatch(/subscription\.(create|update|upsert)|activatePlan|setPlan|grantPlan/);
    }
  });
});
