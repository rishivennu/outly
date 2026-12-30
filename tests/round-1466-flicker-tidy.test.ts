/**
 * R1466: the landing page no longer re-measures itself forever on phones, and the R1464 tidy-up.
 *
 * The flicker: on a 390px phone the Why Outlly card stack's end room flipped between two values a pixel apart on
 * every ScrollTrigger refresh (the sheets have fractional heights and offsets round), each flip resized the page, and
 * the page's ResizeObserver asked for another refresh: about 7 refreshes a second, each one a layout shift. Now the
 * room keeps the value it gave unless a new one is more than 2px off, and a page height change of 2px or less does not
 * ask for a refresh.
 *
 * The tidy-up: the rail bell gets the same hover label as its neighbours, the dashboard summary drops all-time totals
 * nothing read, and a locked studio gets its rules (to switch off or delete) but none of the history.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as core from "../lib/auto-replies/core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/* ------------------------------------------------------------------ the phone flicker */

describe("R1466 the landing page settles on phones", () => {
  const stack = code(src("lib/motion/stack.ts"));
  const room = stack.slice(stack.indexOf("const room = () =>"), stack.indexOf("room();"));

  test("the card stack room keeps the value it gave unless a new one is more than 2px off", () => {
    expect(stack).toContain("let given = 0;");
    expect(room).toContain('list.style.paddingBottom = "";'); // still measured without the room it gave
    expect(room).toContain("const want = need > 0 ? Math.ceil(base + need) : 0;");
    expect(room).toContain("if (!(given && want && Math.abs(want - given) <= 2)) given = want;");
    expect(room).toContain("if (given) list.style.paddingBottom = `${given}px`;");
    // only the kept value is ever written
    expect(room.match(/list\.style\.paddingBottom = /g)).toHaveLength(2);
    expect(stack).toContain('list.style.removeProperty("padding-bottom");');
  });

  test("the kept room: a 1 or 2px flip keeps the old value, a real change takes the new one, none clears it", () => {
    // the same rule as room(), run over a sequence of fresh measurements
    const run = (wants: number[]) => {
      let given = 0;
      return wants.map((want) => {
        if (!(given && want && Math.abs(want - given) <= 2)) given = want;
        return given;
      });
    };
    expect(run([240, 241, 240, 241, 242, 240])).toEqual([240, 240, 240, 240, 240, 240]);
    expect(run([240, 243, 241])).toEqual([240, 243, 243]);
    expect(run([240, 0, 241])).toEqual([240, 0, 241]);
    expect(run([0, 1, 2])).toEqual([0, 1, 1]);
  });

  test("the page re-measures for a real height change only, against the size of the last re-measure", () => {
    const ss = code(src("components/marketing/ScrollScenes.tsx"));
    const at = ss.indexOf("const ro = new ResizeObserver(");
    const ro = ss.slice(at, ss.indexOf("ro.observe(main);", at));
    // R1576: the build ends with a full sort + refresh, and the observer starts from the size measured right after it,
    // so its first call (on observe) skips a second identical refresh; any real change since still gets one.
    expect(ss).toContain("let seenW = main.offsetWidth;");
    expect(ss).toContain("let seenH = main.offsetHeight;");
    const full = ss.indexOf("ScrollTrigger.sort();\n      ScrollTrigger.refresh();");
    expect(full).toBeGreaterThan(ss.indexOf("if (stack) undo.push(stackPanels(panels, holds));"));
    expect(full).toBeLessThan(ss.indexOf("let seenW = main.offsetWidth;"));
    expect(ro).toContain("if (w === seenW && Math.abs(h - seenH) <= 2) return;");
    expect(ro.indexOf("seenH = h;")).toBeGreaterThan(ro.indexOf("<= 2) return;"));
    expect(ro.indexOf("seenH = h;")).toBeLessThan(ro.indexOf("ScrollTrigger.refresh()"));
    expect(ro).toContain("raf = requestAnimationFrame(() => ScrollTrigger.refresh());");
  });
});

/* ------------------------------------------------------------------ the rail bell */

describe("R1466 the rail bell has a hover label", () => {
  test("NoticesBell can wrap its button, and a wrapped bell drops its own title", () => {
    const bell = src("components/shell/NoticesBell.tsx");
    expect(bell).toContain("wrap?: (trigger: React.ReactElement) => React.ReactNode");
    expect(bell).toContain('title={wrap ? undefined : "Notifications"}');
    expect(bell).toContain("{wrap ? wrap(trigger) : trigger}");
    expect(bell).toContain("ref={btn}"); // Tip's trigger merges refs, so the panel still places itself from the button
  });

  test("the rail wraps it in the same Tip as the footer's other icons", () => {
    const rail = src("components/shell/PulseRail.tsx");
    expect(rail).toContain('<NoticesBell placement="side" className="rail-bell" wrap={(b) => <Tip label="Notifications" always>{b}</Tip>} />');
    // the bar and the admin shell keep the plain bell with its title
    for (const f of ["components/shell/Nav.tsx", "components/shell/StudioDock.tsx", "components/admin/AdminShell.tsx"]) expect(src(f)).not.toContain("<NoticesBell placement=\"side\" className=\"rail-bell\" wrap=");
  });
});

