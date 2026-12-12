import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { JUNK_PATH, middleware } from "../middleware";

// R1465: Search Console (12-12) listed /$ and /& as pages (React's streaming script holds those two strings, and Google
// reads them as addresses) and /billing?plan=studio (a paid-plan button on /pricing). The first two now answer a real
// 404 instead of the waitlist redirect; the paid-plan button carries rel="nofollow".
const realFetch = globalThis.fetch;
const realNow = Date.now;
const hadAppUrl = process.env.APP_URL;
let waitlist = true;
let skew = 0;

async function hit(path: string, on: boolean) {
  waitlist = on;
  skew += 60_000;
  Date.now = () => realNow() + skew;
  const res = await middleware(new NextRequest(new URL(path, "http://localhost:3100")));
  return { status: res.status, location: res.headers.get("location"), next: res.headers.get("x-middleware-next") };
}

beforeAll(() => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  globalThis.fetch = (async (u: string | URL | Request) => {
    if (String(u instanceof Request ? u.url : u).includes("/api/maintenance")) return new Response(JSON.stringify({ maintenance: false, waitlist, hide: [] }), { headers: { "content-type": "application/json" } });
    return realFetch(u as Request);
  }) as typeof fetch;
});
afterAll(async () => {
  await hit("/", false);
  Date.now = realNow;
  globalThis.fetch = realFetch;
  if (hadAppUrl === undefined) delete process.env.APP_URL;
});

describe("1465 Search Console indexing", () => {
  test("the junk pattern matches only characters no route has", () => {
    for (const p of ["/$", "/&", "/a&b", "/x$y", "/<script>"]) expect(JUNK_PATH.test(p)).toBe(true);
    for (const p of ["/", "/pricing", "/blog/some-post", "/features/ai-caption-generator", "/@creator", "/l/abc-123", "/review/Ab_9", "/%E2%9C%93"]) expect(JUNK_PATH.test(p)).toBe(false);
  });

  test("/$ and /& are passed on to the 404 page, waitlist on or off, not redirected", async () => {
    for (const on of [true, false]) {
      for (const p of ["/$", "/&"]) {
        const r = await hit(p, on);
        expect(r.location).toBeNull();
        expect(r.next).toBe("1");
      }
    }
  });

  test("a real page and a typo still behave as before", async () => {
    const home = await hit("/home", true);
    expect(home.status).toBe(307);
    expect(home.location).toContain("/waitlist");
    const typo = await hit("/zzz-nope", true);
    expect(typo.status).toBe(307);
    expect(typo.location).toContain("/waitlist");
    expect((await hit("/pricing", true)).next).toBe("1");
  });

  test("a paid-plan button is nofollow; the free plan's sign-up button is not", () => {
    const src = readFileSync(new URL("../components/billing/RocketCta.tsx", import.meta.url), "utf8");
    expect(src).toContain('rel={signup ? undefined : "nofollow"}');
  });
});
