/**
 * R1507: the founding welcome popup. "Subscribe now: X% off for life" is the main action and, while the
 * admin's trial switch is on, the free trial sits beside it (a trial never holds a seat: the first payment,
 * during the trial or after it, earns one if any are left). The admin page previews the very same card and
 * warns when no payment gateway is live, because without one nobody can earn a seat.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FOUNDING_DEFAULT, gatewayWarning, normalizeFounding } from "../lib/founding-config";
import { FoundingOfferCard, promoNote, type FoundingPromo } from "../components/founding/FoundingOfferCard";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const html = (promo: FoundingPromo, trial: { days: number; planName: string } | null, preview = false) =>
  renderToStaticMarkup(createElement(FoundingOfferCard, { promo, trial, bodyId: "b", preview })).replace(/<!-- -->/g, "");
const offer = (left: number, limit = 100, proven = true): FoundingPromo => ({ kind: "offer", left, limit, pct: 30, proven });

describe("the trial switch in the founding config", () => {
  test("on by default, kept when saved, and older saved configs without it read as on", () => {
    expect(FOUNDING_DEFAULT.showTrial).toBe(true);
    expect(normalizeFounding({ enabled: true, limit: 100, discountPct: 30, gmailOnly: true }).showTrial).toBe(true);
    expect(normalizeFounding({ showTrial: false }).showTrial).toBe(false);
    expect(normalizeFounding(null).showTrial).toBe(true);
  });
  test("the admin route accepts it and logs the change", () => {
    const r = src("app/api/admin/founding/route.ts");
    expect(r).toContain("showTrial: z.boolean().optional(),");
    expect(r).toContain('b.showTrial ? "trial shown in the popup" : "trial hidden in the popup"');
  });
});

describe("the popup card", () => {
  test("offer: seats left, Subscribe now at the founding discount, and the trial beside it", () => {
    const h = html(offer(98), { days: 7, planName: "Creator" });
    expect(h).toContain("Be one of Outlly&#x27;s first 100");
    expect(h).toMatch(/Only <span class="tabular">98<\/span> of <span class="tabular">100<\/span> seats left/);
    expect(h).toContain('aria-valuenow="2"');
    expect(h).toContain('href="/billing#plans"');
    expect(h).toContain("Subscribe now: 30% off for life");
    expect(h).toContain("Start 7-day free trial");
    expect(h).toContain("Maybe later");
    // Subscribe comes first: it is the main action, the trial is the second choice.
    expect(h.indexOf("Subscribe now")).toBeLessThan(h.indexOf("Start 7-day free trial"));
  });
  test("without the trial there is no trial button", () => {
    const h = html(offer(40), null);
    expect(h).toContain("Subscribe now: 30% off for life");
    expect(h).not.toContain("free trial");
  });
  test("a held seat names its number and keeps its own discount", () => {
    const h = html({ kind: "reserved", no: 7, pct: 25 }, { days: 7, planName: "Creator" });
    expect(h).toMatch(/Seat <span class="tabular">#7<\/span> is still yours/);
    expect(h).toContain("Subscribe now: 25% off for life");
    expect(h).not.toContain('role="progressbar"');
  });
  test("the small print never promises a seat for the trial alone", () => {
    expect(promoNote(offer(10), { days: 7, planName: "Creator" })).toBe("The trial needs no card. Pay during it or after, while seats last, and the seat is yours.");
    expect(promoNote(offer(10, 100, false), { days: 7, planName: "Creator" })).toContain("after a one-tap Gmail check");
    expect(promoNote({ kind: "reserved", no: 3, pct: 30 }, { days: 7, planName: "Creator" })).toContain("Your seat stays held");
    expect(promoNote(offer(10, 100, false), null)).toBe("The seat is confirmed after your first payment, with a one-tap Gmail check.");
    expect(promoNote(offer(10), null)).toBe("The badge appears once your first payment goes through.");
  });
  test("the preview takes no focus (the live popup focuses Subscribe)", () => {
    expect(html(offer(5), null, true)).not.toContain("autofocus");
    expect(html(offer(5), null, false)).toMatch(/<a[^>]*autofocus|autoFocus/i);
  });
});

describe("Home and the popup", () => {
  test("both dashboards pass the trial, only when the switch is on", () => {
    const h = src("app/(studio)/home/page.tsx");
    expect(h.match(/<FoundingWelcome promo=\{promo\} trial=\{promoTrial\(founding, welcome\)\} \/>/g)?.length).toBe(2);
    expect(h).toContain('(founding.kind === "offer" || founding.kind === "reserved") && founding.showTrial ? (welcome?.trial ?? null) : null');
  });
  test("the popup starts the trial itself, then closes for good", () => {
    const w = src("components/founding/FoundingWelcome.tsx");
    expect(w).toContain('api("/api/billing/trial", { method: "POST", json: { action: "start", source: "welcome" } })');
    expect(w).toContain('track("trial_started", { source: "welcome" })');
    expect(w).toMatch(/setBusy\(false\);\n\s*close\(false\);/);
    expect(w).toContain("<FoundingOfferCard");
    expect(w).toContain("Title={Dialog.Title}");
    // only a trial this account can start rides along
    expect(w).toContain('t && t.status === "none" && !t.block && t.days > 0');
  });
});

describe("the admin page", () => {
  test("no live gateway: the page says nobody can earn a seat", () => {
    expect(gatewayWarning({ name: "Dodo Payments", live: true, problem: null })).toBeNull();
    expect(gatewayWarning({ name: "", live: false, problem: "none" })).toEqual({ title: "No payment gateway is live", body: expect.stringContaining("Nobody can pay yet, so nobody can earn a founding seat") });
    expect(gatewayWarning({ name: "Dodo Payments", live: false, problem: "test" })?.title).toBe("Dodo Payments is in test mode");
    expect(gatewayWarning({ name: "Razorpay", live: false, problem: "broken" })?.title).toBe("Razorpay isn't fully set up");
    expect(gatewayWarning({ name: "Test checkout", live: false, problem: "simulated" })?.title).toBe("Checkout is simulated on this site");
  });
  test("the panel has the trial switch, the inert preview and the warning", () => {
    const p = src("components/admin/FoundingPanel.tsx");
    expect(p).toContain('label="Show the free trial in the welcome popup"');
    expect(p).toContain("json: { showTrial: !cfg.showTrial }");
    expect(p).toMatch(/<div inert aria-hidden[^>]*>\s*<FoundingOfferCard [^>]*preview \/>/);
    expect(p).toContain("const warn = gatewayWarning(gateway);");
    expect(p).toContain('href="/admin/payments"');
    const page = src("app/admin/(panel)/founding/page.tsx");
    expect(page).toContain("Promise.all([foundingState(), foundingGateway(), foundingTrial()])");
  });
});

describe("with the database", () => {
  let db: typeof import("../lib/db").db;
  let f: typeof import("../lib/founding");
  let settings: typeof import("../lib/settings");
  let adm: typeof import("../lib/founding-admin");
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    f = await import("../lib/founding");
    settings = await import("../lib/settings");
    adm = await import("../lib/founding-admin");
    await (await import("../lib/billing/plans")).ensurePlans();
    await settings.saveConfig("payments", { provider: "mock" });
    await settings.saveConfig("founding", { enabled: true, limit: 100, discountPct: 30, gmailOnly: true });
    f.clearFoundingCache();
  }, 60_000);

  test("a never-paid account gets the offer, and it carries the admin's trial switch", async () => {
    const u = await db.user.create({ data: { name: "Trial Founder", email: `trialfounder${Date.now()}@gmail.com`, passwordHash: "x" } });
    expect(await f.myFounding(u.id)).toMatchObject({ kind: "offer", left: 100, pct: 30, seen: false, showTrial: true });
    await settings.saveConfig("founding", { showTrial: false });
    expect(await f.myFounding(u.id)).toMatchObject({ kind: "offer", showTrial: false });
    expect((await f.foundingConfig()).enabled).toBe(true); // saving the switch leaves the rest alone
    await settings.saveConfig("founding", { showTrial: true });
  });

  test("the gateway check: simulated in tests, broken without keys, test mode is not live", async () => {
    expect(await adm.foundingGateway()).toEqual({ name: "Test checkout", live: false, problem: "simulated" });
    await settings.saveConfig("payments", { provider: "dodo", mode: "test" });
    expect(await adm.foundingGateway()).toMatchObject({ name: "Dodo Payments", live: false, problem: "broken" });
    await settings.saveConfig("payments", { provider: "dodo", mode: "test", dodo: { apiKey: "k", webhookSecret: "w" } });
    expect(await adm.foundingGateway()).toMatchObject({ live: false, problem: "test" });
    await settings.saveConfig("payments", { provider: "dodo", mode: "live", dodo: { apiKey: "k", webhookSecret: "w" } });
    expect(await adm.foundingGateway()).toEqual({ name: "Dodo Payments", live: true, problem: null });
    await settings.saveConfig("payments", { provider: "mock", mode: "test" });
  });

  test("the trial the preview shows follows the pricing policy", async () => {
    const t = await adm.foundingTrial();
    const policy = await (await import("../lib/subscriptions")).getPolicy();
    if (policy.enabled && policy.trialDays > 0) expect(t).toMatchObject({ days: policy.trialDays });
    else expect(t).toBeNull();
  });
});
