/**
 * R1408: photo posts and carousels go beyond Instagram. Outlly sends up to 4 photos in one X post, Facebook and LinkedIn
 * put several photos in one post (photos only), Threads takes a real carousel of photos and videos. Each publisher
 * uploads every slide (checkpointed, so a crash resumes), then makes one post; a status check after a lost answer
 * looks for the post and never sends it twice. Stories stay Instagram's. Video paths are unchanged.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { carouselMaxFor, carouselTakesVideo, formatIssues, platformsFor, supportsFormat, type SlideFacts } from "../lib/formats";
import { PLATFORMS } from "../lib/domain";
import { formatGate, slideCopy, type GateSlide } from "../components/create/format-gate";
import { ThreadsPublisher } from "../lib/social/threads";
import { FacebookPublisher } from "../lib/social/facebook";
import { LinkedInPublisher } from "../lib/social/linkedin";
import { XPublisher, xMediaIds } from "../lib/social/x";
import type { AccountContext, MediaContext, PublishContext } from "../lib/social/types";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; method: string; body: Record<string, unknown> | string | null; headers: Record<string, string> };
/** R1506: Telegram's files go as a hand-written multipart form that streams; read it back as the FormData it is. */
async function formOf(init: RequestInit) {
  if (init.body instanceof FormData) return init.body;
  const type = (init.headers as Record<string, string> | undefined)?.["content-type"] ?? "";
  if (!(init.body instanceof ReadableStream) || !type.startsWith("multipart/form-data")) return null;
  return new Request("https://form.test/", { method: "POST", headers: { "content-type": type }, body: await new Response(init.body).arrayBuffer() }).formData();
}
function mockFetch(handler: (c: Call, i: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    let body: Call["body"] = null;
    const form = await formOf(init);
    if (init.body instanceof URLSearchParams) body = Object.fromEntries(init.body);
    else if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    } else if (form) body = Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === "string" ? v : "<blob>"]));
    else if (init.body) body = "<bytes>";
    const c: Call = { url, method: (init.method ?? "GET").toUpperCase(), body, headers: (init.headers ?? {}) as Record<string, string> };
    calls.push(c);
    return handler(c, calls.length - 1);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const acct = (id = "me1", username = "@me") => ({ id: "acc1", platformUserId: id, username, accessToken: "tok" }) as AccountContext;
const slide = (id: string, mimeType = "image/jpeg", altText: string | null = null): MediaContext => ({
  id,
  mimeType,
  size: 1000,
  width: 1080,
  height: 1350,
  altText,
  publicUrl: async () => `https://cdn.test/${id}`,
  open: async () => ({ stream: null as never, size: 1000 }),
  readAll: async () => Buffer.from(`bytes-${id}`),
});
function ctx(format: PublishContext["format"], items: MediaContext[], over: Partial<PublishContext> = {}) {
  const refs: string[] = [];
  const c: PublishContext = { account: acct(), media: items[0], format, items, content: { caption: "Hello", hashtags: "#a #b" }, attempt: 0, checkpoint: async (r) => void refs.push(r), ...over };
  return { c, refs };
}

const img = (w = 1080, h = 1350, extra: Partial<SlideFacts> = {}): SlideFacts => ({ mimeType: "image/jpeg", size: 400_000, width: w, height: h, ...extra });
const vid = (duration = 20): SlideFacts => ({ mimeType: "video/mp4", size: 8e6, duration, width: 1080, height: 1920 });
const errors = (xs: { level: string; message: string }[]) => xs.filter((x) => x.level === "error").map((x) => x.message);

