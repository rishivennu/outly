/**
 * R1373: the media library (/content/library) and the "Shared media library" perk. The owner has the library on
 * every plan; team members, uploader names, "Only my uploads" and filing a file under a workspace need the perk.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { MEDIA_KINDS, MEDIA_PAGE, MEDIA_Q_MAX, fileLength, fileLine, fileSize, fileVisible, isMediaKind, libraryScope, useInPostHref, usesLine } from "../lib/media/library-core";
import { WSP_COOKIE } from "../lib/workspaces-core";

type Jar = Map<string, { value: string; opts: Record<string, unknown> }>;
const jar: Jar = ((globalThis as { __testCookieJar?: Jar }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string | { name: string }) => jar.delete(typeof k === "object" ? k.name : k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let auth: typeof import("../lib/auth");
let lib: typeof import("../lib/media/library");
let libraryRoute: typeof import("../app/api/library/route");
let fileRoute: typeof import("../app/api/library/[id]/route");
let brandRoute: typeof import("../app/api/settings/brand/route");
let reach: typeof import("../lib/media/reach");
let mediaRoute: typeof import("../app/api/media/[id]/route");
let restoreRoute: typeof import("../app/api/media/[id]/restore/route");
let thumbRoute: typeof import("../app/api/media/[id]/thumbnail/route");
let WS_COOKIE = "";

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  auth = await import("../lib/auth");
  lib = await import("../lib/media/library");
  libraryRoute = await import("../app/api/library/route");
  fileRoute = await import("../app/api/library/[id]/route");
  brandRoute = await import("../app/api/settings/brand/route");
  reach = await import("../lib/media/reach");
  mediaRoute = await import("../app/api/media/[id]/route");
  restoreRoute = await import("../app/api/media/[id]/restore/route");
  thumbRoute = await import("../app/api/media/[id]/thumbnail/route");
  ({ WS_COOKIE } = await import("../lib/team/roles"));
}, 60_000);
beforeEach(() => jar.clear());
afterAll(() => jar.clear());

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const DAY = 864e5;
const WITH = JSON.stringify(["workspaces", "shared-library"]);
const WITHOUT = JSON.stringify(["weekly-digest"]);
let n = 0;
const tag = () => `${++n}-${Date.now()}`;

async function person(name = "Person") {
  return db.user.create({ data: { name: `${name} ${++n}`, email: `r1373l-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
}
async function ownerOn(perks: string, planName = "Test Studio") {
  const u = await person("Owner");
  const plan = await db.plan.create({ data: { slug: `t1373l-${tag()}`, name: planName, priceMinor: 100, state: "hidden", perks } });
  await db.subscription.create({ data: { userId: u.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  return u;
}
async function account(userId: string, platform = "instagram") {
  return db.socialAccount.create({ data: { userId, platform, platformUserId: `${platform}-${tag()}`, username: `acct${n}`, accessToken: encrypt("tok"), status: "connected" } });
}
async function space(ownerId: string, key: string, name: string, accountIds: string[]) {
  return db.brandProfile.create({ data: { ownerId, scopeKey: key, name, objective: "sales", accountIds: JSON.stringify(accountIds) } });
}
async function seat(ownerId: string, member: { id: string; email: string }, role: "editor" | "manager", accountIds: string[] | null) {
  return db.teamMember.create({ data: { ownerId, userId: member.id, email: member.email, role, status: "active", tokenHash: `r1373l-${tag()}`, accountIds: accountIds ? JSON.stringify(accountIds) : null } });
}
let clock = Date.UTC(2026, 10, 1);
/** One library file. Each is a minute newer than the last, so "newest first" is the order they were made in, reversed. */
async function file(userId: string, name: string, o: { by?: string | null; ws?: string | null; mime?: string; status?: string; deletedAt?: Date | null; key?: string; size?: number; duration?: number | null } = {}) {
  clock += 60_000;
  return db.media.create({
    data: {
      userId,
      originalFilename: name,
      storageKey: o.key ?? `r1373l/${tag()}`,
      mimeType: o.mime ?? "video/mp4",
      size: o.size ?? 2048,
      duration: o.duration === undefined ? 12 : o.duration,
      status: o.status ?? "ready",
      deletedAt: o.deletedAt ?? null,
      uploadedById: o.by ?? null,
      workspaceKey: o.ws ?? null,
      createdAt: new Date(clock),
    },
  });
}
type Who = { id: string; name: string; actor: { id: string; name: string } | null; scope: string[] | null; baseScope?: string[] | null; ws?: { key: string; name: string } | null };
const asOwner = (u: { id: string; name: string }, ws: Who["ws"] = null): Who => ({ id: u.id, name: u.name, actor: null, scope: null, baseScope: null, ws });
const asMember = (owner: { id: string; name: string }, m: { id: string; name: string }, base: string[] | null, ws: Who["ws"] = null): Who => ({ id: owner.id, name: owner.name, actor: { id: m.id, name: m.name }, scope: base, baseScope: base, ws });
const names = (v: { files: { name: string }[] }) => v.files.map((f) => f.name);
const refused = (p: Promise<unknown>) => p.then(() => null, (e: { status: number; code?: string; message: string }) => ({ status: e.status, code: e.code, message: e.message }));

