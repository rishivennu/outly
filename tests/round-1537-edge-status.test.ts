/**
 * R1537: Cloudflare swaps an origin 502 or 504 for its own "Bad gateway" page, so the reason in our JSON never
 * reached the person (a refund Dodo refused showed only "Something got in the way."). Web callers now get those as
 * 500 with the real status in X-Outlly-Status, the native app keeps its 502, and a Dodo refund with no settled money
 * behind it is a plain 409 that says so. A self-serve guarantee refund the gateway refuses becomes a ticket for a person.
 * Dodo is faked at the fetch level.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realAdminAuth from "../lib/admin/auth";
import { EDGE_SWAPPED, STATUS_HEADER, WIRE_STATUS, edgeSafe, realStatus } from "../lib/edge-status";
import { NATIVE_CLIENT_HEADER } from "../lib/native-client";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));
const g = globalThis as unknown as { __r1537User?: unknown; __r1537Admin?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
const realGetAdmin = realAdminAuth.getAdmin;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1537User !== undefined ? g.__r1537User : realGetCurrentUser()) }));
mock.module("../lib/admin/auth", () => ({ ...realAdminAuth, getAdmin: async () => (g.__r1537Admin !== undefined ? g.__r1537Admin : realGetAdmin()) }));

const ADMIN = { id: "adm-r1537", name: "Asha", login: "asha", role: "super" as const };
const BASE = "https://test.dodopayments.com";
const realFetch = globalThis.fetch;
/** What the fake Dodo answers to POST /refunds. */
let refundAnswer: () => Response = () => Response.json({ refund_id: "rfd_r1537", status: "pending" });
const refundCalls: any[] = [];

function installFake() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    if (!url.startsWith(BASE)) return realFetch(input, init);
    const path = url.slice(BASE.length);
    if (path === "/refunds" && (init?.method ?? "GET") === "POST") {
      refundCalls.push(JSON.parse(init.body));
      return refundAnswer();
    }
    return Response.json({ message: `unexpected ${path}` }, { status: 404 });
  }) as typeof fetch;
}
const noFunds = () => Response.json({ code: "INSUFFICIENT_WALLET_FUNDS", message: "Insufficient wallet funds to process this refund" }, { status: 409 });
const dodoDown = () => Response.json({ code: "INTERNAL_SERVER_ERROR", message: "Something broke at Dodo" }, { status: 500 });

let db: typeof import("../lib/db").db;
let http: typeof import("../lib/http");
let adminRoute: typeof import("../lib/admin/route").adminRoute;
let svc: typeof import("../lib/billing/service");
let guarantee: typeof import("../lib/billing/guarantee");
let settings: typeof import("../lib/settings");
let adminRefund: typeof import("../app/api/admin/payments/[id]/refund/route");
let selfRefundRoute: typeof import("../app/api/billing/refund/route");

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  http = await import("../lib/http");
  adminRoute = (await import("../lib/admin/route")).adminRoute;
  svc = await import("../lib/billing/service");
  guarantee = await import("../lib/billing/guarantee");
  settings = await import("../lib/settings");
  adminRefund = await import("../app/api/admin/payments/[id]/refund/route");
  selfRefundRoute = await import("../app/api/billing/refund/route");
  await settings.saveConfig("payments", { provider: "dodo", mode: "test", dodo: { apiKey: "dodo_test_r1537fake", webhookSecret: `whsec_${randomBytes(24).toString("base64")}` } });
  installFake();
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete g.__r1537User;
  delete g.__r1537Admin;
  await settings.saveConfig("payments", { provider: "mock", mode: "test" });
});

let n = 0;
const headers = (extra: Record<string, string> = {}) => ({ origin: "http://localhost", host: "localhost", "content-type": "application/json", ...extra });
const post = (path: string, body: unknown = {}, extra: Record<string, string> = {}) => new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body), headers: headers(extra) });
const ANDROID = { [NATIVE_CLIENT_HEADER]: "android/3.17.0+37" };

