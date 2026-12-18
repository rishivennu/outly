/**
 * R1520: security pass. Each block pins one hole that was closed: the 2-step halfway token is not a session, an editor
 * cannot reach a blocked route with an encoded path, the /ingest proxy sends nothing of ours to PostHog, forged
 * country headers are ignored on Render, ffmpeg reads uploads only as MP4/MOV, long rate limits survive the cleanup,
 * and the smaller fixes stay in place.
 */
import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { memberBlock, normalPath } from "../lib/team/roles";
import { INGEST_REQUEST_HEADERS, INGEST_RESPONSE_HEADERS, ingestTarget } from "../lib/analytics/ingest-proxy";
import { detectCurrency } from "../lib/billing/currency";
import { INPUT_FORMAT, probeArgs, protocolsFor, renderArgs, thumbArgs } from "../lib/clipper/render-core";
import { sampleArgs } from "../lib/clipper/auto-reframe";
import { rateLimit } from "../lib/rate-limit";
import { NextRequest } from "next/server";
import { capRequest, readTextCapped } from "../lib/body-cap";
import { partnerEmail } from "../lib/partners/email";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("2-step sign-in token is never a session", () => {
  test("its own key, and both session readers refuse a token with a purpose claim", () => {
    expect(read("lib/otp/two-factor.ts")).toContain('":2fa"');
    expect(read("lib/auth.ts")).toContain("if (payload.p !== undefined) return null;");
    expect(read("middleware.ts")).toContain("payload.p === undefined");
    expect(read("middleware.ts")).toContain("remember ? 60 * 60 * 24 * 30 : undefined");
  });
});

describe("workspace member paths are compared decoded", () => {
  test("normalPath folds encoding, double and trailing slashes", () => {
    expect(normalPath("/api/%73ettings/x")).toBe("/api/settings/x");
    expect(normalPath("//api//push/reply/")).toBe("/api/push/reply");
    expect(normalPath("/api/%E0%A4%A")).toBe("/api/%E0%A4%A");
    expect(normalPath("/")).toBe("/");
  });
  test("an editor cannot reply through a push notification, however the path is written", () => {
    for (const p of ["/api/push/reply", "/api/push/reply/", "/api/push%2Freply", "//api/push/reply"]) expect(memberBlock("editor", "POST", p)).not.toBeNull();
    expect(memberBlock("owner", "POST", "/api/push/reply")).toBeNull();
  });
  test("approval rules match encoded paths too", () => {
    expect(memberBlock("editor", "POST", "/api/posts/abc/%61pprove")).not.toBeNull();
    expect(memberBlock("editor", "POST", "/api/posts/abc/launch/")).not.toBeNull();
  });
  test("an editor cannot drop the approval step or skip the edit log", () => {
    const post = read("app/api/posts/[id]/route.ts");
    expect(post).toContain("requireApproval");
    expect(post).toContain("recordEdit");
    expect(read("lib/posts/compose.ts")).toMatch(/setTargetOptions[\s\S]*recordEdit/);
  });
});

describe("/ingest proxy", () => {
  const host = "https://us.i.posthog.com";
  test("only plain path segments reach PostHog", () => {
    expect(ingestTarget(["e"], "?ip=1", host)).toBe(`${host}/e?ip=1`);
    expect(ingestTarget(["static", "array.js"], "", host)).toBe("https://us-assets.i.posthog.com/static/array.js");
    expect(ingestTarget(["..", "x"], "", host)).toBeNull();
    expect(ingestTarget(["."], "", host)).toBeNull();
    expect(ingestTarget(["a/b"], "", host)).toBeNull();
    expect(ingestTarget([], "", host)).toBeNull();
    expect(ingestTarget(["e"], "", "http://evil")).toBeNull();
    expect(ingestTarget(["e"], "?" + "a".repeat(5000), host)).toBeNull();
  });
  test("no cookie or authorization goes out, no set-cookie comes back", () => {
    expect(INGEST_REQUEST_HEADERS as readonly string[]).not.toContain("cookie");
    expect(INGEST_REQUEST_HEADERS as readonly string[]).not.toContain("authorization");
    expect(INGEST_RESPONSE_HEADERS as readonly string[]).not.toContain("set-cookie");
    expect(read("next.config.mjs")).not.toContain("/ingest/:path*");
  });
});

