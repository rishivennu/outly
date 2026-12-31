/**
 * R1628 (user, 12-30): the Agent page picks accounts with the bar every other page has: Home's from 1280px, one menu
 * button below it as in the Inbox. The agent's own controls are one row under it, between the same edges.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentControlBar } from "../components/agent/AgentControlBar";
import { orderProfiles, pickText, profileLabel, tapAdd, tapInPlatform, tapPlatform, wholePlatform } from "../lib/accounts-bar-core";
import { agentBarProfile, scopeOfPick } from "../lib/agent/bar-core";
import type { AccountLimits } from "../lib/agent/policy-core";
import type { AccountCapsView, SettingsView } from "../lib/agent/views";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const A = (accountId: string, platform: AccountCapsView["platform"], handle: string | null, more: Partial<AccountCapsView> = {}) =>
  ({ accountId, platform, handle, displayName: null, avatarUrl: null, practice: false, status: "connected", caps: {}, ...more }) as AccountCapsView;
const cap = (state: string) => ({ publish: { state, reason: "Needs one more permission." } }) as unknown as AccountCapsView["caps"];
/** The same username on three platforms, and a second Instagram account. */
const accounts = [A("y1", "youtube", "samename"), A("i1", "instagram", "samename"), A("x1", "x", "samename"), A("i2", "instagram", "second")];
const limits = { platforms: [], accounts: [] } as unknown as AccountLimits;
const bar = orderProfiles(accounts.map((a) => agentBarProfile(a, null)));
const scope = (next: string[]) => scopeOfPick(next, accounts);

describe("an agent account as a profile of the bar", () => {
  test("its id, platform, name and photo", () => {
    expect(agentBarProfile(A("i1", "instagram", "one", { displayName: "One", avatarUrl: "/a.jpg" }), null)).toEqual({ id: "i1", platform: "instagram", name: "one", displayName: "One", avatar: "/a.jpg", issue: null });
  });
  test("what it needs, in the words the agent page uses", () => {
    const issue = (more: Partial<AccountCapsView>, l: AccountLimits | null = null) => agentBarProfile(A("i1", "instagram", "one", more), l).issue;
    expect(issue({ status: "needs_reconnect" })).toBe("Needs reconnect");
    expect(issue({}, { ...limits, accounts: ["other"] })).toBe("Agent not allowed");
    expect(issue({}, limits)).toBeNull();
    expect(issue({ caps: cap("permission_required") })).toBe("Missing access");
  });
  test("a name with a space at the end is shown without it; no handle: the display name, then the platform", () => {
    expect(profileLabel(agentBarProfile(A("f1", "facebook", "My Page "), null))).toBe("My Page");
    expect(profileLabel(agentBarProfile(A("f1", "facebook", null, { displayName: "Page name " }), null))).toBe("Page name");
    expect(profileLabel(agentBarProfile(A("f1", "facebook", null), null))).toBe("Facebook");
  });
});

describe("a pick in the bar as the chat's scope", () => {
  test("everything is no pick, also when every account was picked one by one", () => {
    expect(scope([])).toEqual([]);
    expect(scope(["i1", "i2", "y1", "x1"])).toEqual([]);
  });
  test("a platform is its accounts", () => {
    expect(scope(tapPlatform([], "instagram", bar))).toEqual(["i1", "i2"]);
    expect(scope(tapPlatform(["i1", "y1"], "x", bar))).toEqual(["x1"]);
  });
  test("one account is that account, never the others with the same username", () => {
    expect(scope(tapInPlatform([], "x1", bar))).toEqual(["x1"]);
    expect(scope(tapInPlatform(["x1"], "i1", bar))).toEqual(["i1"]);
    expect(pickText(["y1"], bar)).toBe("@samename on YouTube");
  });
  test("several accounts at once, across platforms", () => {
    expect(new Set(scope(tapAdd(["i1"], "y1", bar)))).toEqual(new Set(["i1", "y1"]));
  });
  test("an id that is no account of this chat is left out", () => {
    expect(scope(["gone", "i1"])).toEqual(["i1"]);
  });
  test("a saved mix of platforms says how many, and one tap replaces it", () => {
    expect(wholePlatform(["i1", "y1"], bar)).toBeNull();
    expect(pickText(["i1", "y1"], bar)).toBe("2 of 4 profiles");
    expect(scope(tapPlatform(["i1", "y1"], "instagram", bar))).toEqual(["i1", "i2"]);
  });
});

