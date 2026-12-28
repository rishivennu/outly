/** R1555: Home feels quick on the way back: its optional cards are kept a short while, and an already played dashboard shows settled. */
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { forgetHome, homeCached, homeKey, HOME_CARDS_MS } from "../lib/home-cache";
import { HOME_CALM_MS, notePlayed, playedRecently, resetHomeMotion } from "../lib/client/home-motion";

const memStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("R1555 Home cards cache", () => {
  test("one read per workspace and person while fresh, shared by callers at the same moment", async () => {
    let n = 0;
    const load = async () => ++n;
    const owner = { id: "o1555a", actor: null };
    const [a, b] = await Promise.all([homeCached(owner, "intel", load), homeCached(owner, "intel", load)]);
    expect([a, b]).toEqual([1, 1]);
    expect(await homeCached(owner, "intel", load)).toBe(1);
    // A teammate in the same workspace has their own copy (their own setup flow, no owner greeting).
    expect(await homeCached({ id: "o1555a", actor: { id: "m1555" } }, "intel", load)).toBe(2);
    expect(homeKey("o1555a", "m1555", "intel")).toBe("home:o1555a:m1555:intel");
    expect(HOME_CARDS_MS).toBeLessThanOrEqual(60_000);
  });

  test("forgetHome clears every copy of that workspace and no other", async () => {
    let n = 0;
    const load = async () => ++n;
    await homeCached({ id: "o1555b" }, "welcome", load);
    await homeCached({ id: "o1555b", actor: { id: "m2" } }, "welcome", load);
    await homeCached({ id: "o1555c" }, "welcome", load);
    expect(n).toBe(3);
    forgetHome("o1555b");
    expect(await homeCached({ id: "o1555b" }, "welcome", load)).toBe(4);
    expect(await homeCached({ id: "o1555b", actor: { id: "m2" } }, "welcome", load)).toBe(5);
    expect(await homeCached({ id: "o1555c" }, "welcome", load)).toBe(3);
  });

  test("a failed read is never kept", async () => {
    let n = 0;
    const bad = async () => {
      n++;
      throw new Error("db down");
    };
    await expect(homeCached({ id: "o1555d" }, "founding", bad)).rejects.toThrow("db down");
    await expect(homeCached({ id: "o1555d" }, "founding", bad)).rejects.toThrow("db down");
    expect(n).toBe(2);
  });

  test("Home reads its optional cards through the cache; writes and new connections clear it", () => {
    const page = readFileSync("app/(studio)/home/page.tsx", "utf8");
    for (const c of ["welcomeCard", "foundingCard", "onboardingCard"]) expect(page.split(`soft(${c}(user)`).length - 1).toBe(2);
    // R1606: the Analytics view reads its panel through its own cached card (no Clipper part); classic keeps intelCard.
    for (const c of ["intelCard", "intelPanelCard"]) expect(page.split(`soft(${c}(user)`).length - 1).toBe(1);
    // Nothing on Home calls the slow readers directly any more.
    expect(page).not.toContain("soft(welcomeOffer(user)");
    expect(page).not.toContain("soft(onboardingFor(user)");
    expect(page).not.toContain("soft(intelligencePulse(user.id)");
    expect(page).not.toContain("soft(myFounding(user.id)");
    // The admin viewing as a creator never gets the greeting, and never shares the creator's setup copy.
    expect(page).toContain('user.actor || user.viewAs ? Promise.resolve(null) : homeCached(user, "welcome"');
    expect(page).toContain('user.viewAs ? "onboarding:va" : "onboarding"');
    // What changes on its own stays live: the next post and the published count are read every time.
    expect(page).toContain('db.post.findFirst({ where: { userId: user.id, status: "scheduled"');
    const http = readFileSync("lib/http.ts", "utf8");
    expect(http).toContain("if (user && !READ_METHODS.has(req.method.toUpperCase())) forgetHome(user.id);");
    expect(readFileSync("lib/accounts.ts", "utf8")).toContain("forgetHome(userId);");
  });
});

describe("R1555 calm return", () => {
  beforeEach(() => resetHomeMotion());

  test("the first visit plays; coming back in the same tab and account shows it settled", () => {
    const s = memStore();
    expect(playedRecently("u1", 1000, s)).toBe(false);
    notePlayed("u1", 1000, s);
    expect(playedRecently("u1", 2000, s)).toBe(true);
    // Another account in this tab plays its own entrance.
    expect(playedRecently("u2", 2000, s)).toBe(false);
    // A long break plays it again; each visit restarts the clock.
    expect(playedRecently("u1", 1000 + HOME_CALM_MS, s)).toBe(false);
    notePlayed("u1", 5000, s);
    expect(playedRecently("u1", 4000 + HOME_CALM_MS, s)).toBe(true);
  });

  test("no account, broken or blocked storage: plays (or falls back to memory), never throws", () => {
    expect(playedRecently(null, 1, memStore())).toBe(false);
    const s = memStore();
    s.m.set("outlly:home-played", "{not json");
    expect(playedRecently("u1", 1, s)).toBe(false);
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(playedRecently("u1", 1, blocked)).toBe(false);
    notePlayed("u1", 10, blocked);
    expect(playedRecently("u1", 20, blocked)).toBe(true);
    // A clock that went backwards is not a recent visit.
    expect(playedRecently("u1", 5, blocked)).toBe(false);
  });

  test("calm only changes what the effects do: markup is the same, the Replay button still plays", () => {
    const home = readFileSync("components/dashboard/PulseHome.tsx", "utf8");
    expect(home).toContain('const [calm] = useState(() => typeof window !== "undefined" && playedRecently(who));');
    expect(home).toContain("<CalmEnter.Provider value={calm}>");
    expect(home).toContain("const { root } = useEnter<HTMLDivElement>(calm);"); // R1606: the Replay button is gone from the Home header
    expect(home).toContain("if (!skip) grow();");
    const motion = readFileSync("components/dashboard/motion.ts", "utf8");
    expect(motion).toContain('if (calm) root.current?.setAttribute("data-enter-js", "");');
    expect(motion).toContain("if (calm) return settle;");
    expect(readFileSync("components/dashboard/RollingNumber.tsx", "utf8")).toContain("if (first.current && calm) {");
    expect(readFileSync("components/dashboard/Sparkline.tsx", "utf8")).toContain("const skip = calm && !drawn.current;");
    expect(readFileSync("components/dashboard/ViewsChart.tsx", "utf8")).toContain("if (reduced || calm) {");
  });
});