describe("R1408 where each format goes", () => {
  test("photos and carousels reach seven platforms (R1426/R1427 added Bluesky and Telegram); Stories stay Instagram's; YouTube and TikTok take neither", () => {
    expect(platformsFor("photo", PLATFORMS)).toEqual(["instagram", "x", "threads", "facebook", "linkedin", "bluesky", "telegram"]);
    expect(platformsFor("carousel", PLATFORMS)).toEqual(["instagram", "x", "threads", "facebook", "linkedin", "bluesky", "telegram"]);
    expect(platformsFor("story", PLATFORMS)).toEqual(["instagram"]);
    for (const p of ["youtube", "tiktok"] as const) for (const f of ["photo", "carousel", "story"] as const) expect(supportsFormat(p, f)).toBe(false);
    expect(errors(formatIssues("youtube", "photo", [img()]))[0]).toContain("YouTube can't take a photo");
    expect(errors(formatIssues("x", "story", [img()]))[0]).toContain("X can't take a story");
  });
  test("X takes 4 photos in one post, photos only; Facebook and LinkedIn photos only; Threads mixes photos and videos", () => {
    expect(carouselMaxFor("x")).toBe(4);
    expect(carouselMaxFor("threads")).toBe(20);
    expect(errors(formatIssues("x", "carousel", Array.from({ length: 5 }, () => img())))[0]).toBe("Outlly sends up to 4 photos in one X post. This one has 5.");
    expect(formatIssues("x", "carousel", [img(), img(), img(), img()])).toEqual([]);
    for (const p of ["x", "facebook", "linkedin"] as const) {
      expect(carouselTakesVideo(p)).toBe(false);
      const e = errors(formatIssues(p, "carousel", [img(), vid()]));
      expect(e).toHaveLength(1);
      expect(e[0]).toContain("can't mix a video into a post with several photos. Take out the video or switch");
    }
    expect(carouselTakesVideo("threads")).toBe(true);
    expect(formatIssues("threads", "carousel", [img(), vid(30)])).toEqual([]);
    expect(errors(formatIssues("threads", "carousel", [img(), vid(301)]))[0]).toBe("Slide 2 is 301s. Threads takes up to 300s here.");
    // Threads has no 3-second floor (Instagram's own rule).
    expect(formatIssues("threads", "carousel", [img(), vid(2)])).toEqual([]);
  });
  test("each platform's image types and sizes; the 4:5 to 1.91:1 frame and slide-shape warning are Instagram's alone", () => {
    expect(formatIssues("facebook", "photo", [img(1080, 1080, { mimeType: "image/webp" })])).toEqual([]);
    expect(errors(formatIssues("threads", "photo", [img(1080, 1080, { mimeType: "image/webp" })]))[0]).toBe("The photo needs to be a JPEG or PNG for Threads. Upload it again and Outlly will convert it.");
    expect(errors(formatIssues("facebook", "photo", [img(1080, 1080, { size: 5 * 1024 * 1024 })]))[0]).toBe("The photo is over Facebook's 4 MB limit for images.");
    expect(errors(formatIssues("x", "photo", [img(1080, 1080, { size: 6 * 1024 * 1024 })]))[0]).toBe("The photo is over X's 5 MB limit for images.");
    expect(formatIssues("x", "photo", [img(1080, 2400)])).toEqual([]);
    expect(errors(formatIssues("instagram", "photo", [img(1080, 2400)]))[0]).toContain("4:5");
    expect(formatIssues("linkedin", "carousel", [img(1080, 1080), img(1080, 1350)])).toEqual([]);
    expect(formatIssues("instagram", "carousel", [img(1080, 1080), img(1080, 1350)]).filter((i) => i.level === "warning")).toHaveLength(1);
  });
});