describe("country headers on Render", () => {
  const prev = process.env.RENDER;
  afterAll(() => {
    if (prev === undefined) delete process.env.RENDER;
    else process.env.RENDER = prev;
  });
  test("x-vercel-ip-country and x-country-code are ignored; cf-ipcountry is used", () => {
    process.env.RENDER = "true";
    const h: Record<string, string> = { "x-vercel-ip-country": "US", "x-country-code": "US", "cf-ipcountry": "IN" };
    expect(detectCurrency((n) => h[n], null).country).toBe("IN");
    const forged: Record<string, string> = { "x-vercel-ip-country": "US", "x-country-code": "US" };
    expect(detectCurrency((n) => forged[n], null).country).not.toBe("US");
  });
});

describe("ffmpeg reads uploads only as MP4/MOV", () => {
  const SRC = { width: 1920, height: 1080, fps: "30/1", hasAudio: true, duration: 600 } as const;
  const plan = (input: string) => renderArgs({ input, output: "clip.mp4", src: SRC, start: 1, end: 5, aspect: "9:16", shots: [{ from: 0, to: 4, layout: { kind: "crop", x: 0.5, y: 0.5 } }], ass: null, fontsDir: "fonts" }).args;
  const before = (args: string[], flag: string, value: string) => {
    const i = args.findIndex((a, k) => a === flag && args[k + 1] === value);
    const input = args.includes("-i") ? args.indexOf("-i") : args.length - 1; // ffprobe takes the input last, without -i
    return i > -1 && i < input;
  };
  test("a path opens only files, a URL only the network", () => {
    expect(protocolsFor("/src/a.mp4")).toBe("file");
    expect(protocolsFor("https://x/y.mp4")).not.toContain("file");
    expect(INPUT_FORMAT).toBe("mov");
  });
  test("render, thumbnail, probe and the reframe sampler all name the demuxer before the input", () => {
    for (const args of [plan("/src/a.mp4"), plan("https://x/y.mp4?sig=1"), thumbArgs("clip.mp4", "t.jpg", 10, "9:16"), probeArgs("/src/a.mp4"), sampleArgs({ input: "https://x/y.mp4", start: 0, end: 3 }, 320, 180)]) {
      expect(before(args, "-f", "mov")).toBe(true);
      expect(args).toContain("-protocol_whitelist");
    }
    expect(plan("https://x/y.mp4")[plan("https://x/y.mp4").indexOf("-protocol_whitelist") + 1]).toBe("http,https,tcp,tls,crypto");
  });
  test("the simple probe and thumbnail do the same", () => {
    const probe = read("lib/media/probe.ts");
    expect(probe.match(/"-protocol_whitelist", "file", "-f", "mov"/g)?.length).toBe(2);
  });
});

describe("rate limits", () => {
  afterAll(() => setSystemTime());
  test("an hourly limit is not dropped by the idle cleanup after 15 minutes", () => {
    const t0 = Date.UTC(2030, 0, 1);
    setSystemTime(new Date(t0));
    const key = `r1520-long-${Math.random()}`;
    expect(rateLimit(key, 1, 60 * 60_000).ok).toBe(true);
    expect(rateLimit(key, 1, 60 * 60_000).ok).toBe(false);
    setSystemTime(new Date(t0 + 16 * 60_000));
    for (let i = 0; i < 5_100; i++) rateLimit(`r1520-fill-${i}`, 5, 60_000);
    setSystemTime(new Date(t0 + 18 * 60_000));
    rateLimit("r1520-tick", 5, 60_000);
    expect(rateLimit(key, 1, 60 * 60_000).ok).toBe(false);
  });
  test("unsubscribe checks the token before it gets a bucket", () => {
    const src = read("app/api/email/unsubscribe/route.ts");
    expect(src.indexOf("readUnsubToken(t)")).toBeLessThan(src.indexOf("unsub:${sha256"));
  });
  test("admin login counts only wrong passwords against the login name", () => {
    const src = read("app/api/admin/login/route.ts");
    expect(src).toContain("isLimited(userKey, 20, 60 * 60_000)");
    expect(src.indexOf("rateLimit(userKey")).toBeGreaterThan(src.indexOf("verifyAdminLogin("));
  });
});

