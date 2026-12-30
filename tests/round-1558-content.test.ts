/**
 * R1558: the Content page Posts tab (sort, platform and batch filters, views, card title, bulk actions, live refresh)
 * and the Media Library's "which posts use this file".
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  batchLabel, bulkConfirmCopy, bulkPlan, bulkResultLine, bulkSkip, cardTitle, cardWhen, CARD_MIN, cleanBatchId, defaultSort, fitsTall, isFileTitle, isLibrarySort, isPlatformId,
  LIBRARY_SORTS, prefsKey, readPrefs, runPool, sortPosts, SORT_LABEL,
} from "../components/content/content-view";
import { postHref, usedByMore, USED_BY_MAX } from "../lib/media/library-core";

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

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const post = (o: Partial<Parameters<typeof cardTitle>[0] & { id: string; status: string; scheduledAt: string | null; publishedAt: string | null; createdAt: string; updatedAt: string; archivedAt: string | null }> = {}) => ({
  id: "a",
  title: null,
  hook: null,
  media: null,
  targets: [],
  status: "draft",
  scheduledAt: null,
  publishedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  archivedAt: null,
  ...o,
});

describe("R1558 card title", () => {
  test("own title, then a platform title, then the caption's first line; never the file name while anything better exists", () => {
    expect(cardTitle(post({ title: "Morning run" }))).toBe("Morning run");
    const file = { filename: "IMG_2034.mov" };
    expect(isFileTitle("IMG 2034", "IMG_2034.mov")).toBe(true);
    expect(isFileTitle("IMG_2034.mov", "IMG_2034.mov")).toBe(true);
    expect(isFileTitle("Morning run", "IMG_2034.mov")).toBe(false);
    expect(cardTitle(post({ title: "IMG 2034", media: file, targets: [{ title: "Five tips for a better run", caption: "x", description: null }] }))).toBe("Five tips for a better run");
    expect(cardTitle(post({ title: "IMG 2034", media: file, targets: [{ title: null, caption: "\n  First line here\nsecond", description: null }] }))).toBe("First line here");
    expect(cardTitle(post({ title: "IMG 2034", media: file }))).toBe("IMG 2034");
    expect(cardTitle(post())).toBe("Untitled");
    expect(cardTitle(post({ targets: [{ title: null, caption: "y".repeat(300), description: null }] })).length).toBe(120);
  });
  test("the time a card shows says what it is", () => {
    expect(cardWhen(post({ status: "scheduled", scheduledAt: "2026-12-24T10:00:00.000Z" }))).toEqual({ label: "Scheduled", at: "2026-12-24T10:00:00.000Z" });
    expect(cardWhen(post({ status: "published", publishedAt: "2026-12-02T10:00:00.000Z" }))).toEqual({ label: "Published", at: "2026-12-02T10:00:00.000Z" });
    expect(cardWhen(post({ status: "partial", targets: [{ title: null, caption: null, publishedAt: "2026-12-03T00:00:00.000Z" } as never] }))).toEqual({ label: "Published", at: "2026-12-03T00:00:00.000Z" });
    expect(cardWhen(post()).label).toBe("Edited");
  });
  test("landscape and square media is shown whole", () => {
    expect(fitsTall({ width: 1080, height: 1920 })).toBe(true);
    expect(fitsTall({ width: 1920, height: 1080 })).toBe(false);
    expect(fitsTall({ width: 1080, height: 1080 })).toBe(false);
    expect(fitsTall({ width: null, height: null })).toBe(true);
    expect(fitsTall(null)).toBe(true);
  });
});

describe("R1558 sort, filters and view prefs", () => {
  test("sorts, defaults per tab, and checked params", () => {
    expect(LIBRARY_SORTS.map((s) => SORT_LABEL[s])).toEqual(["Recently updated", "Recently created", "Oldest created", "Upcoming publish time", "Recently published", "Title A-Z"]);
    expect([defaultSort("scheduled"), defaultSort("published"), defaultSort("all"), defaultSort("draft")]).toEqual(["upcoming", "published", "updated", "updated"]);
    expect([isLibrarySort("title"), isLibrarySort("views"), isPlatformId("youtube"), isPlatformId("myspace")]).toEqual([true, false, true, false]);
    expect([cleanBatchId("  b1 "), cleanBatchId(""), cleanBatchId("x".repeat(65))]).toEqual(["b1", null, null]);
    expect(batchLabel({ name: null, at: "2026-12-20T10:00:00.000Z" })).toBe("Batch from 2026-12-20");
  });
  test("a fully loaded library sorts like the server: nulls last, then the id", () => {
    const ps = [
      post({ id: "a", scheduledAt: null, title: "b" }),
      post({ id: "b", scheduledAt: "2026-12-25T00:00:00.000Z", title: null }),
      post({ id: "c", scheduledAt: "2026-12-24T00:00:00.000Z", title: "A" }),
      post({ id: "d", scheduledAt: "2026-12-24T00:00:00.000Z", title: "c" }),
    ];
    expect(sortPosts(ps, "upcoming").map((p) => p.id)).toEqual(["c", "d", "b", "a"]);
    expect(sortPosts(ps, "title").map((p) => p.id)).toEqual(["c", "a", "d", "b"]);
    expect(sortPosts(ps, "updated").map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
  });
  test("view and density are read back safely", () => {
    expect(readPrefs('{"view":"list","density":"compact"}')).toEqual({ view: "list", density: "compact" });
    expect(readPrefs('{"view":"wall"}')).toEqual({ view: "gallery", density: "standard" });
    expect(readPrefs("not json")).toEqual({ view: "gallery", density: "standard" });
    expect(prefsKey("u1")).toBe("outlly:content-view:u1");
    expect(CARD_MIN).toEqual({ comfortable: 260, standard: 210, compact: 160 });
  });
});

describe("R1558 bulk actions", () => {
  test("eligibility, the confirm and the result line", () => {
    const ps = [post({ id: "s", status: "scheduled" }), post({ id: "d", status: "draft" }), post({ id: "p", status: "publishing" }), post({ id: "x", status: "published", archivedAt: "2026-12-01T00:00:00.000Z" })];
    expect(bulkPlan(ps, "drafts").go.map((p) => p.id)).toEqual(["s"]);
    expect(bulkPlan(ps, "archive").go.map((p) => p.id)).toEqual(["d"]);
    expect([bulkSkip(ps[0], "archive"), bulkSkip(ps[2], "archive"), bulkSkip(ps[3], "archive")]).toEqual(["scheduled (move it to drafts first)", "sending right now", "already archived"]);
    const c = bulkConfirmCopy("drafts", 1, 3);
    expect(c.title).toBe("Move 1 post to drafts?");
    expect(c.body).toContain("3 posts are skipped");
    expect(bulkConfirmCopy("archive", 2, 0)).toMatchObject({ title: "Archive 2 posts?", confirm: "Archive 2" });
    expect(bulkResultLine("archive", 2, 1, 1)).toBe("Archived: 2 of 3. 1 didn't go through. 1 skipped.");
    for (const s of [c.title, c.body, bulkConfirmCopy("archive", 2, 1).body]) expect(s).not.toMatch(/\u2014/);
  });
  test("runPool keeps 3 in flight at most and every answer in order", async () => {
    let now = 0;
    let most = 0;
    const r = await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      most = Math.max(most, ++now);
      await new Promise((ok) => setTimeout(ok, 5));
      now--;
      if (n === 4) throw new Error("no");
      return n * 2;
    });
    expect(most).toBe(3);
    expect(r.map((x) => (x.ok ? x.value : "err"))).toEqual([2, 4, 6, "err", 10, 12, 14]);
  });
});

describe("R1558 media library: which posts use a file", () => {
  test("links and counts", () => {
    expect(postHref("p 1")).toBe("/content?open=p%201");
    expect(usedByMore({ uses: 7, usedBy: [{ id: "a", title: "A", status: "draft" }] })).toBe(6);
    expect(USED_BY_MAX).toBe(5);
  });
});

describe("R1558 the server: sort, filters, batches and used-by", () => {
  let db: typeof import("../lib/db").db;
  let lib: typeof import("../lib/posts/library");
  let media: typeof import("../lib/media/library");
  let n = 0;
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    lib = await import("../lib/posts/library");
    media = await import("../lib/media/library");
  }, 60_000);
  afterAll(() => jar.clear());
  const person = () => db.user.create({ data: { name: `R1558 ${++n}`, email: `r1558c-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const mk = (userId: string, o: { title?: string | null; status?: string; scheduledAt?: Date | null; publishedAt?: Date | null; platform?: string; batchId?: string | null; batchName?: string | null; createdAt?: Date; mediaId?: string }) =>
    db.post.create({
      data: {
        userId,
        title: o.title === undefined ? `P${++n}` : o.title,
        status: o.status ?? "draft",
        scheduledAt: o.scheduledAt ?? null,
        publishedAt: o.publishedAt ?? null,
        batchId: o.batchId ?? null,
        batchName: o.batchName ?? null,
        mediaId: o.mediaId,
        ...(o.createdAt ? { createdAt: o.createdAt } : {}),
        targets: { create: [{ platform: o.platform ?? "youtube" }] },
      },
    });
  const U = (u: { id: string }) => ({ id: u.id, scope: null });
  const all = async (u: { id: string }, more: Parameters<typeof lib.libraryPage>[6], take = 2) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
      const page: Awaited<ReturnType<typeof lib.libraryPage>> = await lib.libraryPage(U(u), cursor, take, {}, null, null, more);
      ids.push(...page.posts.map((p) => p.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return ids;
  };

  test("every sort pages through each post exactly once, nulls last, in order", async () => {
    const u = await person();
    const t = (d: number) => new Date(Date.UTC(2026, 11, d));
    const a = await mk(u.id, { title: "Bravo", scheduledAt: t(25), status: "scheduled", createdAt: t(1) });
    const b = await mk(u.id, { title: null, scheduledAt: null, createdAt: t(2) });
    const c = await mk(u.id, { title: "alpha", scheduledAt: t(24), status: "scheduled", createdAt: t(3) });
    const d = await mk(u.id, { title: "Charlie", publishedAt: t(5), status: "published", createdAt: t(4) });
    const e = await mk(u.id, { title: "Delta", scheduledAt: null, createdAt: t(5) });
    for (const s of lib.LIBRARY_SORTS) {
      const ids = await all(u, { sort: s });
      expect([s, ids.length, new Set(ids).size]).toEqual([s, 5, 5]);
    }
    expect((await all(u, { sort: "upcoming" })).slice(0, 2)).toEqual([c.id, a.id]);
    expect((await all(u, { sort: "published" }))[0]).toBe(d.id);
    expect(await all(u, { sort: "oldest" })).toEqual([a.id, b.id, c.id, d.id, e.id]);
    expect(await all(u, { sort: "created" })).toEqual([e.id, d.id, c.id, b.id, a.id]);
    expect((await all(u, { sort: "title" })).at(-1)).toBe(b.id);
  });

  test("platform and batch filters, and the batch list newest first", async () => {
    const u = await person();
    const other = await person();
    await mk(u.id, { platform: "youtube", batchId: "b-old", batchName: "Old batch", createdAt: new Date(Date.UTC(2026, 10, 1)) });
    const x = await mk(u.id, { platform: "x", batchId: "b-new", batchName: "New batch" });
    await mk(u.id, { platform: "x" });
    await mk(other.id, { platform: "x", batchId: "b-theirs", batchName: "Theirs" });
    expect((await all(u, { platform: "x" })).length).toBe(2);
    expect(await all(u, { batch: "b-new" })).toEqual([x.id]);
    expect(await all(u, { batch: "b-theirs" })).toEqual([]);
    const page = await lib.libraryPage(U(u), null, 48, {}, null, "new batch");
    expect(page.posts.map((p) => [p.id, p.batchName])).toEqual([[x.id, "New batch"]]);
    const bs = await lib.libraryBatches(U(u), {});
    expect(bs.map((b) => [b.id, b.name, b.posts])).toEqual([["b-new", "New batch", 1], ["b-old", "Old batch", 1]]);
  });

  test("a file in use names the posts holding it", async () => {
    const u = await person();
    const m = await db.media.create({ data: { userId: u.id, originalFilename: "clip.mp4", storageKey: `r1558/${Date.now()}`, mimeType: "video/mp4", size: 10, status: "ready" } });
    await mk(u.id, { title: "First use", mediaId: m.id });
    await mk(u.id, { title: null, mediaId: m.id });
    const v = await media.mediaLibrary({ id: u.id, name: u.name, actor: null, scope: null, baseScope: null, ws: null });
    const f = v.files.find((x) => x.id === m.id)!;
    expect(f.uses).toBe(2);
    expect(f.usedBy.map((p) => p.title).sort()).toEqual(["First use", "Untitled"]);
    // A member limited to other accounts sees the count but not the titles.
    const limited = await media.mediaLibrary({ id: u.id, name: u.name, actor: null, scope: ["no-such-account"], baseScope: null, ws: null });
    const g = limited.files.find((x) => x.id === m.id)!;
    expect([g.uses, g.usedBy.length]).toEqual([2, 0]);
  });
});

describe("R1558 on screen", () => {
  const cl = read("components/content/ContentLibrary.tsx");
  test("the Posts tab: toolbar, views, quick edit, live refresh and bulk actions", () => {
    for (const s of ["<ContentToolbar", "<FilterPills", "<ContentTable", "<ContentCard", "onPostsChanged(", 'initialView={editFirst ? "edit" : undefined}', 'startBulk("drafts")', 'startBulk("archive")', "runPool(b.go, 3,", "`/api/posts/${p.id}/cancel`", "json: { archived: true }", "page-frame frame-wide", "lg:sticky", "pendingGone.current"]) expect([s, cl.includes(s)]).toEqual([s, true]);
    expect(cl).not.toContain("bg-gradient-to-t");
    const card = read("components/content/ContentCard.tsx");
    expect(card).toContain("title={title}");
    expect(card).toContain("aria-label={`Quick edit ${title}`}");
    const table = read("components/content/ContentTable.tsx");
    for (const s of ['<caption className="sr-only">Your posts</caption>', 'scope="col"', "max-sm:grid"]) expect(table).toContain(s);
    const route = read("app/api/posts/route.ts");
    expect(route).toContain('if (req.nextUrl.searchParams.get("batches") === "1") return json({ batches: await libraryBatches(user, await picked()) });');
    expect(route).toContain("isLibrarySort(sort) ? sort : null");
    expect(read("components/content/content-view.ts")).not.toMatch(/"use client"|from "react"/);
  });
  test("the Media Library: auto-fill grid and the posts that hold a file", () => {
    const ml = read("components/content/MediaLibrary.tsx");
    expect(ml).toContain("grid-cols-[repeat(auto-fill,minmax(min(100%,9.5rem),1fr))]");
    expect(ml).toContain("href={postHref(u.id)}");
    expect(ml).toContain("data-used-by");
    expect(ml).not.toContain("{!inUse && (");
  });
});