describe("the bar on the page", () => {
  const noop = () => {};
  const page = (picked: string[], more: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(AgentControlBar, { accounts, picked, onPicked: noop, conversationId: null, settings: { replyMode: "approval", permissions: limits } as unknown as SettingsView, canDecide: true, disabled: false, onSettings: noop, onSaved: noop, ...more }));
  /** The opening tag that holds this attribute. */
  const tag = (html: string, mark: string) => html.slice(html.lastIndexOf("<", html.indexOf(mark)), html.indexOf(">", html.indexOf(mark)) + 1);

  test("Home's bar from 1280px, one menu button below it", () => {
    const h = page([]);
    expect(h).toContain('<div class="min-w-0 flex-1 max-xl:hidden"><div data-platform-row="" role="group" aria-label="Accounts for this chat"');
    expect(tag(h, "data-profiles-menu")).toContain("xl:hidden");
    expect(tag(h, "data-profiles-menu")).toContain('aria-label="Profiles: all 4 profiles"');
  });
  test("a mixed scope is pressed account by account, and counted in the menu button", () => {
    const h = page(["i1", "y1"]);
    expect(tag(h, "data-profiles-menu")).toContain('aria-label="Profiles: 2 of 4 profiles"');
    expect(h).toContain(">2 of 4 profiles</span>");
    expect(tag(h, 'data-profile="i1"')).toContain('aria-pressed="true"');
    expect(tag(h, 'data-profile="i2"')).toContain('aria-pressed="false"');
    expect(tag(h, 'aria-label="All profiles, 4"')).toContain('aria-pressed="false"');
  });
  test("on a phone a picked account or platform is its picture alone; the Inbox keeps its words", () => {
    expect(page(["i1"])).toContain('<span class="min-w-0 truncate max-sm:hidden">@samename</span>');
    expect(page(["i1", "i2"])).toContain('<span class="min-w-0 truncate max-sm:hidden">All Instagram</span>');
    expect(src("components/inbox/InboxView.tsx")).not.toMatch(/<ProfilesBar[^>]*\slogos\s/);
  });
  test("an archived chat: the bar can not be used, the agent's own controls still can", () => {
    const h = page([], { disabled: true });
    expect(tag(h, "<fieldset")).toContain('disabled=""');
    expect(h.indexOf("</fieldset>")).toBeLessThan(h.indexOf("data-agent-mode"));
    expect(tag(page([]), "<fieldset")).not.toContain('disabled=""');
  });
  test("one account: no picker and no gap where it would be", () => {
    const h = page([], { accounts: accounts.slice(0, 1) });
    expect(h).toMatch(/<fieldset[^>]*empty:hidden[^>]*><\/fieldset>/);
  });
  test("the second row: mode, permissions, Settings, 44px tall, on one line", () => {
    const h = page([], { permission: createElement("i", { id: "chip" }) });
    expect(tag(h, "data-agent-controls")).not.toContain("flex-wrap");
    expect(h.indexOf("data-agent-mode")).toBeLessThan(h.indexOf('id="chip"'));
    expect(h.indexOf('id="chip"')).toBeLessThan(h.indexOf("data-agent-bar-settings"));
    for (const k of ["data-agent-mode", "data-agent-bar-settings"]) expect(tag(h, k)).toContain("h-11");
  });
  test("no dashes in the new files", () => {
    for (const p of ["lib/agent/bar-core.ts", "components/agent/AgentControlBar.tsx"]) expect(src(p)).not.toMatch(/[\u2013\u2014]/);
  });
});