describe("R1408 the composer's gate with several places", () => {
  const s = (w = 1080, h = 1350): GateSlide => ({ ...img(w, h), status: "done" });
  const on = (...ps: ("instagram" | "x" | "threads" | "facebook" | "linkedin")[]) => ps.map((platform) => ({ platform, connected: true }));
  test("every place's limits count: X's 280 includes the hashtags it carries in its text", () => {
    const copy = { caption: "y".repeat(270), hashtags: "#one #two" };
    expect(slideCopy(copy).length).toBe(281);
    const g = formatGate("photo", [s()], copy, on("instagram", "x"));
    expect(g.ready).toBe(false);
    expect(g.errors).toEqual(["The caption is 281 characters with its hashtags. X takes up to 280."]);
    expect(formatGate("photo", [s()], copy, on("instagram", "linkedin")).ready).toBe(true);
  });
  test("the 30-hashtag cap is Instagram's; nothing picked, or an account not connected, blocks", () => {
    const tags = { caption: "", hashtags: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ") };
    expect(formatGate("photo", [s()], tags, on("linkedin")).ready).toBe(true);
    expect(formatGate("photo", [s()], tags, on("linkedin", "instagram")).errors[0]).toContain("31 hashtags");
    expect(formatGate("photo", [s()], { caption: "", hashtags: "" }, []).errors).toEqual(["Pick at least one place to post this."]);
    expect(formatGate("photo", [s()], { caption: "", hashtags: "" }, [{ platform: "threads", connected: false }]).errors).toEqual(["Connect your Threads account to post."]);
  });
  test("a 5-photo carousel to X is stopped with X's own reason, and passes once X is off", () => {
    const five = Array.from({ length: 5 }, () => s());
    expect(formatGate("carousel", five, { caption: "", hashtags: "" }, on("instagram", "x")).errors).toEqual(["Outlly sends up to 4 photos in one X post. This one has 5."]);
    expect(formatGate("carousel", five, { caption: "", hashtags: "" }, on("instagram")).ready).toBe(true);
  });
});

describe("R1408 Threads", () => {
  test("once Threads has published, a lost link read still reports it published (never a failure that invites a second post)", async () => {
    const calls = mockFetch((x) => {
      if (x.url.includes("threads_publish")) return json({ id: "post9" });
      if (x.url.includes("fields=permalink")) throw new TypeError("fetch failed");
      return json({ status: "FINISHED" });
    });
    const { c } = ctx("photo", [slide("a")]);
    expect(await new ThreadsPublisher().getStatus(c, "c1")).toEqual({ state: "published", platformPostId: "post9", url: undefined });
    expect(calls.filter((x) => x.url.includes("threads_publish"))).toHaveLength(1);
  });
  test("a photo is one IMAGE container with the text", async () => {
    const calls = mockFetch(() => json({ id: "c1" }));
    const { c, refs } = ctx("photo", [slide("a")]);
    expect(await new ThreadsPublisher().upload(c)).toBe("c1");
    expect(calls[0].url).toBe("https://graph.threads.net/v1.0/me1/threads");
    expect(calls[0].body).toMatchObject({ media_type: "IMAGE", image_url: "https://cdn.test/a", text: "Hello\n\n#a #b" });
    expect(refs).toEqual(["c1"]);
  });
  test("a carousel makes a child per slide (checkpointed), then the CAROUSEL parent once every child is FINISHED", async () => {
    let n = 0;
    const calls = mockFetch(() => json({ id: `k${++n}` }));
    const { c, refs } = ctx("carousel", [slide("a"), slide("v", "video/mp4")]);
    const ref = await new ThreadsPublisher().upload(c);
    expect(ref).toBe("kids:k1,k2");
    expect(calls.map((x) => x.body)).toEqual([
      { media_type: "IMAGE", image_url: "https://cdn.test/a", is_carousel_item: "true", access_token: "tok" },
      { media_type: "VIDEO", video_url: "https://cdn.test/v", is_carousel_item: "true", access_token: "tok" },
    ]);
    expect(refs).toEqual(["session:thkids:k1", "session:thkids:k1,k2"]);

    // A crash after the first child: the next run makes only the second.
    const again = mockFetch(() => json({ id: "k9" }));
    const resumed = ctx("carousel", [slide("a"), slide("v", "video/mp4")], { resumeRef: "session:thkids:k1" });
    expect(await new ThreadsPublisher().upload(resumed.c)).toBe("kids:k1,k9");
    expect(again).toHaveLength(1);

    const p = new ThreadsPublisher();
    mockFetch((x) => json({ status: x.url.includes("/k2?") ? "IN_PROGRESS" : "FINISHED" }));
    expect(await p.getStatus(c, ref)).toEqual({ state: "processing", ref });
    const done = mockFetch((x) => (x.method === "GET" ? json({ status: "FINISHED" }) : json({ id: "parent" })));
    expect(await p.getStatus(c, ref)).toEqual({ state: "processing", ref: "parent" });
    expect(done.at(-1)!.body).toMatchObject({ media_type: "CAROUSEL", children: "k1,k2", text: "Hello\n\n#a #b" });
  });
  test("a child Threads refused fails the post with its reason", async () => {
    mockFetch(() => json({ status: "ERROR", error_message: "Bad image" }));
    const { c } = ctx("carousel", [slide("a"), slide("b")]);
    expect(await new ThreadsPublisher().getStatus(c, "kids:k1,k2")).toEqual({ state: "failed", code: "MEDIA_REJECTED", message: "Bad image" });
  });
});

describe("R1408 Facebook", () => {
  test("each photo goes up unpublished, then one feed post attaches them all", async () => {
    let n = 0;
    const calls = mockFetch((x) => {
      if (x.url.endsWith("/photos")) return (x.body as { alt_text_custom?: string }).alt_text_custom ? json({ error: { message: "bad param" } }, 400) : json({ id: `p${++n}` });
      if (x.url.endsWith("/feed")) return json({ id: "page1_99" });
      return json({ permalink_url: "https://www.facebook.com/page1/posts/99" });
    });
    const { c, refs } = ctx("carousel", [slide("a", "image/jpeg", "A dog"), slide("b")], { account: acct("page1") });
    const fb = new FacebookPublisher();
    const ref = await fb.upload(c);
    expect(ref).toBe("fbphotos:p1,p2");
    // Refused with the alt text, so the same photo went again without it; the post matters more.
    expect(calls.filter((x) => x.url.endsWith("/photos")).map((x) => x.body)).toEqual([
      { url: "https://cdn.test/a", published: false, access_token: "tok", alt_text_custom: "A dog" },
      { url: "https://cdn.test/a", published: false, access_token: "tok" },
      { url: "https://cdn.test/b", published: false, access_token: "tok" },
    ]);
    expect(refs).toEqual(["session:fbphotos:p1", "session:fbphotos:p1,p2"]);
    const r = await fb.publish(c, ref);
    expect(r).toEqual({ state: "published", platformPostId: "page1_99", url: "https://www.facebook.com/page1/posts/99" });
    expect(calls.find((x) => x.url.endsWith("/feed"))!.body).toEqual({ message: "Hello\n\n#a #b", attached_media: [{ media_fbid: "p1" }, { media_fbid: "p2" }], published: true, access_token: "tok" });
  });
  test("a status check after a lost answer finds the post by its photos, and never posts again", async () => {
    const fb = new FacebookPublisher();
    const { c } = ctx("carousel", [slide("a"), slide("b")], { account: acct("page1") });
    const found = mockFetch(() => json({ data: [{ id: "page1_5", permalink_url: "/page1/posts/5", attachments: { data: [{ subattachments: { data: [{ target: { id: "p2" } }] } }] } }] }));
    expect(await fb.getStatus(c, "fbphotos:p1,p2")).toEqual({ state: "published", platformPostId: "page1_5", url: "https://www.facebook.com/page1/posts/5" });
    expect(found[0].url).toContain("/page1/published_posts?");
    const none = mockFetch(() => json({ data: [] }));
    const r = await fb.getStatus(c, "fbphotos:p1,p2");
    expect(r.state).toBe("failed");
    expect(none.some((x) => x.url.endsWith("/feed"))).toBe(false);
  });
  test("a video still goes through Reels, and has no photo lookup", async () => {
    const calls = mockFetch((x) => (x.url.includes("video_reels") ? json({ video_id: "v1" }) : json({})));
    const { c } = ctx("video", [slide("v", "video/mp4")], { account: acct("page1") });
    expect(await new FacebookPublisher().upload(c)).toBe("v1");
    expect(calls[0].url).toContain("/page1/video_reels");
    expect(await new FacebookPublisher().findExisting(c, { since: new Date(), uploadRef: "v1" })).toBeNull();
  });
});

describe("R1408 LinkedIn", () => {
  test("images go up, the post waits until LinkedIn has them, then a multiImage post with each alt text", async () => {
    let n = 0;
    const calls = mockFetch((x) => {
      if (x.url.includes("images?action=initializeUpload")) {
        n++;
        return json({ value: { uploadUrl: `https://www.linkedin.com/dms-uploads/u${n}`, image: `urn:li:image:I${n}` } });
      }
      return new Response(null, { status: 201 });
    });
    const { c, refs } = ctx("carousel", [slide("a", "image/jpeg", "Alt A"), slide("b")]);
    const li = new LinkedInPublisher();
    const ref = await li.upload(c);
    expect(ref).toBe("liimg:urn:li:image:I1,urn:li:image:I2");
    expect(calls.map((x) => [x.method, x.url.split("?")[0]])).toEqual([
      ["POST", "https://api.linkedin.com/rest/images"],
      ["PUT", "https://www.linkedin.com/dms-uploads/u1"],
      ["POST", "https://api.linkedin.com/rest/images"],
      ["PUT", "https://www.linkedin.com/dms-uploads/u2"],
    ]);
    expect(calls[0].body).toEqual({ initializeUploadRequest: { owner: "urn:li:person:me1" } });
    expect(refs).toEqual(["session:liimg:urn:li:image:I1", "session:liimg:urn:li:image:I1,urn:li:image:I2"]);

    mockFetch(() => json({ status: "PROCESSING" }));
    expect(await li.getStatus(c, ref)).toEqual({ state: "processing", ref });
    const post = mockFetch((x) => (x.method === "GET" ? json({ status: "AVAILABLE" }) : new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:7" } })));
    expect(await li.getStatus(c, ref)).toEqual({ state: "published", platformPostId: "urn:li:share:7", url: "https://www.linkedin.com/feed/update/urn:li:share:7" });
    const body = post.at(-1)!.body as { content: unknown; commentary: string };
    expect(body.content).toEqual({ multiImage: { images: [{ id: "urn:li:image:I1", altText: "Alt A" }, { id: "urn:li:image:I2" }] } });
    expect(body.commentary).toBe("Hello\n\n\\#a \\#b");
  });
  test("a personal profile's token can't read an image back (401, 403, 404): the post still goes out; a real fault still stops it", async () => {
    for (const status of [401, 403, 404]) {
      const post = mockFetch((x) => (x.method === "GET" ? json({ message: "Not enough permissions to access: images.GET" }, status) : new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:9" } })));
      const { c } = ctx("carousel", [slide("a"), slide("b")]);
      expect(await new LinkedInPublisher().getStatus(c, "liimg:urn:li:image:I1,urn:li:image:I2")).toMatchObject({ state: "published", platformPostId: "urn:li:share:9" });
      expect(post.filter((x) => x.method === "POST")).toHaveLength(1);
      expect((post.at(-1)!.body as { content: unknown }).content).toEqual({ multiImage: { images: [{ id: "urn:li:image:I1" }, { id: "urn:li:image:I2" }] } });
    }
    // LinkedIn saying an image failed is still final, and a server fault is still an error (never a blind post).
    mockFetch(() => json({ status: "PROCESSING_FAILED" }));
    const { c } = ctx("photo", [slide("a")]);
    expect(await new LinkedInPublisher().getStatus(c, "liimg:urn:li:image:I1")).toMatchObject({ state: "failed", code: "MEDIA_REJECTED" });
    const down = mockFetch(() => json({}, 503));
    await expect(new LinkedInPublisher().getStatus(c, "liimg:urn:li:image:I1")).rejects.toMatchObject({ code: "PLATFORM_DOWN" });
    expect(down.filter((x) => x.method === "POST")).toHaveLength(0);
  });
  test("one photo is a single media post", async () => {
    const post = mockFetch((x) => (x.method === "GET" ? json({ status: "AVAILABLE" }) : new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:8" } })));
    const { c } = ctx("photo", [slide("a")]);
    await new LinkedInPublisher().getStatus(c, "liimg:urn:li:image:I1");
    expect((post.at(-1)!.body as { content: unknown }).content).toEqual({ media: { id: "urn:li:image:I1" } });
  });
});

describe("R1408 X", () => {
  test("photos go up as tweet_image with their alt text, then one post carries every media id with no status wait", async () => {
    let n = 0;
    const calls = mockFetch((x) => (x.url.endsWith("/media/upload/initialize") ? json({ data: { id: `m${++n}` } }) : x.url.endsWith("/tweets") ? json({ data: { id: "t1" } }) : json({})));
    const { c, refs } = ctx("carousel", [slide("a", "image/jpeg", "A cat"), slide("b")]);
    const x = new XPublisher();
    const ref = await x.upload(c);
    expect(ref).toBe("ximg:m1,m2");
    expect(calls.filter((y) => y.url.endsWith("/initialize")).map((y) => (y.body as { media_category: string }).media_category)).toEqual(["tweet_image", "tweet_image"]);
    expect(calls.find((y) => y.url.endsWith("/media/metadata"))!.body).toEqual({ id: "m1", metadata: { alt_text: { text: "A cat" } } });
    expect(refs).toEqual(["session:ximg:m1", "session:ximg:m1,m2"]);
    const before = calls.length;
    const r = await x.publish(c, ref);
    expect(r).toEqual({ state: "published", platformPostId: "t1", url: "https://x.com/me/status/t1" });
    const after = calls.slice(before);
    expect(after.map((y) => y.url)).toEqual(["https://api.x.com/2/tweets"]);
    expect(after[0].body).toEqual({ text: "Hello", media: { media_ids: ["m1", "m2"] } });
  });
  test("a status check on photos looks for the post and never sends a second one", async () => {
    const x = new XPublisher();
    const { c } = ctx("photo", [slide("a")]);
    mockFetch(() => json({ data: [{ id: "t5", attachments: { media_keys: ["3_m2"] } }] }));
    expect(await x.getStatus(c, "ximg:m1,m2")).toEqual({ state: "published", platformPostId: "t5", url: "https://x.com/me/status/t5" });
    const none = mockFetch(() => json({ data: [] }));
    expect((await x.getStatus(c, "ximg:m1")).state).toBe("failed");
    expect(none.some((y) => y.method === "POST")).toBe(false);
    expect(xMediaIds("ximg:a,b")).toEqual(["a", "b"]);
    expect(xMediaIds("123")).toEqual(["123"]);
  });
  test("a video still uploads as tweet_video and waits on X's processing", async () => {
    const calls = mockFetch((y) => (y.url.endsWith("/initialize") ? json({ data: { id: "v1" } }) : y.url.includes("command=STATUS") ? json({ data: { processing_info: { state: "in_progress" } } }) : json({})));
    const { c } = ctx("video", [slide("v", "video/mp4")]);
    const x = new XPublisher();
    expect(await x.upload(c)).toBe("v1");
    expect((calls[0].body as { media_category: string }).media_category).toBe("tweet_video");
    expect(await x.publish(c, "v1")).toEqual({ state: "processing", ref: "v1" });
  });
});

describe("R1408 the composer and the save", () => {
  const fc = src("components/create/FormatComposer.tsx");
  test("the composer lists every place the format can go, and sends one target per place", () => {
    expect(fc).toContain("platformsFor(format, PLATFORMS)");
    expect(fc).toContain('role="checkbox"');
    expect(fc).toContain("targets: to.map((p) => ({");
    // X has no hashtags field: its text carries them.
    expect(fc).toContain('caption: (p === "x" ? slideCopy({ caption: words, hashtags: tags }) : words) || null');
    expect(fc).toContain("/api/accounts/${p}/connect");
    expect(fc).not.toContain('targets: [{ platform: "instagram"');
  });
  test("Facebook photo posts read reactions, comments and shares by post id (a Reel keeps its video insights)", () => {
    const ins = src("lib/insights/post.ts");
    expect(ins).toContain('if (videoId.includes("_")) return facebookPost(acct, videoId);');
    expect(ins).toContain("reactions.summary(true).limit(0),comments.summary(true).limit(0),shares");
  });
});

describe("R1408 coming back from connecting an account", () => {
  test("the composers leave 'connected' to the callback, so it arrives once and the new place is switched on", () => {
    for (const p of ["components/create/FormatComposer.tsx", "components/create/CreateWorkspace.tsx"]) {
      const s = src(p);
      const way = s.split("\n").filter((l) => l.includes("/connect?returnTo="));
      expect(way.length).toBeGreaterThan(0);
      for (const l of way) expect(l).not.toContain("connected=");
    }
    const cb = src("app/api/accounts/[platform]/callback/route.ts");
    expect(cb).toContain("return back(`connected=${p}${notice}`);");
    expect(src("components/create/FormatComposer.tsx")).toContain("const back = connected && isPlatform(connected) ? [connected] : [];");
  });
});

describe("R1408 sending now", () => {
  test("the launch holds a send-now to the format and text rules; a video keeps the worker's check", () => {
    const guard = src("lib/posts/guard-server.ts");
    expect(guard).toContain("export async function assertPostSendable(userId: string, postId: string)");
    expect(guard).toContain('if (format === "video") return;');
    // The call sits in the launch route, or in the module the route hands the launch to.
    const callers = ["app/api/posts/[id]/launch/route.ts", "lib/posts/compose.ts"].filter((p) => existsSync(p)).map(src).join("\n");
    expect(callers).toMatch(/mode === "now"\) await assertPostSendable\(user\.id, (params\.id|postId)\)/);
  });
});

describe("R1408 the assistant writes to the tightest limit", () => {
  test("a post that goes to X asks for a short caption and few hashtags; Instagram keeps its 900", async () => {
    const { photoPrompt, captionRoom } = await import("../lib/ai/photo-caption");
    expect(captionRoom(280)).toBe(220);
    expect(captionRoom(500)).toBe(440);
    expect(captionRoom(2200)).toBe(900);
    expect(photoPrompt(2, "carousel", 280)).toContain("under 220 characters in all");
    expect(photoPrompt(2, "carousel", 280)).toContain("2 or 3 relevant hashtags");
    expect(photoPrompt(2, "carousel")).toContain("under 900 characters in all");
    expect(photoPrompt(2, "carousel")).toContain("5 to 10 relevant hashtags");
    expect(photoPrompt(1, "photo")).not.toContain("Instagram");
  });
  test("a caption that runs long is cut at a line, else at a word, never mid-word", async () => {
    const { fitCaption } = await import("../lib/ai/photo-caption");
    expect(fitCaption("short", 220)).toBe("short");
    expect(fitCaption("first line here\nsecond line that is long", 20)).toBe("first line here");
    expect(fitCaption("one very long first line with many words", 18)).toBe("one very long");
  });
  test("the composer sends that limit, the route takes it, and only live places are offered", () => {
    const fc = src("components/create/FormatComposer.tsx");
    expect(fc).toContain("json: { mediaIds: ids, format, auto, maxChars: aiMax }");
    expect(fc).toContain("const live = useLivePlatforms();");
    expect(fc).toContain("live.includes(p)");
    const route = src("app/api/ai/photo-caption/route.ts");
    expect(route).toContain("maxChars: z.number().int().min(100).max(2200).optional()");
    expect(route).toContain("maxChars, cacheKey: uid");
  });
});