async function dodoPayment(tag: string) {
  const u = await db.user.create({ data: { name: `R1537 ${tag}`, email: `r1537-${tag}-${++n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const p = await db.payment.create({ data: { userId: u.id, amountMinor: 5000, currency: "INR", provider: "dodo", status: "succeeded", providerRef: `cks_r1537_${n}`, gatewayPaymentId: `pay_r1537_${n}` } });
  return { u, p };
}
const statusOf = async (id: string) => (await db.payment.findUniqueOrThrow({ where: { id } })).status;

describe("edgeSafe / realStatus", () => {
  test("502 and 504 go out as 500 with the real status in the header; the body is untouched", async () => {
    for (const s of [502, 504]) {
      const out = edgeSafe(Response.json({ error: "why", code: "GATEWAY" }, { status: s, headers: { "retry-after": "60" } }));
      expect(out.status).toBe(WIRE_STATUS);
      expect(out.headers.get(STATUS_HEADER)).toBe(String(s));
      expect(out.headers.get("retry-after")).toBe("60");
      expect(await out.json()).toEqual({ error: "why", code: "GATEWAY" });
      expect(realStatus(out)).toBe(s);
    }
    expect([...EDGE_SWAPPED].sort()).toEqual([502, 504]);
  });
  test("every other status passes through as it is", () => {
    for (const s of [200, 400, 409, 429, 500, 503]) {
      const r = new Response(null, { status: s });
      expect(edgeSafe(r)).toBe(r);
      expect(realStatus(r)).toBe(s);
    }
  });
  test("the header only counts on a 500 and only for 502 / 504", () => {
    const h = (status: number, v: string) => ({ status, headers: new Headers({ [STATUS_HEADER]: v }) });
    expect(realStatus(h(200, "502"))).toBe(200);
    expect(realStatus(h(409, "504"))).toBe(409);
    expect(realStatus(h(500, "418"))).toBe(500);
    expect(realStatus(h(500, "nope"))).toBe(500);
    expect(realStatus(h(500, "504"))).toBe(504);
  });
});

describe("route() and adminRoute()", () => {
  const thrower = (status: number) => async () => {
    throw new http.HttpError(status, `said no ${status}`, "GATEWAY");
  };
  test("a 502 HttpError reaches a web caller as 500 + X-Outlly-Status, reason intact", async () => {
    const h = http.route(thrower(502), { auth: false });
    const r = await h(post("/api/r1537/web"), { params: {} } as never);
    expect(r.status).toBe(500);
    expect(r.headers.get(STATUS_HEADER)).toBe("502");
    expect(realStatus(r)).toBe(502);
    expect(await r.json()).toMatchObject({ error: "said no 502", code: "GATEWAY" });
  });
  test("a 504 the handler returns is wrapped the same way", async () => {
    const h = http.route(async () => http.json({ error: "slow", code: "TIMEOUT" }, { status: 504 }), { auth: false });
    const r = await h(post("/api/r1537/web504"), { params: {} } as never);
    expect([r.status, realStatus(r)]).toEqual([500, 504]);
  });
  test("the Android app still gets its 502 (its caption translation keys off it)", async () => {
    const h = http.route(thrower(502), { auth: false });
    const r = await h(post("/api/r1537/native", {}, ANDROID), { params: {} } as never);
    expect(r.status).toBe(502);
    expect(r.headers.get(STATUS_HEADER)).toBeNull();
  });
  test("other errors keep their own status, and a crash is still a plain 500", async () => {
    const r409 = await http.route(thrower(409), { auth: false })(post("/api/r1537/409"), { params: {} } as never);
    expect([r409.status, r409.headers.get(STATUS_HEADER)]).toEqual([409, null]);
    const boom = await http.route(async () => {
      throw new Error("r1537 deliberate crash");
    }, { auth: false })(post("/api/r1537/crash"), { params: {} } as never);
    expect([boom.status, boom.headers.get(STATUS_HEADER), realStatus(boom)]).toEqual([500, null, 500]);
  });
  test("adminRoute: thrown or returned 502 / 504 become 500 + header; 409 untouched", async () => {
    g.__r1537Admin = ADMIN;
    try {
      const a = await adminRoute("payments", thrower(502))(post("/api/admin/r1537/a"), { params: {} } as never);
      expect([a.status, realStatus(a)]).toEqual([500, 502]);
      expect((await a.json()).error).toBe("said no 502");
      const b = await adminRoute("payments", async () => http.json({ error: "slow" }, { status: 504 }))(post("/api/admin/r1537/b"), { params: {} } as never);
      expect([b.status, realStatus(b)]).toEqual([500, 504]);
      const c = await adminRoute("payments", thrower(409))(post("/api/admin/r1537/c"), { params: {} } as never);
      expect([c.status, c.headers.get(STATUS_HEADER)]).toEqual([409, null]);
    } finally {
      delete g.__r1537Admin;
    }
  });
});

describe("Dodo refunds", () => {
  test("no settled money in the Dodo wallet: the admin sees a 409 that says so, and nothing changes", async () => {
    const { p } = await dodoPayment("nofunds");
    refundAnswer = noFunds;
    g.__r1537Admin = ADMIN;
    try {
      const r = await adminRefund.POST(post(`/api/admin/payments/${p.id}/refund`, { reason: "r1537" }), { params: { id: p.id } } as never);
      expect(r.status).toBe(409);
      const j = await r.json();
      expect(j.code).toBe("REFUND_NO_FUNDS");
      expect(j.error).toContain("Dodo can't send this refund yet");
      expect(refundCalls.at(-1)).toMatchObject({ payment_id: p.gatewayPaymentId });
      expect(await statusOf(p.id)).toBe("succeeded");
    } finally {
      delete g.__r1537Admin;
    }
  });
  test("any other Dodo failure is still GATEWAY, now readable past Cloudflare (500 + 502)", async () => {
    const { p } = await dodoPayment("down");
    refundAnswer = dodoDown;
    g.__r1537Admin = ADMIN;
    try {
      const r = await adminRefund.POST(post(`/api/admin/payments/${p.id}/refund`, {}), { params: { id: p.id } } as never);
      expect([r.status, realStatus(r)]).toEqual([500, 502]);
      const j = await r.json();
      expect(j.code).toBe("GATEWAY");
      expect(j.error).toContain("Something broke at Dodo");
      expect(await statusOf(p.id)).toBe("succeeded");
    } finally {
      delete g.__r1537Admin;
    }
  });
  test("refundPayment maps the codes directly", async () => {
    const a = await dodoPayment("svc-a");
    refundAnswer = noFunds;
    expect(await svc.refundPayment(a.p.id, "r1537", "").then(() => null, (e: any) => e)).toMatchObject({ status: 409, code: "REFUND_NO_FUNDS" });
    refundAnswer = dodoDown;
    expect(await svc.refundPayment(a.p.id, "r1537", "").then(() => null, (e: any) => e)).toMatchObject({ status: 502, code: "GATEWAY" });
    refundAnswer = () => Response.json({ refund_id: "rfd_r1537_ok", status: "pending" });
    await svc.refundPayment(a.p.id, "r1537", "");
    expect(await statusOf(a.p.id)).toBe("refunded");
  });
});

describe("30-day guarantee when the gateway refuses", () => {
  const asUser = (u: { id: string }) => {
    g.__r1537User = { ...u, actor: null, role: "owner", joinedAt: new Date(), scope: null };
  };
  test("the customer's refund becomes an urgent ticket (not an error), and the payment stays paid", async () => {
    const { u, p } = await dodoPayment("self-nofunds");
    refundAnswer = noFunds;
    asUser(u);
    try {
      const r = await selfRefundRoute.POST(post("/api/billing/refund", { reason: "didn't fit", confirm: true }), { params: {} } as never);
      expect(r.status).toBe(200);
      const j = await r.json();
      expect(j).toMatchObject({ ok: true, done: "queued", why: "gateway" });
      const t = await db.ticket.findFirstOrThrow({ where: { userId: u.id }, include: { messages: true } });
      expect(t.ref).toBe(j.ticket);
      expect(t.priority).toBe("urgent");
      expect(t.messages.map((m) => m.body).join(" ")).toContain(p.id);
      expect(t.messages.map((m) => m.body).join(" ")).not.toContain("wallet"); // the gateway's reason is for the admin only
      expect(await db.adminEvent.count({ where: { kind: "refund", title: { contains: "needs you" }, body: { contains: "Dodo can't send" } } })).toBeGreaterThan(0);
      expect(await statusOf(p.id)).toBe("succeeded");
    } finally {
      delete g.__r1537User;
    }
  });
  test("a gateway outage queues it too; a successful refund is still instant", async () => {
    const a = await dodoPayment("self-down");
    refundAnswer = dodoDown;
    expect(await guarantee.selfRefund({ id: a.u.id, email: a.u.email, name: a.u.name }, "")).toMatchObject({ done: "queued", why: "gateway" });
    expect(await statusOf(a.p.id)).toBe("succeeded");
    const b = await dodoPayment("self-ok");
    refundAnswer = () => Response.json({ refund_id: "rfd_r1537_self", status: "pending" });
    expect(await guarantee.selfRefund({ id: b.u.id, email: b.u.email, name: b.u.name }, "")).toEqual({ done: "refunded" });
    expect(await statusOf(b.p.id)).toBe("refunded");
  });
  test("pressing again while that ticket is open points at it: no second ticket, no second try at the gateway", async () => {
    const { u, p } = await dodoPayment("self-twice");
    refundAnswer = noFunds;
    const who = { id: u.id, email: u.email, name: u.name };
    const first = await guarantee.selfRefund(who, "");
    const tries = refundCalls.length;
    refundAnswer = () => Response.json({ refund_id: "rfd_r1537_twice", status: "pending" });
    expect(await guarantee.selfRefund(who, "again")).toEqual(first);
    expect(refundCalls.length).toBe(tries);
    expect(await db.ticket.count({ where: { userId: u.id } })).toBe(1);
    expect(await statusOf(p.id)).toBe("succeeded");
    // Once a person resolves the ticket, the self-serve refund works again.
    await db.ticket.updateMany({ where: { userId: u.id }, data: { status: "resolved" } });
    expect(await guarantee.selfRefund(who, "")).toEqual({ done: "refunded" });
    expect(await statusOf(p.id)).toBe("refunded");
  });
  test("the billing card tells the customer a person will send it", () => {
    const src = readFileSync("components/billing/GuaranteeCard.tsx", "utf8");
    expect(src).toContain('r.why === "gateway"');
    expect(src).toContain("a person will send it");
  });
});

describe("the rest of R1537", () => {
  test("web clients read the real status back (api, adminApi, uploads)", () => {
    const api = readFileSync("lib/client/api.ts", "utf8");
    expect(api.match(/new ApiError\(realStatus\(/g)?.length).toBe(3);
    expect(api).not.toContain("new ApiError(res.status");
    expect(api).not.toContain("new ApiError(xhr.status");
    expect(readFileSync("lib/client/admin-api.ts", "utf8")).toContain("new ApiError(realStatus(res)");
  });
  test("the Dodo invoice route says 'try again' as a 503, which Cloudflare passes through", () => {
    const src = readFileSync("app/api/billing/dodo-invoice/[id]/route.ts", "utf8");
    expect(src).not.toMatch(/status: 502/);
    expect(src).toMatch(/status: 503/);
  });
  test("the terms page has the anchors Dodo's refund policy link points at", () => {
    const src = readFileSync("app/(marketing)/terms/page.tsx", "utf8");
    expect(src).toContain('id="refunds"');
    expect(src).toContain('id="billing"');
  });
});