async function signIn(u: { id: string }, inTeamOf?: string) {
  jar.clear();
  await auth.createSession(u.id, { silent: true });
  if (inTeamOf) cookieApi.set(WS_COOKIE, inTeamOf);
}
const H = { "content-type": "application/json", origin: "http://localhost", host: "localhost" };
const ctx = { params: {} } as never;
const getLibrary = (query = "") => libraryRoute.GET(new NextRequest(`http://localhost/api/library${query}`, { headers: H }), ctx);
const moveFile = (id: string, body: unknown) => fileRoute.PATCH(new NextRequest(`http://localhost/api/library/${id}`, { method: "PATCH", headers: H, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);

describe("R1373 library rules", () => {
  test("page size, kinds and the search length", () => {
    expect(MEDIA_PAGE).toBe(48);
    expect(MEDIA_Q_MAX).toBe(100);
    expect([...MEDIA_KINDS]).toEqual(["all", "video", "image", "document"]);
    expect(["all", "video", "image"].every(isMediaKind)).toBe(true);
    for (const bad of ["audio", "", null, undefined, 3]) expect(isMediaKind(bad)).toBe(false);
  });

  test("what a person's library lists", () => {
    // The owner, or a member with every account, outside a workspace: everything.
    expect(libraryScope({ active: null, visible: null, me: "u" })).toEqual({});
    // Inside a workspace: its files and the ones shared with every workspace.
    expect(libraryScope({ active: "acme", visible: null, me: "u" })).toEqual({ OR: [{ workspaceKey: "acme" }, { workspaceKey: null }] });
    expect(libraryScope({ active: "acme", visible: ["acme", "beta"], me: "u" })).toEqual({ OR: [{ workspaceKey: "acme" }, { workspaceKey: null }] });
    // A limited member outside a workspace: shared files, their workspaces' files, and their own uploads.
    expect(libraryScope({ active: null, visible: ["acme"], me: "u" })).toEqual({ OR: [{ workspaceKey: null }, { workspaceKey: { in: ["acme"] } }, { uploadedById: "u" }] });
    expect(libraryScope({ active: null, visible: [], me: "u" })).toEqual({ OR: [{ workspaceKey: null }, { uploadedById: "u" }] });
  });

  test("the rule for one file agrees with the list filter", () => {
    const shared = { workspaceKey: null, uploadedById: "o" };
    const acme = { workspaceKey: "acme", uploadedById: "o" };
    const beta = { workspaceKey: "beta", uploadedById: "o" };
    const mineInBeta = { workspaceKey: "beta", uploadedById: "u" };
    const owner = { active: null, visible: null, me: "o" };
    expect([shared, acme, beta].every((f) => fileVisible(f, owner))).toBe(true);
    const inAcme = { active: "acme", visible: null, me: "o" };
    expect([fileVisible(shared, inAcme), fileVisible(acme, inAcme), fileVisible(beta, inAcme)]).toEqual([true, true, false]);
    const limited = { active: null, visible: ["acme"], me: "u" };
    expect([fileVisible(shared, limited), fileVisible(acme, limited), fileVisible(beta, limited), fileVisible(mineInBeta, limited)]).toEqual([true, true, false, true]);
    // Inside a workspace the person's own upload elsewhere is not listed either: the view is that workspace.
    expect(fileVisible(mineInBeta, { active: "acme", visible: ["acme"], me: "u" })).toBe(false);
  });

  test("sizes and lengths read plainly", () => {
    expect(fileSize(0)).toBe("0 KB");
    expect(fileSize(-5)).toBe("0 KB");
    expect(fileSize(Number.NaN)).toBe("0 KB");
    expect(fileSize(300)).toBe("1 KB");
    expect(fileSize(1024 * 512)).toBe("512 KB");
    expect(fileSize(1024 * 1024 * 3.25)).toBe("3.3 MB");
    expect(fileSize(1024 * 1024 * 1024 * 2.5)).toBe("2.50 GB");
    expect(fileLength(42)).toBe("0:42");
    expect(fileLength(725)).toBe("12:05");
    expect(fileLength(3729)).toBe("1:02:09");
    expect(fileLength(59.6)).toBe("1:00");
    for (const none of [null, undefined, 0, -3, Number.NaN]) expect(fileLength(none)).toBe("");
  });

  test("the line under a file, how often it is used, and where 'Use in a post' goes", () => {
    expect(fileLine({ kind: "video", bytes: 1024 * 1024 * 12.4, duration: 42 })).toBe("Video \u00b7 0:42 \u00b7 12.4 MB");
    expect(fileLine({ kind: "image", bytes: 1024 * 300, duration: null })).toBe("Photo \u00b7 300 KB");
    expect(usesLine(0)).toBe("Not used yet");
    expect(usesLine(1)).toBe("Used in 1 post");
    expect(usesLine(3)).toBe("Used in 3 posts");
    expect(useInPostHref({ id: "abc", kind: "video" })).toBe("/create?media=abc");
    expect(useInPostHref({ id: "a b", kind: "image" })).toBe("/create?format=photo&media=a%20b");
  });
});

describe("R1373 the Media columns", () => {
  test("both schema files carry who uploaded a file and the workspace it is filed under", () => {
    for (const f of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const model = read(f).match(/model Media \{[\s\S]*?\n\}/)![0];
      expect([f, /\n\s+uploadedById\s+String\?/.test(model)]).toEqual([f, true]);
      expect([f, /\n\s+workspaceKey\s+String\?/.test(model)]).toEqual([f, true]);
      expect([f, model.includes("@@index([userId, workspaceKey])")]).toEqual([f, true]);
    }
  });

  test("every way a file is made records its origin", () => {
    // R1433: the stream, photo and direct uploads share lib/media/upload-server.ts (the studio routes and /api/v1 call it).
    for (const f of ["app/api/media/route.ts", "app/api/media/image/route.ts", "app/api/media/direct/route.ts"]) expect([f, read(f).includes('from "@/lib/media/upload-server";')]).toEqual([f, true]);
    const up = read("lib/media/upload-server.ts");
    expect(up).toContain('import { fileOrigin } from "../workspaces-core";');
    expect(up.match(/media\.create\(\{ data: \{[^\n]*\.\.\.fileOrigin\(user\) \} \}\)/g)?.length).toBe(4);
    // A rendered clip is filed where the video it was cut from is.
    expect(read("lib/clipper/render.ts")).toContain("uploadedById: src.uploadedById, workspaceKey: src.workspaceKey");
  });
});

describe("R1373 mediaLibrary", () => {
  test("the owner gets every finished file on any plan, newest first, never another studio's", async () => {
    const o = await ownerOn(WITHOUT, "Test Basic");
    const other = await ownerOn(WITH);
    const m = await person("Member");
    await file(o.id, "first.mp4", { by: o.id });
    await file(o.id, "second.mp4", { by: m.id, ws: "acme" });
    await file(o.id, "photo.jpg", { mime: "image/jpeg", duration: null });
    await file(o.id, "in-trash.mp4", { deletedAt: new Date() });
    await file(o.id, "failed.mp4", { status: "failed" });
    await file(o.id, "uploading.mp4", { status: "uploading" });
    await file(o.id, "sample.mp4", { key: `sample/${tag()}.mp4` });
    await file(other.id, "theirs.mp4");

    const v = await lib.mediaLibrary(asOwner(o));
    expect(names(v)).toEqual(["photo.jpg", "second.mp4", "first.mp4"]);
    expect(v.nextCursor).toBeNull();
    expect([v.shared, v.planName, v.active, v.workspaces]).toEqual([false, "Test Basic", null, []]);
    // Without the shared library there are no uploader names, and a workspace the owner no longer has reads as shared.
    expect(v.files.map((f) => f.uploader)).toEqual([null, null, null]);
    expect(v.files.map((f) => f.workspace)).toEqual([null, null, null]);
    expect(v.files.map((f) => f.kind)).toEqual(["image", "video", "video"]);
    expect(v.files.map((f) => f.mine)).toEqual([false, false, true]);
    expect(v.files[1]).toMatchObject({ bytes: 2048, duration: 12, uses: 0 });
    // "Only my uploads" is a team extra: without it the filter is not applied.
    expect(names(await lib.mediaLibrary(asOwner(o), { mine: true }))).toEqual(["photo.jpg", "second.mp4", "first.mp4"]);
  });

  test("search is by file name without regard to case, and the kind filter splits videos from photos", async () => {
    const o = await ownerOn(WITHOUT);
    await file(o.id, "Holi-Reel.mp4");
    await file(o.id, "holi-poster.png", { mime: "image/png", duration: null });
    await file(o.id, "diwali.mov", { mime: "video/quicktime" });
    const u = asOwner(o);
    expect(names(await lib.mediaLibrary(u, { q: "HOLI" }))).toEqual(["holi-poster.png", "Holi-Reel.mp4"]);
    expect(names(await lib.mediaLibrary(u, { q: "  reel " }))).toEqual(["Holi-Reel.mp4"]);
    expect(names(await lib.mediaLibrary(u, { q: "nothing-like-this" }))).toEqual([]);
    expect(names(await lib.mediaLibrary(u, { kind: "image" }))).toEqual(["holi-poster.png"]);
    expect(names(await lib.mediaLibrary(u, { kind: "video" }))).toEqual(["diwali.mov", "Holi-Reel.mp4"]);
    expect(names(await lib.mediaLibrary(u, { kind: "all", q: "holi" }))).toEqual(["holi-poster.png", "Holi-Reel.mp4"]);
    expect(names(await lib.mediaLibrary(u, { kind: "video", q: "holi" }))).toEqual(["Holi-Reel.mp4"]);
  });

  test("a file counts the posts that use it", async () => {
    const o = await ownerOn(WITHOUT);
    const used = await file(o.id, "used.mp4");
    await file(o.id, "spare.mp4");
    await db.post.create({ data: { userId: o.id, mediaId: used.id, title: "One", story: "A story.", status: "draft", format: "video" } });
    await db.post.create({ data: { userId: o.id, mediaId: used.id, title: "Two", story: "A story.", status: "draft", format: "video" } });
    const v = await lib.mediaLibrary(asOwner(o));
    expect(v.files.map((f) => [f.name, f.uses])).toEqual([["spare.mp4", 0], ["used.mp4", 2]]);
  });

  test("with the shared library: uploader names, 'Only my uploads', and the workspaces to file under", async () => {
    const o = await ownerOn(WITH);
    const m = await person("Member");
    const a1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await file(o.id, "by-owner.mp4", { by: o.id });
    await file(o.id, "by-member.mp4", { by: m.id, ws: "acme" });
    await file(o.id, "older.mp4"); // from before R1373: nobody recorded
    await file(o.id, "lost.mp4", { by: o.id, ws: "removed-workspace" });

    const v = await lib.mediaLibrary(asOwner(o));
    expect([v.shared, v.planName]).toEqual([true, "Test Studio"]);
    expect(v.workspaces).toEqual([{ key: "acme", name: "Acme" }]);
    expect(v.files.map((f) => [f.name, f.uploader, f.mine, f.workspace])).toEqual([
      ["lost.mp4", o.name, true, null],
      ["older.mp4", null, false, null],
      ["by-member.mp4", m.name, false, "acme"],
      ["by-owner.mp4", o.name, true, null],
    ]);
    expect(names(await lib.mediaLibrary(asOwner(o), { mine: true }))).toEqual(["lost.mp4", "by-owner.mp4"]);
    expect(names(await lib.mediaLibrary(asMember(o, m, null), { mine: true }))).toEqual(["by-member.mp4"]);
  });

  test("inside a workspace: its files and the shared ones, not another workspace's", async () => {
    const o = await ownerOn(WITH);
    const a1 = await account(o.id);
    const b1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await space(o.id, "beta", "Beta", [b1.id]);
    await file(o.id, "shared.mp4");
    await file(o.id, "acme.mp4", { ws: "acme" });
    await file(o.id, "beta.mp4", { ws: "beta" });
    const v = await lib.mediaLibrary(asOwner(o, { key: "acme", name: "Acme" }));
    expect(names(v)).toEqual(["acme.mp4", "shared.mp4"]);
    expect(v.active).toEqual({ key: "acme", name: "Acme" });
    expect(names(await lib.mediaLibrary(asOwner(o)))).toEqual(["beta.mp4", "acme.mp4", "shared.mp4"]);
  });

  test("a limited member: shared files, their workspaces' files and their own uploads", async () => {
    const o = await ownerOn(WITH);
    const a1 = await account(o.id);
    const b1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await space(o.id, "beta", "Beta", [b1.id]);
    const m = await person("Member");
    await file(o.id, "shared.mp4", { by: o.id });
    await file(o.id, "acme.mp4", { by: o.id, ws: "acme" });
    await file(o.id, "beta.mp4", { by: o.id, ws: "beta" });
    await file(o.id, "my-beta.mp4", { by: m.id, ws: "beta" });
    const v = await lib.mediaLibrary(asMember(o, m, [a1.id]));
    expect(names(v)).toEqual(["my-beta.mp4", "acme.mp4", "shared.mp4"]);
    // They can only file under the workspace they can see, and beta reads as shared for them.
    expect(v.workspaces).toEqual([{ key: "acme", name: "Acme" }]);
    expect(v.files[0]).toMatchObject({ name: "my-beta.mp4", workspace: null, mine: true, uploader: m.name });
  });

  test("a team member needs the shared library on the owner's plan; the owner never does", async () => {
    const o = await ownerOn(WITHOUT, "Test Basic");
    const m = await person("Member");
    await file(o.id, "a.mp4");
    expect(await refused(lib.mediaLibrary(asMember(o, m, null)))).toEqual({ status: 402, code: "PLAN_LIMIT", message: "Shared media library isn't part of Test Basic. Upgrade in Billing to turn it on." });
    expect(names(await lib.mediaLibrary(asOwner(o)))).toEqual(["a.mp4"]);
  });

  test("more than one page: 48 files, then the rest", async () => {
    const o = await ownerOn(WITHOUT);
    for (let i = 0; i < MEDIA_PAGE + 2; i++) await file(o.id, `clip-${String(i).padStart(2, "0")}.mp4`);
    const first = await lib.mediaLibrary(asOwner(o));
    expect(first.files).toHaveLength(MEDIA_PAGE);
    expect(first.files[0]!.name).toBe("clip-49.mp4");
    expect(first.nextCursor).toBe(first.files[MEDIA_PAGE - 1]!.id);
    const rest = await lib.mediaLibrary(asOwner(o), { cursor: first.nextCursor });
    expect(names(rest)).toEqual(["clip-01.mp4", "clip-00.mp4"]);
    expect(rest.nextCursor).toBeNull();
  }, 60_000);
});

describe("R1373 filing a file under a workspace", () => {
  test("needs the shared library, even for the owner", async () => {
    const o = await ownerOn(WITHOUT, "Test Basic");
    const a1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    const f = await file(o.id, "a.mp4");
    expect(await refused(lib.fileUnder(asOwner(o), f.id, "acme"))).toMatchObject({ status: 402, code: "PLAN_LIMIT" });
    expect((await db.media.findUnique({ where: { id: f.id } }))!.workspaceKey).toBeNull();
  });

  test("moves it, shares it again, and refuses a workspace or a file that is not this studio's", async () => {
    const o = await ownerOn(WITH);
    const other = await ownerOn(WITH);
    const a1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await space(other.id, "theirs", "Theirs", [(await account(other.id)).id]);
    const f = await file(o.id, "a.mp4");
    const foreign = await file(other.id, "b.mp4");
    const trashed = await file(o.id, "c.mp4", { deletedAt: new Date() });
    const key = async (id: string) => (await db.media.findUnique({ where: { id } }))!.workspaceKey;

    expect(await lib.fileUnder(asOwner(o), f.id, "acme")).toEqual({ ok: true, id: f.id, workspace: "acme" });
    expect(await key(f.id)).toBe("acme");
    expect(await refused(lib.fileUnder(asOwner(o), f.id, "theirs"))).toMatchObject({ status: 404, code: "NO_WORKSPACE" });
    expect(await refused(lib.fileUnder(asOwner(o), f.id, "no-such"))).toMatchObject({ status: 404, code: "NO_WORKSPACE" });
    expect(await key(f.id)).toBe("acme");
    expect(await refused(lib.fileUnder(asOwner(o), foreign.id, "acme"))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await refused(lib.fileUnder(asOwner(o), trashed.id, "acme"))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await key(foreign.id)).toBeNull();
    expect(await lib.fileUnder(asOwner(o), f.id, null)).toEqual({ ok: true, id: f.id, workspace: null });
    expect(await key(f.id)).toBeNull();
  });

  test("a limited member can't move a file they can't see, or file one under a workspace they can't see", async () => {
    const o = await ownerOn(WITH);
    const a1 = await account(o.id);
    const b1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await space(o.id, "beta", "Beta", [b1.id]);
    const m = await person("Member");
    const shared = await file(o.id, "shared.mp4");
    const beta = await file(o.id, "beta.mp4", { by: o.id, ws: "beta" });
    const who = asMember(o, m, [a1.id]);
    expect(await refused(lib.fileUnder(who, beta.id, "acme"))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await refused(lib.fileUnder(who, shared.id, "beta"))).toMatchObject({ status: 404, code: "NO_WORKSPACE" });
    expect(await lib.fileUnder(who, shared.id, "acme")).toMatchObject({ ok: true, workspace: "acme" });
    expect((await db.media.findUnique({ where: { id: beta.id } }))!.workspaceKey).toBe("beta");
  });

  test("removing a workspace leaves its files in the library, shared with every workspace", async () => {
    const o = await ownerOn(WITH);
    const other = await ownerOn(WITH);
    const a1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    const mine = await file(o.id, "a.mp4", { ws: "acme" });
    const kept = await file(o.id, "b.mp4", { ws: "beta" });
    const theirs = await file(other.id, "c.mp4", { ws: "acme" });
    expect(await lib.releaseWorkspaceFiles(o.id, "")).toBe(0);

    await signIn(o);
    const res = await brandRoute.DELETE(new NextRequest("http://localhost/api/settings/brand?scope=acme", { method: "DELETE", headers: H }), ctx);
    expect(res.status).toBe(200);
    const key = async (id: string) => (await db.media.findUnique({ where: { id } }))!.workspaceKey;
    expect([await key(mine.id), await key(kept.id), await key(theirs.id)]).toEqual([null, "beta", "acme"]);
    expect(await db.brandProfile.count({ where: { ownerId: o.id, scopeKey: "acme" } })).toBe(0);
    expect(read("app/api/settings/brand/route.ts")).toContain("await releaseWorkspaceFiles(user.id, scope).catch(");
  });
});

describe("R1373 /api/library", () => {
  test("the owner reads the list; filters come from the query; nothing is cached", async () => {
    const o = await ownerOn(WITH);
    await file(o.id, "reel.mp4", { by: o.id });
    await file(o.id, "poster.png", { mime: "image/png", duration: null });
    await signIn(o);
    const res = await getLibrary();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.files.map((f: { name: string }) => f.name)).toEqual(["poster.png", "reel.mp4"]);
    expect(body).toMatchObject({ shared: true, planName: "Test Studio", active: null, nextCursor: null });
    const only = async (query: string) => (await (await getLibrary(query)).json()).files.map((f: { name: string }) => f.name);
    expect(await only("?kind=image")).toEqual(["poster.png"]);
    expect(await only("?kind=video&q=REEL")).toEqual(["reel.mp4"]);
    expect(await only("?kind=nonsense")).toEqual(["poster.png", "reel.mp4"]);
    expect(await only("?mine=1")).toEqual(["reel.mp4"]);
  });

  test("the list follows the workspace the studio is switched into", async () => {
    const o = await ownerOn(WITH);
    const a1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await space(o.id, "beta", "Beta", [(await account(o.id)).id]);
    await file(o.id, "shared.mp4");
    await file(o.id, "acme.mp4", { ws: "acme" });
    await file(o.id, "beta.mp4", { ws: "beta" });
    await signIn(o);
    cookieApi.set(WSP_COOKIE, "acme");
    const body = await (await getLibrary()).json();
    expect(body.files.map((f: { name: string }) => f.name)).toEqual(["acme.mp4", "shared.mp4"]);
    expect(body.active).toEqual({ key: "acme", name: "Acme" });
  });

  test("a team member: 402 without the perk, the list with it; signed out is a 401", async () => {
    const plain = await ownerOn(WITHOUT, "Test Basic");
    const m = await person("Editor");
    await seat(plain.id, m, "editor", null);
    await file(plain.id, "a.mp4");
    await signIn(m, plain.id);
    const no = await getLibrary();
    expect(no.status).toBe(402);
    expect(await no.json()).toMatchObject({ code: "PLAN_LIMIT", upgrade: "/billing" });

    const o = await ownerOn(WITH);
    await seat(o.id, m, "editor", null);
    await file(o.id, "b.mp4");
    await signIn(m, o.id);
    const yes = await getLibrary();
    expect(yes.status).toBe(200);
    expect((await yes.json()).files.map((f: { name: string }) => f.name)).toEqual(["b.mp4"]);

    jar.clear();
    expect((await getLibrary()).status).toBe(401);
    expect((await moveFile("abc", { workspace: null })).status).toBe(401);
  });

  test("PATCH files one file under a workspace; an empty name is a 400", async () => {
    const o = await ownerOn(WITH);
    const a1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    const f = await file(o.id, "a.mp4");
    await signIn(o);
    const res = await moveFile(f.id, { workspace: "acme" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: f.id, workspace: "acme" });
    expect((await db.media.findUnique({ where: { id: f.id } }))!.workspaceKey).toBe("acme");
    expect((await moveFile(f.id, { workspace: "" })).status).toBe(400);
    expect((await moveFile(f.id, {})).status).toBe(400);
    expect((await moveFile(f.id, { workspace: "gone" })).status).toBe(404);
    expect((await moveFile("no-such-file", { workspace: "acme" })).status).toBe(404);
    expect((await moveFile(f.id, { workspace: null })).status).toBe(200);
    expect((await db.media.findUnique({ where: { id: f.id } }))!.workspaceKey).toBeNull();
  });
});

describe("R1373 the library on screen", () => {
  test("the page reads the first files on the server and shows a member without the plan why", () => {
    const page = read("app/(studio)/content/library/page.tsx");
    expect(page).toContain('export const metadata = { title: "Media library" };');
    expect(page).toContain("view = await mediaLibrary(user);");
    expect(page).toContain("if (e instanceof HttpError && e.status === 402) blocked = e.message;");
    expect(page).toContain("<MediaLibrary initial={view} blocked={blocked} />");
    const ui = read("components/content/MediaLibrary.tsx");
    for (const s of ["Not on this plan yet.", "data-library-grid", "data-file={f.id}", "data-library-workspace", 'id="lib-q"', 'aria-label="Kind of file"', "Only my uploads", "Use in a post", "Load more", "aria-label={`Move ${f.name} to Trash`}"]) expect([s, ui.includes(s)]).toEqual([s, true]);
    // The extras that need the perk are only drawn when the plan has it.
    expect(ui).toContain("view.shared");
  });

  test("the library is reachable from Content, the command palette and Create", () => {
    // R1497: the Content tabs under each Content heading replaced the small link under the Content header.
    expect(read("components/content/ContentLibrary.tsx")).toContain("<ContentHeader ");
    expect(read("lib/content-tabs.ts")).toContain('{ id: "library", label: "Media Library", href: "/content/library" }');
    expect(read("components/shell/CommandPalette.tsx")).toContain('{ id: "media-library", group: "Go to", label: "Media library", keywords: "files uploads videos photos reuse shared", href: "/content/library" }');
    expect(read("components/create/CreateWorkspace.tsx")).toContain('<Link href="/content/library" data-library-pick');
  });

  test("/create?media= starts a post from a finished file of this studio, without a second upload", () => {
    const page = read("app/(studio)/create/page.tsx");
    expect(page).toContain("if (!post && !searchParams.post && !searchParams.local && searchParams.media) {");
    expect(page).toContain('db.media.findFirst({ where: { id: searchParams.media.slice(0, 40), userId: user.id, deletedAt: null, status: { notIn: ["failed", "uploading"] } } })');
    // Only a file this person's library lists right now: not another workspace's, not one a limited member can't see.
    expect(page).toContain("if (m && (await inLibraryView(user, m))) fromLibrary = await mediaView(m);");
    // A photo opens the photo composer; a video the video composer.
    expect(page).toContain('fromLibrary?.kind === "image" ? "photo" : null');
    expect(page).toContain("initialMedia={first}");
    expect(page).toContain('libraryMedia={fromLibrary?.kind === "video" && !searchParams.clip ? fromLibrary : null}');
    const video = read("components/create/CreateWorkspace.tsx");
    expect(video).toContain("if (!libraryMedia || initialPost) return;");
    expect(video).toContain("setMedia(libraryMedia);");
    const photo = read("components/create/FormatComposer.tsx");
    expect(photo).toContain("initialMedia ? [fromMedia(initialMedia)] : []");
  });
});

/* The library decides what is listed. This is the lock on one file asked for by its id (lib/media/reach.ts). */
describe("R1373 the lock on one file", () => {
  /** Two workspaces, a member limited to Acme's account, a member with every account, and one file of each kind. */
  async function studio(perks = WITH) {
    const o = await ownerOn(perks);
    const a1 = await account(o.id);
    const b1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await space(o.id, "beta", "Beta", [b1.id]);
    const limited = await person("Limited");
    const full = await person("Full");
    await seat(o.id, limited, "editor", [a1.id]);
    await seat(o.id, full, "editor", null);
    return {
      o,
      limited,
      full,
      shared: await file(o.id, "shared.mp4"),
      acme: await file(o.id, "acme.mp4", { by: o.id, ws: "acme" }),
      beta: await file(o.id, "beta.mp4", { by: o.id, ws: "beta" }),
      own: await file(o.id, "own.mp4", { by: limited.id, ws: "beta" }),
    };
  }
  const at = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
  const req = (path: string, method = "GET", body?: unknown) => new NextRequest(`http://localhost/api/media/${path}`, { method, headers: H, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const row = (id: string) => db.media.findUnique({ where: { id } });

  test("the owner, a member with every account and a job reach every file; a limited member reaches their own part", async () => {
    const s = await studio();
    const all = [s.shared, s.acme, s.beta, s.own];
    const reached = async () => (await reach.reachableMedia(s.o.id, all)).map((f) => f.originalFilename);
    const every = ["shared.mp4", "acme.mp4", "beta.mp4", "own.mp4"];
    jar.clear(); // nobody signed in: a background job
    expect(await reached()).toEqual(every);
    await signIn(s.o);
    expect(await reached()).toEqual(every);
    // The workspace someone is in is a view, not a permission: the owner inside Acme still opens a Beta file by id.
    cookieApi.set(WSP_COOKIE, "acme");
    expect(await reached()).toEqual(every);
    await signIn(s.full, s.o.id);
    expect(await reached()).toEqual(every);
    await signIn(s.limited, s.o.id);
    expect(await reached()).toEqual(["shared.mp4", "acme.mp4", "own.mp4"]);
    expect(await reach.canReachMedia(s.o.id, s.beta)).toBe(false);
    expect(await reach.canReachMedia(s.o.id, s.own)).toBe(true);
    // Inside their own workspace nothing widens.
    cookieApi.set(WSP_COOKIE, "acme");
    expect(await reached()).toEqual(["shared.mp4", "acme.mp4", "own.mp4"]);
  });

  test("starting a post from a file follows the library view: the workspace someone is in counts there", async () => {
    const s = await studio();
    const view = async (who: Who, f: { workspaceKey: string | null; uploadedById: string | null }) => reach.inLibraryView(who, f);
    const acme = { key: "acme", name: "Acme" };
    // The owner outside a workspace starts from any file; inside Acme, from Acme's files and the unfiled ones.
    expect([await view(asOwner(s.o), s.beta), await view(asOwner(s.o), s.shared)]).toEqual([true, true]);
    expect([await view(asOwner(s.o, acme), s.acme), await view(asOwner(s.o, acme), s.shared), await view(asOwner(s.o, acme), s.beta)]).toEqual([true, true, false]);
    // A member with every account: the same as the owner.
    expect([await view(asMember(s.o, s.full, null), s.beta), await view(asMember(s.o, s.full, null, acme), s.beta)]).toEqual([true, false]);
    // A limited member: their workspaces, the unfiled files and their own uploads; inside Acme, Acme's and the unfiled.
    const a1 = (await db.brandProfile.findFirst({ where: { ownerId: s.o.id, scopeKey: "acme" } }))!.accountIds!;
    const lim = (ws: Who["ws"] = null) => asMember(s.o, s.limited, JSON.parse(a1) as string[], ws);
    expect([await view(lim(), s.acme), await view(lim(), s.shared), await view(lim(), s.own), await view(lim(), s.beta)]).toEqual([true, true, true, false]);
    expect([await view(lim(acme), s.acme), await view(lim(acme), s.own), await view(lim(acme), s.beta)]).toEqual([true, false, false]);
  });

  test("a limited member can't open, change, trash, restore or delete a file of a workspace they are not in", async () => {
    const s = await studio();
    await signIn(s.limited, s.o.id);
    const id = s.beta.id;
    expect((await mediaRoute.GET(req(id), at(id))).status).toBe(404);
    expect((await mediaRoute.PATCH(req(id, "PATCH", { duration: 5 }), at(id))).status).toBe(404);
    expect((await mediaRoute.DELETE(req(id, "DELETE"), at(id))).status).toBe(404);
    // A permanent delete answers like a file that is already gone, and removes nothing.
    const purge = await mediaRoute.DELETE(req(`${id}?purge=1`, "DELETE"), at(id));
    expect(purge.status).toBe(200);
    expect(await purge.json()).toMatchObject({ ok: true, alreadyGone: true, freedBytes: 0, refunded: false });
    const jpeg = new NextRequest(`http://localhost/api/media/${id}/thumbnail`, { method: "PUT", headers: { ...H, "content-type": "image/jpeg" }, body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) });
    expect((await thumbRoute.PUT(jpeg, at(id))).status).toBe(404);
    expect(await row(id)).toMatchObject({ deletedAt: null, duration: 12, thumbnailKey: null, workspaceKey: "beta" });

    // The owner trashed it: the member can't bring it back either.
    await db.media.update({ where: { id }, data: { deletedAt: new Date() } });
    expect((await restoreRoute.POST(req(`${id}/restore`, "POST"), at(id))).status).toBe(404);
    expect((await row(id))!.deletedAt).not.toBeNull();

    // What they may reach works as before: a shared file, a file of their workspace, and their own upload.
    expect((await mediaRoute.GET(req(s.shared.id), at(s.shared.id))).status).toBe(200);
    expect((await mediaRoute.GET(req(s.acme.id), at(s.acme.id))).status).toBe(200);
    const trashed = await mediaRoute.DELETE(req(s.own.id, "DELETE"), at(s.own.id));
    expect(trashed.status).toBe(200);
    expect(await trashed.json()).toMatchObject({ ok: true, status: "trash" });
    expect((await restoreRoute.POST(req(`${s.own.id}/restore`, "POST"), at(s.own.id))).status).toBe(200);

    // The owner, and a member with every account, reach the Beta file.
    await signIn(s.o);
    expect((await restoreRoute.POST(req(`${id}/restore`, "POST"), at(id))).status).toBe(200);
    expect((await mediaRoute.GET(req(id), at(id))).status).toBe(200);
    await signIn(s.full, s.o.id);
    expect((await mediaRoute.GET(req(id), at(id))).status).toBe(200);
  });

  test("the lock does not depend on the plan: a file filed before a downgrade stays locked, an unfiled one opens as before", async () => {
    const s = await studio(WITHOUT);
    await signIn(s.limited, s.o.id);
    expect((await mediaRoute.GET(req(s.beta.id), at(s.beta.id))).status).toBe(404);
    expect((await mediaRoute.DELETE(req(s.beta.id, "DELETE"), at(s.beta.id))).status).toBe(404);
    expect((await mediaRoute.GET(req(s.shared.id), at(s.shared.id))).status).toBe(200);
    // Another studio's file is a 404 for everyone, as it always was.
    const other = await ownerOn(WITH);
    const theirs = await file(other.id, "theirs.mp4");
    expect((await mediaRoute.GET(req(theirs.id), at(theirs.id))).status).toBe(404);
    await signIn(s.o);
    expect((await mediaRoute.GET(req(theirs.id), at(theirs.id))).status).toBe(404);
  });

  test("every way a file is asked for by id goes through the lock", () => {
    expect(read("lib/services.ts")).toContain("if (!m || !(await canReachMedia(userId, m))) throw new HttpError(404, \"We couldn't find that video.\");");
    expect(read("lib/storage/lifecycle.ts")).toContain('if (m?.workspaceKey && !(await (await import("../media/reach")).canReachMedia(userId, m))) return null;');
    expect(read("lib/posts/compose.ts")).toContain("const owned = await reachableMedia(user.id, await db.media.findMany("); // R1424: the draft save moved out of the posts route
    expect(read("app/api/ai/photo-caption/route.ts")).toContain("const rows = await reachableMedia(user.id, await db.media.findMany(");
    // An unfiled file costs nothing: no cookie read, no query.
    expect(read("lib/media/reach.ts")).toContain("if (!files.some((f) => f.workspaceKey)) return [...files];");
  });

  test("a new workspace starts with no files, even when its key was used before", async () => {
    const o = await ownerOn(WITH);
    const acc = await account(o.id);
    // Left behind by a workspace that was removed while the release failed.
    const stale = await file(o.id, "old-zeta.mp4", { ws: "zeta-foods" });
    await signIn(o);
    const made = await brandRoute.POST(new NextRequest("http://localhost/api/settings/brand", { method: "POST", headers: H, body: JSON.stringify({ objective: "sales", client: true, name: "Zeta Foods", accountIds: [acc.id] }) }), ctx);
    expect(made.status).toBe(200);
    expect((await made.json()).profile.scopeKey).toBe("zeta-foods");
    expect((await row(stale.id))!.workspaceKey).toBeNull();
  });

  test("Start over on a post made from a library file deletes the draft and keeps the file; a member is told who restores Trash", () => {
    const ws = read("components/create/CreateWorkspace.tsx");
    expect(ws).toContain("const keepsFile = !!libraryMedia && media?.id === libraryMedia.id;");
    expect(ws).toContain('if (id) await api(`/api/posts/${encodeURIComponent(id)}`, { method: "DELETE" });');
    expect(ws).toContain('flashNext("Deleted. The file is still in your media library.");');
    expect(ws).toContain("keepsMedia={keepsFile}");
    const dialog = read("components/create/StartOverDialog.tsx");
    expect(dialog).toContain("This will delete the selected draft. The file you picked stays in your media library. The action cannot be undone.");
    expect(dialog).toContain("const note = keepsMedia ? null : deleteNote(quota);");
    expect(read("components/content/MediaLibrary.tsx")).toContain("The studio owner can restore it from Settings, Storage within 30 days.");
  });
});

/* Second review: the places that hand out files without being asked for one by id. */
describe("R1373 the lock on lists and side doors", () => {
  /** Two workspaces and a manager limited to Acme's account. `own` is that member's upload, filed under Beta. */
  async function studio() {
    const o = await ownerOn(WITH);
    const a1 = await account(o.id);
    const b1 = await account(o.id);
    await space(o.id, "acme", "Acme", [a1.id]);
    await space(o.id, "beta", "Beta", [b1.id]);
    const limited = await person("Limited");
    await seat(o.id, limited, "manager", [a1.id]);
    return {
      o,
      a1,
      b1,
      limited,
      shared: await file(o.id, "shared.mp4"),
      acme: await file(o.id, "acme.mp4", { by: o.id, ws: "acme" }),
      beta: await file(o.id, "beta.mp4", { by: o.id, ws: "beta" }),
      own: await file(o.id, "own.mp4", { by: limited.id, ws: "beta" }),
    };
  }
  const draft = (userId: string, mediaId: string, title: string, accountId?: string) =>
    db.post.create({ data: { userId, mediaId, title, story: "A story.", status: "draft", format: "video", ...(accountId ? { targets: { create: [{ platform: "instagram", socialAccountId: accountId }] } } : {}) } });

  test("Settings, Storage lists what the person could open: no file of a workspace they are not in, no draft of an account that is not theirs", async () => {
    const s = await studio();
    await draft(s.o.id, s.acme.id, "Acme draft", s.a1.id);
    await draft(s.o.id, s.beta.id, "Beta draft", s.b1.id);
    await draft(s.o.id, s.shared.id, "Loose draft");
    const { storageFiles } = await import("../lib/storage/manager");
    const list = async () => {
      const v = await storageFiles(s.o.id, "recent");
      return { files: v.files.map((f) => f.name).sort(), drafts: v.drafts.map((d) => d.title).sort(), total: v.totals.files };
    };
    const everything = { files: ["acme.mp4", "beta.mp4", "own.mp4", "shared.mp4"], drafts: ["Acme draft", "Beta draft", "Loose draft"], total: 4 };
    await signIn(s.o);
    expect(await list()).toEqual(everything);
    await signIn(s.limited, s.o.id);
    expect(await list()).toEqual({ files: ["acme.mp4", "own.mp4", "shared.mp4"], drafts: ["Acme draft", "Loose draft"], total: 3 });
    jar.clear(); // nobody signed in: a background job
    expect(await list()).toEqual(everything);
  });

  test("deleting a draft with its media keeps a file of a workspace the person is not in", async () => {
    const s = await studio();
    const { deleteDraftWithMedia } = await import("../lib/storage/lifecycle");
    // The owner put a Beta file on a draft for Acme's account. The member may delete that draft, not the file.
    const p = await draft(s.o.id, s.beta.id, "Mixed", s.a1.id);
    await signIn(s.limited, s.o.id);
    expect(await deleteDraftWithMedia({ id: s.o.id }, p.id)).toMatchObject({ freedBytes: 0, media: { deleted: 0, kept: 1 } });
    expect(await db.post.findUnique({ where: { id: p.id } })).toBeNull();
    expect(await db.media.findUnique({ where: { id: s.beta.id } })).toMatchObject({ deletedAt: null, workspaceKey: "beta" });
    // Their own upload goes with its draft, as before.
    const mine = await draft(s.o.id, s.own.id, "Mine", s.a1.id);
    expect(await deleteDraftWithMedia({ id: s.o.id }, mine.id)).toMatchObject({ media: { deleted: 1, kept: 0 } });
    expect(await db.media.findUnique({ where: { id: s.own.id } })).toBeNull();
    // The owner deleting the same kind of draft takes the file with it.
    const q = await draft(s.o.id, s.beta.id, "Again", s.a1.id);
    await signIn(s.o);
    expect(await deleteDraftWithMedia({ id: s.o.id }, q.id)).toMatchObject({ media: { deleted: 1, kept: 0 } });
    expect(await db.media.findUnique({ where: { id: s.beta.id } })).toBeNull();
  });

  test("the assistant's uploads list gives a limited member no file and no download link from a workspace they are not in", async () => {
    const s = await studio();
    const { uploads } = await import("../lib/pip/tools-content");
    const ask = async (actorId: string | null, scope: string[] | null) => {
      const r = await uploads({ ownerId: s.o.id, actorId, scope, tz: "UTC", now: new Date(), message: "my uploads" }, {} as never, null, null);
      return { names: r.rows.map((x) => String(x.cells.name)).sort(), found: r.found };
    };
    expect(await ask(null, null)).toEqual({ names: ["acme.mp4", "beta.mp4", "own.mp4", "shared.mp4"], found: 4 });
    expect(await ask(s.limited.id, [s.a1.id])).toEqual({ names: ["acme.mp4", "own.mp4", "shared.mp4"], found: 3 });
    // The owner inside Acme asks with Acme's accounts: Acme's files and the shared ones, like the library there.
    expect(await ask(null, [s.a1.id])).toEqual({ names: ["acme.mp4", "shared.mp4"], found: 2 });
    // The rule itself, without a request to read: null scope reaches everything.
    expect((await reach.reachableFor(s.o.id, { scope: null, me: null }, [s.beta])).length).toBe(1);
    expect((await reach.reachableFor(s.o.id, { scope: [s.a1.id], me: s.limited.id }, [s.beta, s.own, s.acme, s.shared])).map((f) => f.originalFilename)).toEqual(["own.mp4", "acme.mp4", "shared.mp4"]);
  });

  test("the clipper: no job from a file out of reach, and a job someone else made from one shows no source file", async () => {
    const s = await studio();
    const clipper = await import("../lib/clipper/jobs");
    const job = await db.clipJob.create({ data: { ownerId: s.o.id, mediaId: s.beta.id, status: "ready", stage: "review", progress: 1, executor: "browser", settings: "{}" } });
    await signIn(s.limited, s.o.id);
    expect((await clipper.jobDetail(s.o.id, job.id)).media).toBeNull();
    expect(await refused(clipper.createJob(s.o.id, { mediaId: s.beta.id }, { id: s.limited.id } as never))).toMatchObject({ status: 404 });
    await signIn(s.o);
    expect((await clipper.jobDetail(s.o.id, job.id)).media).toMatchObject({ id: s.beta.id });
  });

  test("these readers go through the lock", () => {
    const jobs = read("lib/clipper/jobs.ts");
    expect(jobs).toContain(".then((rows) => reachableMedia(ownerId, rows)) : [],");
    expect(jobs).toContain(".then(async (m) => (m && (await canReachMedia(ownerId, m)) ? mediaView(m, { signed: true }) : null)) : null,"); // R1387: the Clipper keeps direct signed links
    expect(jobs).toContain('if (!m || m.deletedAt || !(await canReachMedia(ownerId, m))) throw new HttpError(404, "The rendered file is gone. Render the clip again.", "NO_MEDIA");');
    expect(read("lib/clipper/publish.ts")).toContain('canReachMedia(ownerId, m))) throw new HttpError(404, "The rendered file is gone. Export the clip again.", "NO_MEDIA");');
    expect(read("lib/storage/manager.ts")).toContain("const [media, scope] = await Promise.all([reachableMedia(userId, every), requestScope(userId)]);");
    expect(read("lib/storage/lifecycle.ts")).toContain('const doomed = media.filter((m) => reach.has(m.id) && !elsewhere.has(m.id) && m.status !== "uploading");');
    expect(read("lib/pip/tools-content.ts")).toContain("reachableFor(ctx.ownerId, { scope: ctx.scope, me: ctx.actorId }, all.rows)");
  });
});