describe("request bodies are capped", () => {
  const chunked = (bytes: number) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let left = bytes; left > 0; left -= 65_536) c.enqueue(new Uint8Array(Math.min(65_536, left)));
        c.close();
      },
    });
  test("a chunked body stops at the cap; a small one reads in full", async () => {
    expect(await readTextCapped(new Request("http://x/", { method: "POST", body: chunked(300_000), duplex: "half" } as RequestInit), 256_000)).toBeNull();
    expect(await readTextCapped(new Request("http://x/", { method: "POST", body: "hello" }), 256_000)).toBe("hello");
    expect(await readTextCapped(new Request("http://x/", { method: "POST", body: "x", headers: { "content-length": "999999" } }), 1000)).toBeNull();
  });
  test("route() refuses an over-long declared body and counts a chunked one", async () => {
    const big = new NextRequest("http://x/api/a", { method: "POST", body: "{}", headers: { "content-length": String(5 * 1024 * 1024) } });
    expect(capRequest(big, 4 * 1024 * 1024).too).toBe(true);
    const c = capRequest(new NextRequest("http://x/api/a", { method: "POST", body: chunked(200_000), duplex: "half" } as RequestInit), 100_000);
    if (c.too) throw new Error("not declared");
    await expect(c.req.text()).rejects.toBeDefined();
    expect(c.over()).toBe(true);
    const ok = capRequest(new NextRequest("http://x/api/a", { method: "POST", body: chunked(50_000), duplex: "half" } as RequestInit), 100_000);
    if (ok.too) throw new Error("not declared");
    expect((await ok.req.arrayBuffer()).byteLength).toBe(50_000);
    expect(ok.over()).toBe(false);
  });
  test("every raw webhook reads through the cap, and uploads opt out only where they cap themselves", () => {
    for (const f of ["app/api/webhooks/meta/route.ts", "app/api/webhooks/threads/route.ts", "app/api/webhooks/resend/route.ts", "app/api/webhooks/meta/deletion/route.ts", "app/api/csp-report/route.ts", "app/api/try/route.ts", ...["razorpay", "stripe", "dodo", "paypal", "youpi"].map((p) => `app/api/billing/webhooks/${p}/route.ts`)]) {
      const s = read(f);
      expect(s).toContain("readTextCapped(req,");
      expect(s).not.toMatch(/req\.(text|formData)\(\)/);
    }
    expect(read("lib/http.ts")).toContain("capRequest(raw, opts.maxBody ?? DEFAULT_MAX_BODY)");
  });
});

