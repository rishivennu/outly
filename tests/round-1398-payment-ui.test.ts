// R1398 payments UI: receipt reads the same every time, Pip steps aside, Charcoal number ticker + OTP, animated
// list, Tideline closing CTA and the checkout-card confirm step.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NumberTicker } from "../components/ui/number-ticker";
import { AnimatedList } from "../components/ui/animated-list";
import { OtpCell } from "../components/ui/easy/OtpInput";
import { CheckoutSummaryView, payMarks } from "../components/billing/OfferCards";
import { tideFor, tideLevel } from "../lib/billing/tide-core";
import type { MeterView } from "../lib/billing/overview-core";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");

describe("1. the receipt reads the same on its first showing and after a refresh", () => {
  const r = read("components/billing/PaymentReceipt.tsx");
  test("rows fade with rcpt-fade, never the upper-case .rcpt-row", () => {
    expect(r).toContain('animate && "rcpt-fade"');
    expect(r).not.toContain('"rcpt-row"');
    expect(css).toContain(".rcpt-fade { animation: rcpt-row 260ms ease-out both; }");
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { .rcpt-fade { animation: none; } }");
    // the shared class (waitlist, trust slips) is untouched
    expect(css).toContain(".rcpt-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; text-transform: uppercase; letter-spacing: .02em; }");
  });
  test("the amount rolls in only when the slip prints", () => {
    expect(r).toContain("<NumberTicker key=\"a\" value={formatMoney(r.amountMinor, r.currency)} rollIn={animate}");
  });
});

describe("2. Pip steps aside instead of covering marked content", () => {
  const w = read("components/support/ChatWidget.tsx");
  test("the dock measures its home box against [data-pip-avoid] and sets data-aside", () => {
    expect(w).toContain('document.querySelectorAll<HTMLElement>("[data-pip-avoid]")');
    expect(w).toContain('data-aside={aside && !open ? "" : undefined}');
    expect(w).toContain("parseFloat(cs.right)");
    expect(w).toContain("new ResizeObserver(queue)");
    expect(w).toContain('window.addEventListener("scroll", queue, { passive: true });');
  });
  test("on every width, invisible while away, never while the chat is open", () => {
    expect(css).toContain(".pc-dock[data-aside]:not([data-open]) {\n  transform: translateX(calc(100% + 24px)); opacity: 0; pointer-events: none; visibility: hidden;");
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { .pc-dock, .pc-dock[data-aside]:not([data-open]) { transition: none; } }");
  });
  test("the receipt, each plan's pay area and the closing CTA are marked", () => {
    expect(read("components/billing/PaymentReceipt.tsx")).toContain("data-pip-avoid>");
    expect(read("components/billing/BillingView.tsx")).toContain('<div className="mt-6" data-pip-avoid>');
    expect(read("components/billing/TidelineCta.tsx")).toContain("data-pip-avoid");
  });
});

describe("3. number ticker (Charcoal UI port)", () => {
  test("server HTML shows the real figure once for screen readers and parks each wheel on its digit", () => {
    const html = renderToStaticMarkup(createElement(NumberTicker, { value: "₹1,599/mo" }));
    expect(html).toContain('<span class="sr-only">₹1,599/mo</span>');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("translateY(-50%)"); // the 5
    expect(html).toContain("translateY(-90%)"); // the 9s
    expect(html).not.toContain("translateY(0%)");
  });
  test("rollIn starts every wheel at 0", () => {
    const html = renderToStaticMarkup(createElement(NumberTicker, { value: "₹299", rollIn: true }));
    expect(html).toContain("₹299");
    expect(html).not.toContain("translateY(-90%)");
  });
  test("credited, and wired into the plan cards", () => {
    expect(read("components/ui/number-ticker.tsx")).toContain("charcoalui.com/docs/components/number-ticker");
    expect(read("components/ui/number-ticker.tsx")).toContain("MIT License");
    expect(read("components/billing/BillingView.tsx")).toContain("<NumberTicker value={y ? `${formatMoney(y.priceMinor, y.currency)}/yr` : priceLabel(p)} />");
  });
});

describe("4. OTP boxes (Charcoal UI OTP Input look)", () => {
  test("the real input keeps the digit; a hidden-from-readers face draws it", () => {
    const html = renderToStaticMarkup(createElement(OtpCell, { value: "4", onChange: () => {}, "aria-label": "Digit 1 of 6" }));
    expect(html).toContain('class="otp-cell-input"');
    expect(html).toContain('value="4"');
    expect(html).toContain('aria-hidden="true" class="otp-face');
    const empty = renderToStaticMarkup(createElement(OtpCell, { value: "", onChange: () => {}, invalid: true }));
    expect(empty).toContain("otp-caret");
    expect(empty).toContain("text-destructive");
  });
  test("forced colours fall back to the input's own text; the caret blinks only with motion allowed", () => {
    expect(css).toContain(".otp-face { display: none; }");
    expect(css).toContain("@media (prefers-reduced-motion: no-preference) { .otp-cell-input:focus ~ .otp-face .otp-caret { animation: otp-blink 1.06s step-end infinite; } }");
  });
  test("Settings > WhatsApp number uses the same boxes", () => {
    const p = read("components/settings/PhoneCard.tsx");
    expect(p).toContain('import { OtpBoxes, type OtpBoxesHandle } from "@/components/auth/OtpBoxes";');
    expect(p).toContain('label="6-digit code from WhatsApp"');
    expect(p).not.toContain('placeholder="000000"');
  });
});

