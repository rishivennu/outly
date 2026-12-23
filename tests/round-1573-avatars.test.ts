/**
 * R1573: Instagram, Facebook and Threads pictures stopped showing on the Accounts page. Meta signs its picture links to
 * stop working after a few days (`oe`, a hex Unix time) and Outlly stored the link once, at connect. The housekeeping
 * sweep now reads a new link before the stored one expires, and the avatar shows the initial when its picture failed
 * before React was listening.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { AVATAR_AHEAD_MS, avatarDue, metaUrlExpiry } from "../lib/social/avatars";
import { InstagramPublisher } from "../lib/social/instagram";
import { FacebookPublisher } from "../lib/social/facebook";
import { ThreadsPublisher } from "../lib/social/threads";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const DAY = 86_400_000;
const hex = (d: Date) => Math.floor(d.getTime() / 1000).toString(16);
const link = (d: Date, name = "p") => `https://cdn.example.test/v/${name}.jpg?stp=s206x206&oh=00_abc&oe=${hex(d)}`;
const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
const graphError = (status: number, code: number) =>
  new Response(JSON.stringify({ error: { message: "x", type: "OAuthException", code, fbtrace_id: "t" } }), { status, headers: { "content-type": "application/json" } });
function stubFetch(handler: (url: string) => Response): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    return handler(url);
  }) as typeof fetch;
  return urls;
}
const ctx = (over: Partial<{ platformUserId: string; accessToken: string }> = {}) => ({ id: "a1", platformUserId: "17841", username: "@me", accessToken: "tok a", ...over });

describe("R1573 the expiry in a Meta picture link", () => {
  test("oe is read as hex Unix seconds", () => {
    expect(metaUrlExpiry("https://cdn.example.test/a.jpg?oh=x&oe=6939C2A0")?.getTime()).toBe(0x6939c2a0 * 1000);
    const d = new Date(Math.floor(Date.now() / 1000) * 1000);
    expect(metaUrlExpiry(link(d))?.getTime()).toBe(d.getTime());
  });
  test("no oe, a bad oe, or no link at all reads as no expiry", () => {
    for (const u of [null, undefined, "", "not a url", "https://cdn.example.test/a.jpg", "https://cdn.example.test/a.jpg?oe=", "https://cdn.example.test/a.jpg?oe=zz12", "https://cdn.example.test/a.jpg?oe=0"])
      expect(metaUrlExpiry(u)).toBeNull();
  });
  test("due when expired or inside the 2 day window; a link without an expiry never is", () => {
    const now = new Date();
    expect(AVATAR_AHEAD_MS).toBe(2 * DAY);
    expect(avatarDue(link(new Date(now.getTime() - DAY)), now)).toBe(true);
    expect(avatarDue(link(new Date(now.getTime() + DAY)), now)).toBe(true);
    expect(avatarDue(link(new Date(now.getTime() + 5 * DAY)), now)).toBe(false);
    expect(avatarDue("https://yt.example.test/a.jpg", now)).toBe(false);
    expect(avatarDue(null, now)).toBe(false);
  });
});

describe("R1573 each Meta publisher reads the current picture", () => {
  test("Instagram: /me profile_picture_url with the account's token", async () => {
    const urls = stubFetch(() => ok({ user_id: "17841", profile_picture_url: "https://cdn.example.test/new.jpg?oe=7a000000" }));
    expect(await new InstagramPublisher().profile(ctx())).toEqual({ avatar: "https://cdn.example.test/new.jpg?oe=7a000000" });
    expect(urls.length).toBe(1);
    expect(urls[0]).toStartWith("https://graph.instagram.com/v21.0/me?fields=user_id,profile_picture_url&access_token=tok%20a");
  });
  test("Facebook: the Page's own picture, read with the Page token", async () => {
    const urls = stubFetch(() => ok({ id: "1029", picture: { data: { url: "https://cdn.example.test/page.jpg?oe=7a000000" } } }));
    expect(await new FacebookPublisher().profile(ctx({ platformUserId: "1029", accessToken: "page-tok" }))).toEqual({ avatar: "https://cdn.example.test/page.jpg?oe=7a000000" });
    expect(urls[0]).toStartWith("https://graph.facebook.com/v21.0/1029?fields=id,picture{url}&access_token=page-tok");
  });
  test("Threads: /me threads_profile_picture_url", async () => {
    const urls = stubFetch(() => ok({ id: "55", threads_profile_picture_url: "https://cdn.example.test/th.jpg?oe=7a000000" }));
    expect(await new ThreadsPublisher().profile(ctx())).toEqual({ avatar: "https://cdn.example.test/th.jpg?oe=7a000000" });
    expect(urls[0]).toStartWith("https://graph.threads.net/v1.0/me?fields=id,threads_profile_picture_url&access_token=tok%20a");
  });
  test("no picture set is null; a dead token is AUTH_EXPIRED", async () => {
    stubFetch(() => ok({ user_id: "17841" }));
    expect(await new InstagramPublisher().profile(ctx())).toEqual({ avatar: null });
    stubFetch(() => ok({ id: "1029" }));
    expect(await new FacebookPublisher().profile(ctx())).toEqual({ avatar: null });
    stubFetch(() => graphError(400, 190));
    await expect(new ThreadsPublisher().profile(ctx())).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
  });
});

describe("R1573 the sweep step, with the database", () => {
  type Db = typeof import("../lib/db").db;
  let db: Db;
  let encrypt: typeof import("../lib/crypto").encrypt;
  let av: typeof import("../lib/social/avatars");
  let keys: typeof import("../lib/social/keys");
  let userId = "";
  const now = new Date();
  const past = new Date(now.getTime() - DAY);
  const soon = new Date(now.getTime() + DAY);
  const later = new Date(now.getTime() + 10 * DAY);
  const fresh = (name: string) => link(new Date(now.getTime() + 6 * DAY), name);

  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    ({ encrypt } = await import("../lib/crypto"));
    av = await import("../lib/social/avatars");
    keys = await import("../lib/social/keys");
    keys.__setKeys({ facebook: { clientId: "fb", clientSecret: "fbs" }, threads: { clientId: "th", clientSecret: "ths" } } as never);
    av.__forgetAvatarTries();
    const u = await db.user.create({ data: { name: "Pictures", email: `r1573-${Date.now()}@test.dev`, passwordHash: "x" } });
    userId = u.id;
  }, 60_000);
  afterAll(() => {
    keys?.__setKeys(undefined);
  });

  const make = (platform: string, platformUserId: string, token: string, avatar: string | null, status = "connected") =>
    db.socialAccount.create({ data: { userId, platform, platformUserId, username: platformUserId, accessToken: encrypt(token), avatar, status } });

  test("expired and expiring Meta links get new ones; the rest are left alone; a firm no on a dead link clears it", async () => {
    const igOld = await make("instagram", "ig-old", "tok-ig", link(past, "ig-old"));
    const fbSoon = await make("facebook", "1029", "tok-fb", link(soon, "fb-soon"));
    const thLater = await make("threads", "th-later", "tok-th", link(later, "th-later"));
    const igOff = await make("instagram", "ig-off", "tok-off", link(past, "ig-off"), "needs_reconnect");
    const yt = await make("youtube", "yt-1", "tok-yt", link(past, "yt"));
    const igDead = await make("instagram", "ig-dead", "tok-dead", link(past, "ig-dead"));
    const igDown = await make("instagram", "ig-down", "tok-down", link(past, "ig-down"));
    const igSoonDead = await make("instagram", "ig-soon-dead", "tok-dead", link(soon, "ig-soon-dead"));
    const urls = stubFetch((url) => {
      if (url.includes("access_token=tok-dead")) return graphError(400, 190);
      if (url.includes("access_token=tok-down")) return new Response("busy", { status: 503 });
      if (url.includes("graph.facebook.com") && url.includes("/1029?") && url.includes("access_token=tok-fb")) return ok({ id: "1029", picture: { data: { url: fresh("fb-new") } } });
      if (url.includes("graph.instagram.com") && url.includes("access_token=tok-ig")) return ok({ user_id: "ig-old", profile_picture_url: fresh("ig-new") });
      return new Response("unexpected", { status: 418 });
    });
    const r = await av.refreshAvatars(now);
    expect(r).toEqual({ due: 5, updated: 2, cleared: 1, failed: 2 });
    const get = async (id: string) => (await db.socialAccount.findUnique({ where: { id } }))!.avatar;
    expect(await get(igOld.id)).toBe(fresh("ig-new"));
    expect(await get(fbSoon.id)).toBe(fresh("fb-new"));
    expect(await get(thLater.id)).toBe(link(later, "th-later"));
    expect(await get(igOff.id)).toBe(link(past, "ig-off"));
    expect(await get(yt.id)).toBe(link(past, "yt"));
    expect(await get(igDead.id)).toBeNull();
    // Down for now: the dead link stays and is tried again later. Not expired yet: kept even after a firm no.
    expect(await get(igDown.id)).toBe(link(past, "ig-down"));
    expect(await get(igSoonDead.id)).toBe(link(soon, "ig-soon-dead"));
    expect(urls.some((u) => u.includes("tok-off") || u.includes("tok-yt") || u.includes("tok-th"))).toBe(false);

    // Each account is tried at most once an hour.
    const n = urls.length;
    expect(await av.refreshAvatars(now)).toEqual({ due: 0, updated: 0, cleared: 0, failed: 0 });
    expect(urls.length).toBe(n);
    const r2 = await av.refreshAvatars(new Date(now.getTime() + 2 * 3_600_000));
    expect(r2.due).toBe(2);
    expect(r2.failed).toBe(2);
  });

  test("a reconnect that stored a newer link while the read was running keeps it", async () => {
    av.__forgetAvatarTries();
    const a = await make("instagram", "ig-race", "tok-race", link(past, "ig-race"));
    globalThis.fetch = (async () => {
      await db.socialAccount.update({ where: { id: a.id }, data: { avatar: "https://cdn.example.test/reconnected.jpg" } });
      return ok({ user_id: "ig-race", profile_picture_url: fresh("race-new") });
    }) as unknown as typeof fetch;
    await av.refreshAvatars(now);
    expect((await db.socialAccount.findUnique({ where: { id: a.id } }))!.avatar).toBe("https://cdn.example.test/reconnected.jpg");
  });
});

describe("R1573 wiring", () => {
  test("the sweep runs it on the housekeeping slot, never fatal, and reports it", () => {
    const s = src("app/api/cron/sweep/route.ts");
    expect(s).toContain('const avatars = plan.housekeeping ? await import("@/lib/social/avatars").then((m) => m.refreshAvatars(now)).catch((e) => (console.error("[sweep] avatars", e), null)) : null;');
    expect(s).toContain("cleaned, thumbs, avatars, files,"); // beside thumbs, so the field runs older tests pin stay as they were
  });
  test("profile is an optional publisher method, implemented by the three Meta publishers", () => {
    expect(src("lib/social/types.ts")).toContain("profile?(account: AccountContext): Promise<{ avatar: string | null }>;");
    for (const f of ["instagram", "facebook", "threads"]) expect(src(`lib/social/${f}.ts`)).toContain("async profile(account: AccountContext) {");
  });
  test("the avatar falls back when its picture failed before hydration, and loads eagerly so that check is sound", () => {
    const a = src("components/settings/AccountAvatar.tsx");
    expect(a).toContain("if (src && el?.complete && el.naturalWidth === 0) setBroken(src);");
    expect(a).toContain("ref={img}");
    expect(a).toContain("onError={() => setBroken(src)}");
    expect(a).not.toContain('loading="lazy"');
  });
});
