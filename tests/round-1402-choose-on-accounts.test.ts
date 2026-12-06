/**
 * R1402: "which account?" is only asked on the Accounts page. A connect started on Inbox (web or app), Analytics or
 * Create used to come back with ?choose= to a page that can't read it, so the sign-in was silently lost.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const callback = src("app/api/accounts/[platform]/callback/route.ts");
const finish = src("app/api/app/finish/route.ts");

describe("R1402 choose always lands on /accounts", () => {
  test("the web callback never sends choose= back to the caller's returnTo", () => {
    expect(callback).not.toMatch(/back\(`choose=/);
    expect(callback).toContain("NextResponse.redirect(new URL(`/accounts?choose=${choose}${notice}`, env.APP_URL))");
    // all three questions (page pick, known/replace, replace race) go through the one helper
    expect(callback.match(/return ask\(/g)?.length).toBe(3);
  });

  test("connected, errors and the app return still go back to returnTo", () => {
    expect(callback).toContain("return back(`connected=${p}${notice}`);");
    expect(callback).toContain("return back(`connected=${p}${notice}&hold=${hold}`);");
    expect(callback).toContain("back(`connect_error=${p}&reason=${connectReason(e)}`)");
  });

  test("the app finish step moves its question to /accounts too", () => {
    const body = finish.slice(finish.indexOf("function askFirst"), finish.indexOf("function connectExpired"));
    expect(body).toContain('u.pathname = "/accounts";');
    expect(body).toContain('u.searchParams.delete("hold");');
    expect(body).toContain('u.searchParams.set("choose", choose);');
  });

  test("askFirst's rewrite, run on the shapes the app sends", () => {
    const body = finish.slice(finish.indexOf("function askFirst"), finish.indexOf("function connectExpired"));
    const fn = new Function(`${body.replace(/: string/g, "")}; return askFirst;`)() as (n: string, c: string) => string;
    expect(fn("/inbox?connected=instagram&hold=h1", "c-1")).toBe("/accounts?choose=c-1");
    expect(fn("/accounts?connected=facebook&notice=dm_scope&hold=h2", "c-2")).toBe("/accounts?notice=dm_scope&choose=c-2");
    expect(fn("/analytics/youtube?connected=youtube", "c-3")).toBe("/accounts?choose=c-3");
  });

  test("the only readers of ?choose are the Accounts page (and onboarding, which forwards to it)", () => {
    expect(src("components/settings/AccountsView.tsx")).toContain('const ch = params.get("choose");');
    expect(src("components/onboarding/OnboardingFlow.tsx")).toContain("router.replace(`/accounts?choose=${choose}`)");
  });
});