describe("smaller fixes", () => {
  test("accounts never proven lose what a stranger set when the owner proves the inbox", () => {
    const claim = read("lib/auth-claim.ts");
    for (const s of ["passwordHash: null", "revokeAllSessions(userId)", "forgetAllTrusted(userId)", "revokedAt: new Date()", "if (won.count !== 1) return false;", 'change: "claimed"']) expect(claim).toContain(s);
    expect(claim).not.toContain("totpSecret: null"); // two-step sign-in is kept, so an email code cannot skip it
    expect(read("lib/auth-provider.ts").match(/await claimUnproven\(existing\.id\)/g)?.length).toBe(3);
    expect(read("lib/otp/service.ts")).toContain('if (purpose === "login" || purpose === "reset") await claimUnproven(user.id);');
  });
  test("two-step sign-in can be turned on only once the email is proven", () => {
    expect(read("lib/otp/two-factor.ts")).toContain("2FA_EMAIL_UNPROVEN");
  });
  test("an app sign-in without a user starts from a signed-out tab", () => {
    expect(read("app/api/app/start/route.ts")).toContain("await destroySession();");
  });
  test("admin events of an unmapped kind go to super admins only", () => {
    const src = read("app/api/admin/events/route.ts");
    expect(src).toContain("can(admin.role, areaOf(e.kind))");
    expect(src).not.toContain('?? "overview"');
  });
  test("admin passwords are at least 12 characters", () => {
    expect(read("app/api/admin/password/route.ts")).toContain("min(12");
    expect(read("app/api/admin/team/route.ts")).toContain("min(12");
  });
  test("a limited teammate reads only its accounts on every intelligence route", () => {
    expect(read("lib/intelligence/client-scope.ts")).toContain("if (user.scope) return");
  });
  test("kept studio pages expire and need the signed-in hint", () => {
    const sw = read("public/sw.js");
    expect(sw).toContain("const COPY_MAX_AGE = 12 * 3600e3;");
    expect(sw).toContain("c.put(key, stamp(copy))");
    expect(sw).toContain(".then(usable)");
  });
  test("the demo seed refuses production", () => {
    expect(read("prisma/seed.ts")).toContain("Refusing to seed a production database");
  });
});

describe("public forms can't make us mail someone else's words", () => {
  test("a signed-out ticket mail carries no name or subject", () => {
    const t = read("lib/support/tickets.ts");
    expect(t).toContain('name: echo ? (o.name ?? "") : ""');
    expect(t).toContain('subject: echo ? subject : ""');
    const r = read("app/api/support/ticket/route.ts");
    expect(r).toContain("echo: !!own && own === b.email");
    expect(r).toContain('limitShared("ticket:anon:all", 60, 60 * 60_000)');
    expect(read("lib/email/index.ts")).toContain('"your question"');
  });
  test("a partner greeting never echoes a link-like first word", () => {
    const app = { id: "x", ref: "OP-ABC234", email: "dev@example.com" };
    expect(partnerEmail("received", { ...app, fullName: "Dev Rao" }).text).toContain("Hi Dev,");
    expect(partnerEmail("received", { ...app, fullName: "Zoë O'Neil" }).text).toContain("Hi Zoë,");
    for (const fullName of ["evil.example/claim now", "https://x.example", "me@x.example", "a\\b", "evil\u2024example", "x".repeat(31)]) {
      const m = partnerEmail("received", { ...app, fullName });
      expect(m.text).toContain("Hi there,");
      expect(m.text).not.toContain("example/");
    }
  });
  test("maintenance subscribe: only while down, no throwaway inboxes, a site-wide cap", () => {
    const r = read("app/api/maintenance/route.ts");
    expect(r).toContain('!(await getConfig("site")).maintenance || isDisposableEmail(email)');
    expect(r).toContain('limitShared("maint-sub:all", 500, 86_400_000)');
  });
  test("Try it has one daily cap for everyone", () => {
    expect(read("app/api/try/route.ts")).toContain('limitShared("try-day:all", 2000, 86_400_000)');
    expect(read("app/api/try/route.ts")).toContain("maxBody: MAX_BODY");
  });
  test("only the streaming upload and the attachment reader skip the body cap", () => {
    expect(read("app/api/partners/files/route.ts")).toContain("maxBody: PARTNER_FILE_MAX_BYTES + 64 * 1024");
    expect(read("app/api/clipper/jobs/[id]/stage/route.ts")).toContain("maxBody: BODY_MAX");
    for (const f of ["app/api/media/[id]/thumbnail/route.ts", "app/api/posts/[id]/cover/route.ts", "app/api/settings/profile/image/route.ts", "app/api/media/image/route.ts", "app/api/ai/transcribe/route.ts"])
      expect(read(f)).not.toContain("maxBody: Infinity");
  });
});
