/**
 * R1445: LinkedIn document posts. One PDF (up to 40 MB and 300 pages, LinkedIn only, made on the web) that LinkedIn
 * shows as pages to swipe through, behind the Release 3 switch "linkedinPdf". The upload is checked (a real PDF, not
 * locked, pages counted), the save holds it to one PDF for LinkedIn, the worker refuses it while the switch is off,
 * and the publisher uploads it (checkpointed), waits for LinkedIn to make the pages, then posts content.media.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { DOC_MIME, defaultFormat, formatIssues, formatsFor, isPdfFile, MAX_DOC_BYTES, platformsFor, POST_FORMATS, supportsFormat } from "../lib/formats";
import { PLATFORMS } from "../lib/domain";
import { looksLikePdf } from "../lib/media/probe";
import { fileLine, MEDIA_KINDS, pagesLine, useInPostHref } from "../lib/media/library-core";
import { savePostSchema } from "../lib/validation";
import { formatGate } from "../components/create/format-gate";
import { copyLimitIssues } from "../lib/posts/limits";
import { DOC_REJECTED, documentTitle, LinkedInPublisher } from "../lib/social/linkedin";
import { mediaListQuery } from "../lib/api-v1-schemas";
import type { AccountContext, MediaContext, PublishContext } from "../lib/social/types";

// Saves read the active profile from cookies: outside a request here.
mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
type Call = { url: string; method: string; body: unknown; headers: Record<string, string> };
function mockFetch(handler: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    let body: unknown = null;
    if (typeof init.body === "string") body = JSON.parse(init.body);
    else if (init.body) body = "<bytes>";
    const c: Call = { url: String(input), method: (init.method ?? "GET").toUpperCase(), body, headers: (init.headers ?? {}) as Record<string, string> };
    calls.push(c);
    return handler(c);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const created = (urn = "urn:li:share:7") => new Response(null, { status: 201, headers: { "x-restli-id": urn } });
const pdfSlide = (over: Partial<MediaContext> = {}): MediaContext => ({
  id: "m1", mimeType: DOC_MIME, size: 5000, filename: "Q3 report.pdf", pages: 12,
  publicUrl: async () => "https://cdn.test/m1", open: async () => ({ stream: null as never, size: 5000 }), readAll: async () => Buffer.from("%PDF-1.7 bytes"), ...over,
});
function ctx(over: Partial<PublishContext> = {}) {
  const refs: string[] = [];
  const media = pdfSlide();
  const c: PublishContext = { account: { id: "acc1", platformUserId: "me1", username: "@me", accessToken: "tok" } as AccountContext, media, items: [media], format: "document", content: { caption: "Our quarter", title: null }, attempt: 0, checkpoint: async (r) => void refs.push(r), ...over };
  return { c, refs };
}
const pdf = { mimeType: DOC_MIME, size: 5000, pages: 12 };
const errs = (xs: { level: string; message: string }[]) => xs.filter((x) => x.level === "error").map((x) => x.message);

describe("R1445 rules", () => {
  test("document is a format for LinkedIn alone, picked for a PDF", () => {
    expect(POST_FORMATS).toContain("document");
    expect(platformsFor("document", PLATFORMS)).toEqual(["linkedin"]);
    expect(supportsFormat("instagram", "document")).toBe(false);
    expect(defaultFormat([{ mimeType: DOC_MIME }])).toBe("document");
    expect(formatsFor([{ mimeType: DOC_MIME }])).toEqual(["document"]);
    expect(isPdfFile({ name: "Deck.PDF", type: "" })).toBe(true);
    expect(isPdfFile({ name: "deck.png", type: "image/png" })).toBe(false);
    expect(MAX_DOC_BYTES).toBe(40 * 1024 * 1024);
  });
  test("formatIssues: one PDF, in size and pages; a PDF is never a slide", () => {
    expect(errs(formatIssues("linkedin", "document", [pdf]))).toEqual([]);
    expect(errs(formatIssues("instagram", "document", [pdf]))[0]).toContain("Documents go to LinkedIn only.");
    expect(errs(formatIssues("linkedin", "document", []))).toEqual(["Add a PDF first."]);
    expect(errs(formatIssues("linkedin", "document", [pdf, pdf]))).toContain("A document post is one PDF.");
    expect(errs(formatIssues("linkedin", "document", [{ mimeType: "image/jpeg", size: 10, width: 10, height: 10 }]))).toContain("A document post needs a PDF.");
    expect(errs(formatIssues("linkedin", "document", [{ ...pdf, pages: 301 }]))[0]).toContain("LinkedIn takes up to 300");
    expect(errs(formatIssues("linkedin", "document", [{ ...pdf, size: MAX_DOC_BYTES + 1 }]))[0]).toContain("40 MB");
    const img = { mimeType: "image/jpeg", size: 400_000, width: 1080, height: 1350 };
    expect(errs(formatIssues("linkedin", "carousel", [img, pdf])).join(" ")).toContain("is a PDF");
  });
  test("looksLikePdf finds the header near the start only", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(looksLikePdf(enc("%PDF-1.7\n"))).toBe(true);
    expect(looksLikePdf(enc(" ".repeat(500) + "%PDF-1.4"))).toBe(true);
    expect(looksLikePdf(enc(" ".repeat(1100) + "%PDF-1.4"))).toBe(false);
    expect(looksLikePdf(enc("<html>"))).toBe(false);
  });
  test("library: a Documents kind, its line and where Use in a post goes", () => {
    expect(MEDIA_KINDS).toContain("document");
    expect(pagesLine(1)).toBe("1 page");
    expect(pagesLine(null)).toBe("");
    expect(fileLine({ kind: "document", bytes: 2 * 1024 * 1024, duration: null, pages: 12 })).toBe("Document \u00b7 12 pages \u00b7 2.0 MB");
    expect(useInPostHref({ id: "m1", kind: "document" })).toBe("/create?format=document&media=m1");
    expect(mediaListQuery.parse({ kind: "document" }).kind).toBe("document");
  });
  test("save schema, gate and limits: a PDF and words", () => {
    const base = { targets: [{ platform: "linkedin", caption: "Hi" }], format: "document" };
    const issue = (r: ReturnType<typeof savePostSchema.safeParse>) => (r.success ? null : r.error.issues[0].message);
    expect(issue(savePostSchema.safeParse(base))).toBe("Add a PDF first.");
    expect(savePostSchema.safeParse({ ...base, mediaId: "ckabcdefghijklmnopqrstuvw" }).success).toBe(true);
    expect(issue(savePostSchema.safeParse({ ...base, mediaId: "ckabcdefghijklmnopqrstuvw", items: [{ mediaId: "ckabcdefghijklmnopqrstuvw" }, { mediaId: "ckzbcdefghijklmnopqrstuvw" }] }))).toBe("A document post is one PDF.");
    const slide = { ...pdf, status: "done" as const };
    expect(formatGate("document", [slide], { caption: "", hashtags: "" }, [{ platform: "linkedin", connected: true }]).errors).toContain("Write something to go with the document.");
    expect(formatGate("document", [slide], { caption: "Read this", hashtags: "" }, [{ platform: "linkedin", connected: true }]).ready).toBe(true);
    expect(formatGate("document", [], { caption: "x", hashtags: "" }, [{ platform: "linkedin", connected: true }]).errors).toContain("Add a PDF.");
    expect(copyLimitIssues({ platform: "linkedin", caption: " " }, "document").length).toBe(1);
    expect(copyLimitIssues({ platform: "linkedin", caption: "words" }, "document")).toEqual([]);
  });
});

describe("R1445 LinkedIn publisher", () => {
  test("upload: initializeUpload as the owner, PUT with the token, checkpoint the ref", async () => {
    const calls = mockFetch((x) => (x.url.includes("documents?action=initializeUpload") ? json({ value: { uploadUrl: "https://up.test/d1", document: "urn:li:document:D1" } }) : new Response(null, { status: 201 })));
    const { c, refs } = ctx();
    const ref = await new LinkedInPublisher().upload(c);
    expect(ref).toBe("lidoc:urn:li:document:D1");
    expect(refs).toEqual(["lidoc:urn:li:document:D1"]);
    expect(calls[0]).toMatchObject({ method: "POST", url: "https://api.linkedin.com/rest/documents?action=initializeUpload", body: { initializeUploadRequest: { owner: "urn:li:person:me1" } } });
    expect(calls[1]).toMatchObject({ method: "PUT", url: "https://up.test/d1", body: "<bytes>" });
    expect(calls[1].headers.authorization).toBe("Bearer tok");
  });
  test("a re-run goes on from the saved ref without uploading again", async () => {
    const calls = mockFetch(() => json({}));
    const { c } = ctx({ resumeRef: "lidoc:urn:li:document:D1" });
    expect(await new LinkedInPublisher().upload(c)).toBe("lidoc:urn:li:document:D1");
    expect(calls.length).toBe(0);
  });
  test("status: waits while LinkedIn makes the pages, fails a refused PDF", async () => {
    const li = new LinkedInPublisher();
    mockFetch(() => json({ status: "PROCESSING" }));
    expect(await li.getStatus(ctx().c, "lidoc:urn:li:document:D1")).toEqual({ state: "processing", ref: "lidoc:urn:li:document:D1" });
    mockFetch(() => json({}, 503));
    expect((await li.getStatus(ctx().c, "lidoc:urn:li:document:D1")).state).toBe("processing");
    mockFetch(() => json({ status: "PROCESSING_FAILED" }));
    expect(await li.getStatus(ctx().c, "lidoc:urn:li:document:D1")).toMatchObject({ state: "failed", code: "MEDIA_REJECTED", message: DOC_REJECTED });
    mockFetch(() => json({ message: "bad" }, 400));
    await expect(li.getStatus(ctx().c, "lidoc:urn:li:document:D1")).rejects.toThrow();
  });
  test("AVAILABLE: the post with content.media, titled by the creator or the file", async () => {
    const calls = mockFetch((x) => (x.method === "GET" ? json({ status: "AVAILABLE" }) : created()));
    const k = ctx({ content: { caption: "Our quarter", title: "Q3 in numbers" } });
    const r = await new LinkedInPublisher().getStatus(k.c, "lidoc:urn:li:document:D1");
    expect(r).toMatchObject({ state: "published", platformPostId: "urn:li:share:7" });
    // The "sent" checkpoint is saved before the post is asked for.
    expect(k.refs).toEqual(["lidocsent:urn:li:document:D1"]);
    const post = calls.find((x) => x.url.endsWith("/rest/posts"))!;
    expect(post.body).toMatchObject({ author: "urn:li:person:me1", commentary: "Our quarter", content: { media: { title: "Q3 in numbers", id: "urn:li:document:D1" } } });
    expect(documentTitle(ctx().c)).toBe("Q3 report");
    expect(documentTitle({ content: {}, media: null })).toBe("Document");
    expect(documentTitle({ content: { title: "x".repeat(300) }, media: null }).length).toBe(200);
  });
  test("a token that can't read the document back still posts", async () => {
    for (const status of [401, 403, 404]) {
      const calls = mockFetch((x) => (x.method === "GET" ? json({ message: "no" }, status) : created("urn:li:share:9")));
      expect(await new LinkedInPublisher().getStatus(ctx().c, "lidoc:urn:li:document:D1")).toMatchObject({ state: "published", platformPostId: "urn:li:share:9" });
      expect(calls.filter((x) => x.method === "POST").length).toBe(1);
    }
  });
  test("asked before and the answer lost: never posts again, from the job or the status check", async () => {
    const calls = mockFetch(() => created());
    const li = new LinkedInPublisher();
    expect((await li.publish(ctx().c, "lidocsent:urn:li:document:D1")).state).toBe("failed");
    expect((await li.getStatus(ctx().c, "lidocsent:urn:li:document:D1")).state).toBe("failed");
    expect(await li.upload(ctx({ resumeRef: "lidocsent:urn:li:document:D1" }).c)).toBe("lidocsent:urn:li:document:D1");
    expect(calls.length).toBe(0);
  });
  test("a status read that failed before the post was asked for is not 'maybe live': it checks again", async () => {
    mockFetch((x) => (x.method === "GET" ? json({ status: "PROCESSING" }) : created()));
    expect(await new LinkedInPublisher().publish(ctx({ publishUnconfirmed: true }).c, "lidoc:urn:li:document:D1")).toEqual({ state: "processing", ref: "lidoc:urn:li:document:D1" });
  });
});

async function makePdf(pages: number, o: { encrypt?: boolean } = {}) {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([200, 200]);
  const bytes = await d.save({ useObjectStreams: false });
  if (!o.encrypt) return bytes;
  // A trailer naming an /Encrypt dictionary is what makes pdf-lib call a file locked.
  const s = Buffer.from(bytes).toString("latin1").replace("trailer\n<<", "trailer\n<<\n/Encrypt 1 0 R");
  return new Uint8Array(Buffer.from(s, "latin1"));
}

describe("R1445 store and save", () => {
  let db: typeof import("../lib/db").db;
  let release: typeof import("../lib/release3");
  let up: typeof import("../lib/media/upload-server");
  let compose: typeof import("../lib/posts/compose");
  let core: typeof import("../lib/api-v1-core");
  let services: typeof import("../lib/services");
  let encrypt: typeof import("../lib/crypto").encrypt;
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    release = await import("../lib/release3");
    up = await import("../lib/media/upload-server");
    compose = await import("../lib/posts/compose");
    core = await import("../lib/api-v1-core");
    services = await import("../lib/services");
    ({ encrypt } = await import("../lib/crypto"));
  }, 60_000);
  afterAll(async () => {
    await release.saveRelease3({});
  });
  let n = 0;
  const session = (user: { id: string; createdAt: Date }) => ({ ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null }) as unknown as Parameters<typeof compose.savePost>[0];
  async function person() {
    n++;
    const user = await db.user.create({ data: { name: "DD", email: `r1445-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
    await db.socialAccount.create({ data: { userId: user.id, platform: "linkedin", platformUserId: "me1", username: "Maker", accessToken: encrypt("tok"), status: "connected" } });
    return { user, s: session(user) };
  }
  const store = (s: ReturnType<typeof session>, bytes: Uint8Array, filename = "deck.pdf") => up.storeDocument(s, { filename, declared: bytes.byteLength, body: bytes });
  const status = (p: Promise<unknown>) => p.then(() => 0, (e: { status?: number }) => e.status ?? -1);

  test("switched off: no PDF is taken", async () => {
    await release.saveRelease3({});
    const { s } = await person();
    await expect(store(s, await makePdf(2))).rejects.toMatchObject({ status: 403, code: "FEATURE_OFF" });
  });
  test("a real PDF is stored ready, pages counted, shown as a document", async () => {
    await release.saveRelease3({ linkedinPdf: true });
    const { user, s } = await person();
    const m = await store(s, await makePdf(3), "deck");
    expect(m).toMatchObject({ mimeType: DOC_MIME, pages: 3, status: "ready", originalFilename: "deck.pdf" });
    expect(m.storageKey.startsWith(`docs/${user.id}/`)).toBe(true);
    expect(core.apiMedia(m)).toMatchObject({ kind: "document", pages: 3, status: "ready" });
    expect(await services.mediaView(m, { app: false })).toMatchObject({ kind: "document", pages: 3 });
    expect(await services.mediaView(m, { app: true })).toMatchObject({ kind: "video", url: "" });
  });
  test("not a PDF, locked, unreadable or over 300 pages: refused and nothing kept", async () => {
    await release.saveRelease3({ linkedinPdf: true });
    const { user, s } = await person();
    await expect(store(s, new TextEncoder().encode("<html>hello</html>"))).rejects.toMatchObject({ status: 415, code: "NOT_PDF" });
    await expect(store(s, await makePdf(1, { encrypt: true }))).rejects.toMatchObject({ status: 415, code: "PDF_LOCKED" });
    expect([415, 422]).toContain(await status(store(s, new TextEncoder().encode("%PDF-1.4\nnot really a pdf at all"))));
    await expect(store(s, await makePdf(301))).rejects.toMatchObject({ status: 422, code: "TOO_MANY_PAGES" });
    expect([402, 413]).toContain(await status(up.storeDocument(s, { filename: "big.pdf", declared: MAX_DOC_BYTES + 1, body: new Uint8Array(10) })));
    expect(await db.media.count({ where: { userId: user.id } })).toBe(0);
  });
  test("savePost: a document goes to LinkedIn only, on the web, while open", async () => {
    await release.saveRelease3({ linkedinPdf: true });
    const { s } = await person();
    const m = await store(s, await makePdf(2));
    const body = (o: Record<string, unknown> = {}) => ({ mediaId: m.id, format: "document", targets: [{ platform: "linkedin", caption: "Read this", title: "Our deck" }], ...o });
    const { post } = await compose.savePost(s, body());
    expect(post.format).toBe("document");
    expect(post.items.map((i) => i.id)).toEqual([m.id]);
    expect(post.targets[0]).toMatchObject({ platform: "linkedin", title: "Our deck" });
    await expect(compose.savePost(s, body({ targets: [{ platform: "instagram", caption: "x" }] }))).rejects.toMatchObject({ status: 400, code: "FORMAT_UNSUPPORTED" });
    await expect(compose.savePost(s, body(), { native: { version: "3.16.2" } })).rejects.toMatchObject({ status: 409, code: "WEB_ONLY" });
    await expect(compose.savePost(s, body({ format: "video" }))).rejects.toThrow("That's a PDF. Post it as a document.");
    await expect(compose.savePost(s, body({ format: "photo", items: [{ mediaId: m.id }] }))).rejects.toMatchObject({ status: 400 });
    await release.saveRelease3({});
    await expect(compose.savePost(s, body())).rejects.toMatchObject({ status: 403, code: "FEATURE_OFF" });
  });
  test("a cut-off upload is refused; past a few waiting, a PDF is turned away rather than held in memory", async () => {
    await release.saveRelease3({ linkedinPdf: true });
    const { user, s } = await person();
    const pdf = await makePdf(2);
    await expect(up.storeDocument(s, { filename: "a.pdf", declared: pdf.byteLength + 10, body: pdf })).rejects.toMatchObject({ status: 400, code: "UPLOAD_INCOMPLETE" });
    expect(await db.media.count({ where: { userId: user.id } })).toBe(0);
    const big = await makePdf(250);
    const runs = Array.from({ length: up.PDF_WAITING_MAX + 2 }, () => status(up.countPdfPages(big)));
    const codes = await Promise.all(runs);
    expect(codes.filter((c) => c === 503).length).toBe(2);
    expect(codes.filter((c) => c === 0).length).toBe(up.PDF_WAITING_MAX);
    expect(await up.countPdfPages(pdf)).toBe(2);
  });
  test("switched off: the library hides PDFs, Duplicate and Send it again refuse a document", async () => {
    await release.saveRelease3({ linkedinPdf: true });
    const { user, s } = await person();
    const m = await store(s, await makePdf(2));
    const { post } = await compose.savePost(s, { mediaId: m.id, format: "document", targets: [{ platform: "linkedin", caption: "Read this" }] });
    const { mediaLibrary } = await import("../lib/media/library");
    expect((await mediaLibrary(s as never, {})).files.map((f) => f.id)).toContain(m.id);
    await db.postTarget.updateMany({ where: { postId: post.id }, data: { platformStatus: "failed" } });
    const target = await db.postTarget.findFirstOrThrow({ where: { postId: post.id } });
    await release.saveRelease3({});
    expect((await mediaLibrary(s as never, {})).files.map((f) => f.id)).not.toContain(m.id);
    expect((await mediaLibrary(s as never, { kind: "document" })).files).toEqual([]);
    const { duplicatePost } = await import("../lib/posts/duplicate");
    await expect(duplicatePost(user.id, post.id)).rejects.toMatchObject({ status: 403, code: "FEATURE_OFF" });
    await expect(services.retryTarget(user.id, target.id)).rejects.toMatchObject({ status: 403, code: "FEATURE_OFF" });
  });
});

describe("R1445 wiring", () => {
  test("the worker refuses a document while the switch is off, the upload route sends PDFs to storeDocument", () => {
    const h = src("lib/queue/handlers.ts");
    expect(h).toContain('if (t.post.format === "document" && !(await featureOn("linkedinPdf"))) {');
    expect(h).toContain("`${DOCUMENTS_OFF} This one wasn't sent.`");
    expect(src("app/api/media/route.ts")).toContain("mime === DOC_MIME");
    expect(src("app/api/v1/media/route.ts")).toContain("if (type === DOC_MIME) {");
    expect(src("app/api/files/[...key]/route.ts")).toContain('pdf: "application/pdf"');
  });
  test("switch row, features and the composer", () => {
    expect(src("components/admin/Release3Card.tsx")).toContain('{ key: "linkedinPdf", label: "LinkedIn PDF posts"');
    expect(src("app/(studio)/layout.tsx")).toContain("linkedinPdf: !!r3?.linkedinPdf");
    expect(src("components/shell/Features.tsx")).toContain("linkedinPdf: false");
    const fc = src("components/create/FormatComposer.tsx");
    expect(fc).toContain('linkedinPdf && (live.includes("linkedin") || format === "document") ? [...SLIDE_FORMATS, "document"] : SLIDE_FORMATS');
    expect(fc).toContain('const DOC_ACCEPT = "application/pdf,.pdf";');
    expect(src("components/content/MediaLibrary.tsx")).toContain('MEDIA_KINDS.filter((k) => k !== "document" || linkedinPdf)');
    expect(src("lib/openapi.ts")).toContain('"application/pdf": { schema: binary }');
    expect(src("lib/mcp/tools.ts")).toContain('z.enum(["image", "video", "document"])');
  });
});
