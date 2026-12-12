import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { inboxReplyLimitLine, planFeatures, replyLimitDrops } from "../lib/billing/money";

const tier = (name: string, sortOrder: number, replyLimit: number, state: "available" | "hidden" | "soon" = "available") => ({ name, sortOrder, replyLimit, state });

describe("weekly inbox allowances", () => {
  test("flags both drops in the public plan order without changing the rows", () => {
    const plans = [tier("Agency", 9, 120), tier("Free", 0, 10), tier("Starter", 1, 8), tier("Creator", 2, 35), tier("Studio", 5, 500)];
    expect(replyLimitDrops(plans).map(({ previous, next }) => [previous.name, next.name])).toEqual([["Free", "Starter"], ["Studio", "Agency"]]);
    expect(plans[0].name).toBe("Agency");
  });

  test("zero means uncapped, and hidden or coming-soon tiers are not compared", () => {
    const plans = [tier("Free", 0, 10), tier("Old", 1, 1000, "hidden"), tier("New", 2, 0, "soon"), tier("Starter", 3, 12), tier("Studio", 4, 0), tier("Agency", 5, 120)];
    expect(replyLimitDrops(plans).map(({ previous, next }) => [previous.name, next.name])).toEqual([["Studio", "Agency"]]);
    expect(replyLimitDrops(plans.slice(0, -1))).toEqual([]);
  });

  test("keeps legacy numeric or unlimited inbox card text in sync with the actual cap", () => {
    const features = ["10 inbox replies a week", "Unlimited inbox replies", "AI reply suggestions"];
    expect(planFeatures({ features, accountLimit: 0, replyLimit: 1 })).toEqual(["1 inbox reply a week", "AI reply suggestions"]);
    expect(planFeatures({ features, accountLimit: 0, replyLimit: 0 })).toEqual(["No weekly cap on inbox replies", "AI reply suggestions"]);
    expect(inboxReplyLimitLine(8)).toBe("8 inbox replies a week");
    expect(inboxReplyLimitLine(0)).toBe("no weekly cap on inbox replies");
  });

  test("qualifies saved broad platform claims without modifying saved features", () => {
    const features = ["Any 3 platforms (X is on paid plans)", "Every platform, 1 brand", "2 brands on every platform", "Publish anywhere you can connect"];
    expect(planFeatures({ features, accountLimit: 0 })).toEqual(["Up to 3 supported platforms (X is on paid plans)", "Every supported platform, 1 brand", "2 brands on each supported platform", "Publish anywhere you can connect"]);
    expect(features[0]).toBe("Any 3 platforms (X is on paid plans)");
  });

  test("the account page provides public status, not credentials, and keeps the company page button conditional", () => {
    const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const page = read("app/(studio)/accounts/page.tsx");
    expect(page).toContain("platformAvailability(p, platforms)");
    expect(page).toContain("xPublishing={ent.xPostLimit >= 0}");
    expect(page).not.toMatch(/clientSecret|clientId/);
    const picker = read("components/settings/AccountsView.tsx");
    expect(picker).toContain('p === "linkedin" && linkedinPages && setup.linkedin.oauth');
    expect(picker).toContain('x.mock ? "Practice account"');
    expect(picker).not.toContain("it goes live right away");
  });
});
