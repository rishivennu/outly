/**
 * R1401: Accounts page fixes. LinkedIn API version bump, LinkedIn company pages (dormant until the second app's keys
 * exist), Instagram Reconnect asks for a fresh login, a Page picker when one sign-in runs several pages, account
 * avatars, sentence case choose buttons, the possessive, one collectible number per platform, YouTube permissions.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PLATFORMS } from "../lib/domain";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
let keys: typeof import("../lib/social/keys");
afterEach(() => {
  globalThis.fetch = realFetch;
  keys?.__setKeys(undefined);
});

type Call = { url: string; method: string; body: string; headers: Record<string, string> };
function stubFetch(handler: (url: string) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, method: (init.method ?? "GET").toUpperCase(), body: String(init.body ?? ""), headers: (init.headers ?? {}) as Record<string, string> });
    return handler(url);
  }) as typeof fetch;
  return calls;
}
const ok = (j: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json", ...headers } });
const TOKEN = { access_token: "at", expires_in: 3600, refresh_token: "rt" };

async function withKeys(pages: boolean) {
  keys = await import("../lib/social/keys");
  keys.__setKeys({ linkedin: { clientId: "member-id", clientSecret: "member-sec" }, ...(pages ? { linkedin_pages: { clientId: "pages-id", clientSecret: "pages-sec" } } : {}) } as never);
  return keys;
}

describe("R1401 LinkedIn version", () => {
  test("every LinkedIn call sends the current version, never the sunset 202501", () => {
    const li = src("lib/social/linkedin.ts");
    expect(li).toContain('const VERSION = "202611"');
    expect(li).not.toContain('"202501"');
  });
});

describe("R1401 LinkedIn company pages", () => {
  test("owner urn: an organization id is used as is, a member sub becomes a person urn", async () => {
    const { ownerUrn, isOrgAccount } = await import("../lib/social/linkedin");
    expect(ownerUrn("urn:li:organization:123")).toBe("urn:li:organization:123");
    expect(ownerUrn("AbC-123_x")).toBe("urn:li:person:AbC-123_x");
    expect(isOrgAccount("urn:li:organization:9")).toBe(true);
    expect(isOrgAccount("urn:li:person:9")).toBe(false);
  });
  test("acl parsing keeps organization urns only, once each, at most 10", async () => {
    const { adminOrgs } = await import("../lib/social/linkedin");
    const els = [{ organization: "urn:li:organization:1" }, { organization: "urn:li:organization:1" }, { organization: "urn:li:person:2" }, { organization: 3 }, {}, { organization: "urn:li:organization:x" }];
    expect(adminOrgs({ elements: els })).toEqual(["urn:li:organization:1"]);
    expect(adminOrgs({ elements: Array.from({ length: 14 }, (_, i) => ({ organization: `urn:li:organization:${i + 1}` })) })).toHaveLength(10);
    expect(adminOrgs(null)).toEqual([]);
    expect(adminOrgs({})).toEqual([]);
  });
  test("ready only when the pages app has both keys", async () => {
    expect((await withKeys(false)).linkedinPagesReady()).toBe(false);
    expect((await withKeys(true)).linkedinPagesReady()).toBe(true);
    keys.__setKeys({ linkedin_pages: { clientId: "pages-id", clientSecret: "" } } as never);
    expect(keys.linkedinPagesReady()).toBe(false);
  });
  test("kind routing: a page sign-in uses the pages app and its scopes, the member one stays as it was", async () => {
    await withKeys(true);
    const { LinkedInPublisher, PAGE_SCOPES } = await import("../lib/social/linkedin");
    const page = new URL((await new LinkedInPublisher().connect("https://outlly.com/api/accounts/linkedin/callback", { kind: "page" })).url).searchParams;
    expect(page.get("client_id")).toBe("pages-id");
    expect(page.get("scope")).toBe(PAGE_SCOPES);
    expect(PAGE_SCOPES).toBe("w_organization_social rw_organization_admin r_basicprofile");
    const member = new URL((await new LinkedInPublisher().connect("https://outlly.com/api/accounts/linkedin/callback")).url).searchParams;
    expect(member.get("client_id")).toBe("member-id");
    expect(member.get("scope")).toBe("openid profile email w_member_social");
  });
  test("a page connect exchanges with the pages secret and returns each organization, the first as the profile", async () => {
    await withKeys(true);
    const { LinkedInPublisher } = await import("../lib/social/linkedin");
    const calls = stubFetch((url) => {
      if (url.includes("/oauth/v2/accessToken")) return ok(TOKEN);
      if (url.includes("/rest/organizationAcls")) return ok({ elements: [{ organization: "urn:li:organization:11" }, { organization: "urn:li:organization:22" }] });
      if (url.endsWith("/rest/organizations/11")) return ok({ localizedName: "Acme Studio", vanityName: "acme" });
      if (url.endsWith("/rest/organizations/22")) return ok({ localizedName: "Acme Labs" });
      return new Response("{}", { status: 404 });
    });
    const p = await new LinkedInPublisher().completeConnect("code", "https://outlly.com/cb", undefined, { kind: "page" });
    const exchange = new URLSearchParams(calls[0].body);
    expect(exchange.get("client_id")).toBe("pages-id");
    expect(exchange.get("client_secret")).toBe("pages-sec");
    const acl = calls.find((c) => c.url.includes("organizationAcls"))!;
    expect(acl.url).toBe("https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED");
    expect(acl.headers["linkedin-version"]).toBe("202611");
    expect(p).toMatchObject({ platformUserId: "urn:li:organization:11", username: "Acme Studio", displayName: "Acme Studio", accessToken: "at", refreshToken: "rt", metadata: { kind: "page", vanityName: "acme" } });
    expect(p.alternatives?.map((a) => a.platformUserId)).toEqual(["urn:li:organization:22"]);
    expect(calls.some((c) => c.url.includes("/v2/userinfo"))).toBe(false);
  });
  test("a login that runs no company page fails with its own reason", async () => {
    await withKeys(true);
    const { LinkedInPublisher } = await import("../lib/social/linkedin");
    const { connectReason } = await import("../lib/social/connect-reason");
    stubFetch((url) => (url.includes("accessToken") ? ok(TOKEN) : ok({ elements: [] })));
    const err = await new LinkedInPublisher().completeConnect("code", "https://outlly.com/cb", undefined, { kind: "page" }).catch((e) => e);
    expect(err).toMatchObject({ code: "NO_ORG" });
    expect(connectReason(err)).toBe("no_org");
    expect(src("components/settings/AccountsView.tsx")).toContain("That LinkedIn login isn't an admin of any company page.");
  });
  test("refresh: a page account uses the pages app, a member account the member app", async () => {
    await withKeys(true);
    const { LinkedInPublisher } = await import("../lib/social/linkedin");
    const calls = stubFetch(() => ok(TOKEN));
    await new LinkedInPublisher().refreshToken({ platformUserId: "urn:li:organization:11", refreshToken: "r" });
    await new LinkedInPublisher().refreshToken({ platformUserId: "member-sub", refreshToken: "r" });
    expect(new URLSearchParams(calls[0].body).get("client_id")).toBe("pages-id");
    expect(new URLSearchParams(calls[1].body).get("client_id")).toBe("member-id");
  });
  test("connect route: kind=page (or a Reconnect on a page account) goes to the pages app, and says so when it has no keys", () => {
    const r = src("app/api/accounts/[platform]/connect/route.ts");
    expect(r).toContain('sp.get("kind") === "page" || pageAccount');
    expect(r).toContain("if (kind && !linkedinPagesReady())");
    expect(r).toContain('back.searchParams.set("reason", "not_configured")');
    expect(r).toContain("...(kind ? { kind } : {}) });");
    expect(src("lib/oauth-state.ts")).toContain('kind?: "page";');
    expect(src("app/api/accounts/[platform]/callback/route.ts")).toContain("pending.verifier, pending.kind ? { kind: pending.kind } : undefined)");
  });
  test("connect link carries kind", async () => {
    const { connectHref } = await import("../lib/social/switch-help");
    expect(connectHref("linkedin", { kind: "page" })).toBe("/api/accounts/linkedin/connect?returnTo=%2Faccounts&kind=page");
  });
  test("accounts: a page row says so; the card offers pages only when ready, else one line", async () => {
    const { accountView } = await import("../lib/services");
    const base = { id: "a1", userId: "u", username: "Acme", displayName: null, avatar: null, status: "connected", createdAt: new Date(0), accessToken: "", refreshToken: null, tokenExpiresAt: null, metadata: null, updatedAt: new Date(0) };
    expect(accountView({ ...base, platform: "linkedin", platformUserId: "urn:li:organization:11" } as never).companyPage).toBe(true);
    expect(accountView({ ...base, platform: "linkedin", platformUserId: "sub123" } as never).companyPage).toBe(false);
    expect(accountView({ ...base, platform: "facebook", platformUserId: "urn:li:organization:11" } as never).companyPage).toBe(false);
    const v = src("components/settings/AccountsView.tsx");
    expect(v).toContain('{x.companyPage && <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Company page</span>}');
    expect(v).toContain('p === "linkedin" && !linkedinPages && <p className="mt-1 text-xs text-muted-foreground">Connects your personal profile. Company pages are coming soon.</p>');
    expect(v).toContain('p === "linkedin" && linkedinPages && setup.linkedin.oauth');
    expect(v).toContain('connectHref("linkedin", { kind: "page" })');
    expect(src("app/(studio)/accounts/page.tsx")).toContain("linkedinPages={linkedinPagesReady()}");
  });
});

describe("R1401 Instagram Reconnect", () => {
  test("a Reconnect on one Instagram account asks for a fresh login; other platforms keep their own rule", () => {
    const r = src("app/api/accounts/[platform]/connect/route.ts");
    expect(r).toContain('const fresh = intent === "new" || sp.get("fresh") === "1" || (params.platform === "instagram" && !!expect);');
    expect(r).toContain(".connect(redirectUri, { fresh,");
  });
});

describe("R1401 Page picker", () => {
  const prof = (id: string) => ({ platformUserId: id, username: `Page ${id}`, accessToken: `tok-${id}` });
  test("only an offered page can be picked, and only from a pick", async () => {
    const { pickedProfile } = await import("../lib/connect-choice");
    const c = { prof: prof("1"), options: [prof("2"), prof("3")], decision: { kind: "pick" as const, replaces: [] } };
    expect(pickedProfile(c, "3")?.accessToken).toBe("tok-3");
    expect(pickedProfile(c, "1")?.accessToken).toBe("tok-1");
    expect(pickedProfile(c, "9")).toBeNull();
    expect(pickedProfile({ ...c, decision: { kind: "replace", replaces: [] } }, "2")).toBeNull();
  });
  test("the callback holds a pick for several pages unless a Reconnect named the account", () => {
    const cb = src("app/api/accounts/[platform]/callback/route.ts");
    expect(cb).toContain('if (raw.alternatives?.length && !(intent === "reconnect" && pending.expect) && !(fromApp && validChallenge(ch))) {');
    expect(cb.indexOf("holdPick({ uid: user.id, platform: p, raw, intent })")).toBeLessThan(cb.indexOf("resolveConnect(user.id, p, raw, intent, pending.expect)"));
    const route = src("app/api/accounts/choice/[id]/route.ts");
    expect(route).toContain('z.enum(["save", "discard", "pick"])');
    expect(route).toContain("pickedProfile(c, id ?? \"\")");
  });
  test("the dialog asks which page, one tap each, plus Cancel", async () => {
    const { choiceCopy } = await import("../components/settings/ConnectChoiceDialog");
    const c = choiceCopy({ platform: "facebook", account: { username: "Page 1", displayName: "Page 1", avatar: null }, decision: { kind: "pick", replaces: [] } });
    expect(c.title).toBe("Which Facebook page should Outlly post to?");
    expect(c.other).toBe("Cancel");
    const d = src("components/settings/ConnectChoiceDialog.tsx");
    expect(d).toContain("onClick={() => onPick(o.id)}");
    expect(d).toContain("<AccountAvatar src={o.avatar} name={o.displayName ?? o.username} />");
  });
});

describe("R1401 Accounts polish", () => {
  test("rows show the stored avatar, with the initial as the fallback", () => {
    const v = src("components/settings/AccountsView.tsx");
    expect(v).toContain("<AccountAvatar src={x.avatar} name={x.username} />");
    const a = src("components/settings/AccountAvatar.tsx");
    expect(a).toContain('alt=""');
    expect(a).toContain('referrerPolicy="no-referrer"');
    expect(a).toContain("onError={() => setBroken(src)}");
  });
  test("choose buttons are sentence case", async () => {
    const { choiceCopy } = await import("../components/settings/ConnectChoiceDialog");
    const c = choiceCopy({ platform: "facebook", account: { username: "Page", displayName: null, avatar: null }, decision: { kind: "known", existing: { id: "r1", platformUserId: "1", status: "disconnected", username: "Page" }, again: false, replaces: [] } });
    expect(c.save).toBe("Reconnect existing account");
    expect(c.other).toBe("Connect a different account");
    expect(src("components/settings/ConnectChoiceDialog.tsx")).not.toMatch(/"[A-Z][a-z]+ [A-Z][a-z]+ [A-Z][a-z]+ Account"/);
  });
  test("possessive: Threads' own page, Instagram's own page", async () => {
    const { possessive } = await import("../components/settings/AccountsView");
    expect(possessive("Threads")).toBe("Threads'");
    expect(possessive("Instagram")).toBe("Instagram's");
    expect(possessive("X")).toBe("X's");
    expect(src("components/settings/AccountsView.tsx")).not.toContain("PLATFORM_META[p].name}'s own page");
  });
  test("each platform has its own collectible number", async () => {
    const { SERIAL } = await import("../components/shared/Collectible");
    const nums = PLATFORMS.map((p) => SERIAL[p]);
    expect(new Set(nums).size).toBe(PLATFORMS.length);
    expect(SERIAL.instagram).toBe("01");
    expect(SERIAL.youtube).toBe("02");
    expect(src("components/shared/Collectible.tsx")).toContain("No.{SERIAL[platform]}");
  });
  test("after a choice the dialog closes together with the card update, not before it", () => {
    const v = src("components/settings/AccountsView.tsx");
    const save = v.slice(v.indexOf("const onChoiceSave"), v.indexOf("const onChoiceOther"));
    expect(save.indexOf("setChoice(null)")).toBeLessThan(save.indexOf("setAccounts("));
    const answer = v.slice(v.indexOf("const answer = async"), v.indexOf("const onChoiceSave"));
    expect(answer).not.toContain("setChoice(null)");
  });
});

describe("R1401 YouTube permissions", () => {
  test("a sign-in without youtube.upload fails with its own reason instead of saving a channel that can't post", async () => {
    keys = await import("../lib/social/keys");
    keys.__setKeys({ youtube: { clientId: "c", clientSecret: "s" } } as never);
    const { YouTubePublisher, uploadGranted } = await import("../lib/social/youtube");
    const { connectReason } = await import("../lib/social/connect-reason");
    const calls = stubFetch((url) => (url.includes("oauth2.googleapis.com/token") ? ok({ ...TOKEN, scope: "openid https://www.googleapis.com/auth/youtube.readonly" }) : ok({ items: [] })));
    const err = await new YouTubePublisher().completeConnect("code", "https://outlly.com/cb").catch((e) => e);
    expect(err).toMatchObject({ code: "YT_SCOPES" });
    expect(connectReason(err)).toBe("yt_scopes");
    expect(calls.some((c) => c.url.includes("/youtube/v3/channels"))).toBe(false);
    expect(uploadGranted("https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly")).toBe(true);
    expect(uploadGranted(undefined)).toBe(true);
    expect(uploadGranted("")).toBe(false);
    expect(src("components/settings/AccountsView.tsx")).toContain("tick the YouTube permissions");
  });
});