describe("5. animated list", () => {
  test("renders finished on the server: every item, nothing transparent", () => {
    const html = renderToStaticMarkup(createElement(AnimatedList<{ id: string }>, { items: [{ id: "a" }, { id: "b" }, { id: "c" }], keyOf: (x: { id: string }) => x.id, children: (x: { id: string }) => `row ${x.id}` }));
    for (const k of ["row a", "row b", "row c"]) expect(html).toContain(k);
    expect(html).not.toContain("opacity:0");
    expect(html.startsWith("<ul")).toBe(true);
  });
  test("is our own code (Charcoal's is Pro) and drives Billing history", () => {
    expect(read("components/ui/animated-list.tsx")).toContain("nothing is copied");
    const parts = read("components/billing/BillingParts.tsx");
    expect(parts).toContain('<AnimatedList as="tbody" itemAs="tr"');
    expect(parts).toContain('<AnimatedList className="mt-3 divide-y divide-border sm:hidden"');
  });
});

describe("6. Tideline closing CTA", () => {
  const m = (key: string, used: number, limit: number, extra?: Partial<MeterView>): MeterView => ({ key, label: key, used, limit, unit: key, ...extra });
  test("speaks only about a real Free limit that is at least half used", () => {
    expect(tideFor([m("posts", 1, 3)])).toBeNull();
    expect(tideFor([m("posts", 2, 3)])!.pct).toBe(67);
    expect(tideFor([m("posts", 2, 3)])!.headline).toBe("Your Free plan is filling up.");
    expect(tideFor([m("posts", 3, 3)])!.headline).toBe("You've reached a Free limit.");
    expect(tideFor([m("ai-requests", 13, 15)])!.headline).toBe("Your Free plan is nearly full.");
    expect(tideFor([m("posts", 1, 3), m("accounts", 3, 3)])!.key).toBe("accounts");
    // unlimited, locked and not-a-limit meters never count
    expect(tideFor([m("posts", 9, 0), m("seats", 1, 1), m("ai", 0, 0, { locked: true }), m("scheduled", 5, 0)])).toBeNull();
  });
  test("the water line maps 50% to about half way and stops short of the top", () => {
    expect(tideLevel(50)).toBe(49);
    expect(tideLevel(100)).toBe(90);
    expect(tideLevel(140)).toBe(90);
  });
  test("plain Free only, scrolled-in rise (time-based), reduced motion stays risen", () => {
    const v = read("components/billing/BillingView.tsx");
    expect(v).toContain("const tide = !current && !props.access ? tideFor(props.meters) : null;");
    const c = read("components/billing/TidelineCta.tsx");
    expect(c).toContain('window.matchMedia("(prefers-reduced-motion: reduce)").matches');
    expect(c).toContain("new IntersectionObserver(");
    expect(css).toContain(".tide-rising :is(.tide-water, .tide-ride, .tide-wet) { transition: transform 1.8s cubic-bezier(.22, 1, .36, 1); }");
  });
});

describe("7. confirm step looks like a checkout card, without ever taking card details", () => {
  test("marks follow what Razorpay takes in that currency", () => {
    expect(payMarks("razorpay", "INR")).toEqual(["upi", "gpay", "visa", "mc"]);
    expect(payMarks("razorpay", "usd")).toEqual(["visa", "mc"]);
    expect(payMarks("mock", "INR")).toEqual([]);
    for (const f of ["upi", "google-pay", "visa", "mastercard"]) expect(existsSync(`public/brand/pay/${f}.webp`)).toBe(true);
  });
  test("ways to pay, the order, the total; no inputs or buttons inside", () => {
    const html = renderToStaticMarkup(createElement(CheckoutSummaryView, { s: { amount: "₹309 for 1 month", tier: "First-time subscriber offer", renewal: "₹309/mo each time you renew on time.", note: null }, planName: "Starter", marks: payMarks("razorpay", "INR") }));
    expect(html).toContain("Pay on the next screen with");
    expect(html).toContain('alt="UPI"');
    expect(html).toContain("Your order");
    expect(html).toContain("You pay today");
    expect(html).toContain("₹309 for 1 month");
    expect(html).toContain("Outlly never sees your card or UPI details.");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
  });
  test("BillingView stacks a full-width Continue to payment", () => {
    const v = read("components/billing/BillingView.tsx");
    expect(v).toContain('layout="stack"');
    expect(v).toContain("marks={payMarks(props.gateway, q.currency)}");
    expect(read("components/shared/ConfirmDialog.tsx")).toContain('<Button variant={tone} className="h-12 w-full text-[15px]"');
  });
});