/* ------------------------------------------------------------------ the summary */

describe("R1466 the dashboard summary has no all-time totals", () => {
  test("not in the type, not in summarize", () => {
    const c = code(src("lib/auto-replies/core.ts"));
    const type = c.slice(c.indexOf("export interface AutoRepliesSummary"), c.indexOf("}", c.indexOf("export interface AutoRepliesSummary")));
    expect(type).not.toContain("totals");
    const s = core.summarize([{ active: true }, { active: true }, { active: false }], [], new Date("2026-12-12T06:00:00Z"), "Asia/Kolkata");
    expect(Object.keys(s).sort()).toEqual(["active", "days", "from", "rules", "tz"]);
    expect(s).toMatchObject({ rules: 3, active: 2, tz: "Asia/Kolkata", from: null });
  });

  test("nothing in the app reads them", () => {
    for (const f of ["components/auto-replies/AutoRepliesView.tsx", "components/auto-replies/Overview.tsx", "lib/auto-replies/store.ts"]) expect(src(f)).not.toContain(".totals");
  });
});

/* ------------------------------------------------------------------ the locked studio, against a throwaway database */

let db: typeof import("../lib/db").db;
let store: typeof import("../lib/auto-replies/store");
let settings: typeof import("../lib/settings");
let keys: typeof import("../lib/social/keys");

async function setSwitch(on: boolean) {
  await settings.saveConfig("platforms", { instagram: { clientId: "ig-id-1466", clientSecret: "ig-secret-1466", autoReplies: on } });
  keys.__setKeys(undefined);
}

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  store = await import("../lib/auto-replies/store");
  settings = await import("../lib/settings");
  keys = await import("../lib/social/keys");
  await setSwitch(true);
}, 60_000);
afterAll(async () => {
  await setSwitch(false);
  await db.$disconnect();
});

describe("R1466 a locked studio gets its rules, not its history", () => {
  test("paid: rules, latest answers and day counts; plan gone: the same rules, no answers, empty days, and off and delete still work", async () => {
    const { encrypt } = await import("../lib/crypto");
    const stamp = `${Date.now()}`;
    const email = `r1466-${stamp}@test.dev`;
    const user = await db.user.create({ data: { name: "Lock L", email, passwordHash: "x", emailVerifiedAt: new Date(), emailVerifiedFor: email, timezone: "Asia/Kolkata" } });
    const p = await db.plan.create({ data: { slug: `r1466-${stamp}`, name: "Paid", priceMinor: 40900, state: "hidden" } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 40900, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * 864e5), autoRenew: false } });
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `real-ig-${stamp}`, username: "@lock_r", accessToken: encrypt("tok"), status: "connected" } });
    const rule = await store.createRule(user.id, { socialAccountId: acct.id, postMode: "specific", mediaId: "M1", mediaTitle: "Guide reel", keywords: ["guide"], replies: ["Check your DMs"], dmText: "Here it is", buttonLabel: "Get it", buttonUrl: "https://example.com/guide" });
    await db.ruleHit.create({ data: { ruleId: rule.id, socialAccountId: acct.id, commentId: `c-${stamp}`, mediaId: "M1", fromName: "@fan", status: "sent", dmStatus: "sent", replyStatus: "sent", commentAt: new Date(), createdAt: new Date(Date.now() - 3600_000) } });

    const paid = await store.autoRepliesHome(user.id, null, "Asia/Kolkata");
    expect(paid.access.allowed).toBe(true);
    expect(paid.rules.map((r) => r.id)).toEqual([rule.id]);
    expect(paid.hits).toHaveLength(1);
    expect(paid.summary.days.reduce((n, d) => n + d.matched, 0)).toBe(1);

    await db.subscription.deleteMany({ where: { userId: user.id } });
    const locked = await store.autoRepliesHome(user.id, null, "Asia/Kolkata");
    expect(locked.access).toMatchObject({ allowed: false, lock: "plan" });
    expect(locked.rules.map((r) => r.id)).toEqual([rule.id]);
    expect(locked.hits).toEqual([]);
    expect(locked.summary).toMatchObject({ rules: 1, active: 1, tz: "Asia/Kolkata", from: null });
    expect(locked.summary.days).toHaveLength(core.SUMMARY_DAYS);
    expect(locked.summary.days.every((d) => d.matched === 0 && d.clicks === 0)).toBe(true);

    // what the locked page still lets them do with those rules
    expect((await store.updateRule(user.id, rule.id, { active: false })).active).toBe(false);
    await expect(store.updateRule(user.id, rule.id, { active: true })).rejects.toMatchObject({ status: 402 });
    expect(await store.deleteRule(user.id, rule.id)).toEqual({ ok: true });
    expect((await store.autoRepliesHome(user.id)).rules).toEqual([]);
  }, 60_000);

  test("the view shows the Overview only when the studio is open", () => {
    const v = src("components/auto-replies/AutoRepliesView.tsx");
    expect(v).toContain("{access.allowed && home.summary && (rules.length > 0 || hits.length > 0) && <Overview summary={home.summary} range={ui.range} />}");
  });
});
