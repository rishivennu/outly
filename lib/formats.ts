import { PLATFORM_META, type Platform } from "./domain";

/**
 * 1131: what a post is made of. "video" is the original single clip (Reels, Shorts, TikTok and the rest);
 * the other three are built from one or more slides (PostMedia rows). Client-safe: the composer and the
 * publish worker read the same rules, so the app never offers what the platform will refuse.
 */
export const POST_FORMATS = ["video", "photo", "carousel", "story", "text", "document"] as const;
export type PostFormat = (typeof POST_FORMATS)[number];
/** The formats with their own composer (photo, carousel, Story). Lives here, not in the composer: a server page
 *  can't read values out of a "use client" file (it gets a client reference, and /create crashed on it). */
export type SlideFormat = Exclude<PostFormat, "video" | "text" | "document">;
export const SLIDE_FORMATS: readonly SlideFormat[] = ["story", "photo", "carousel"];
export const isSlideFormat = (v: unknown): v is SlideFormat => typeof v === "string" && (SLIDE_FORMATS as readonly string[]).includes(v);
export const isPostFormat = (x: unknown): x is PostFormat => typeof x === "string" && (POST_FORMATS as readonly string[]).includes(x);

export const FORMAT_LABEL: Record<PostFormat, string> = { video: "Video", photo: "Photo", carousel: "Carousel", story: "Story", text: "Text", document: "Document" };

/** R1425: a post made of words only, with no file. Bluesky and Telegram take one too (R1426/R1427). */
export const TEXT_PLATFORMS: readonly Platform[] = ["x", "threads", "facebook", "linkedin", "bluesky", "telegram"];
export const isTextFormat = (v: unknown): v is "text" => v === "text";
/** Names only the four that are always live, so the sentence stays true while Bluesky or Telegram is switched off. */
export const TEXT_WHERE = "Text posts go to X, Threads, Facebook and LinkedIn.";

/**
 * R1445: one PDF that LinkedIn shows as pages to swipe through. LinkedIn takes up to 100 MB and 300 pages; Outlly
 * takes 40 MB for now (the server reads the whole file to count its pages). Behind the Release 3 switch "linkedinPdf".
 */
export const DOCUMENT_PLATFORMS: readonly Platform[] = ["linkedin"];
export const isDocumentFormat = (v: unknown): v is "document" => v === "document";
export const DOC_MIME = "application/pdf";
export const isPdfMime = (m: string | null | undefined) => m === DOC_MIME;
/** A picked file that is a PDF, by its type or (some systems send no type) its name. */
export const isPdfFile = (f: { name: string; type: string }) => isPdfMime(f.type) || /\.pdf$/i.test(f.name);
export const MAX_DOC_BYTES = 40 * 1024 * 1024;
export const MAX_DOC_PAGES = 300;
export const DOC_WHERE = "Documents go to LinkedIn only.";

/** Instagram takes up to 20 slides in one carousel (images, videos or a mix). */
export const MAX_SLIDES = 20;
/** Instagram's image limit: JPEG, 8 MB. Images are made into JPEGs in the browser before upload. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const IMAGE_MIME = ["image/jpeg", "image/png", "image/webp"] as const;
/** Feed photos must sit between 4:5 (tall) and 1.91:1 (wide); the browser crops into that range. */
export const FEED_MIN_RATIO = 4 / 5;
export const FEED_MAX_RATIO = 1.91;

export const isImageMime = (m: string | null | undefined) => !!m && m.startsWith("image/");
export const isVideoMime = (m: string | null | undefined) => m === "video/mp4" || m === "video/quicktime";

/**
 * R1408: what each destination takes for a photo post or a carousel. Instagram keeps its 1131 rules; Threads takes
 * a real carousel (photos and videos), while Facebook, LinkedIn and X put several photos in one post (photos only,
 * X up to 4). Stories stay Instagram's. Video goes everywhere it always did.
 */
interface SlideRules {
  name: string;
  /** Image types it takes. The composer makes every photo a JPEG, so only an older library file can be another type. */
  images: readonly string[];
  imageBytes: number;
  /** Instagram only: feed photos sit between 4:5 and 1.91:1, and every carousel slide takes the first one's shape. */
  feedShape: boolean;
  carouselMax: number;
  /** Videos inside a carousel (longest, biggest), or null when a post with several files takes photos only. */
  carouselVideo: { max: number; bytes: number } | null;
}
const MB = 1024 * 1024;
const RULES: Partial<Record<Platform, SlideRules>> = {
  instagram: { name: "Instagram", images: ["image/jpeg"], imageBytes: MAX_IMAGE_BYTES, feedShape: true, carouselMax: MAX_SLIDES, carouselVideo: { max: 900, bytes: 300e6 } },
  threads: { name: "Threads", images: ["image/jpeg", "image/png"], imageBytes: 8 * MB, feedShape: false, carouselMax: 20, carouselVideo: { max: 300, bytes: 1e9 } },
  facebook: { name: "Facebook", images: ["image/jpeg", "image/png", "image/webp"], imageBytes: 4 * MB, feedShape: false, carouselMax: MAX_SLIDES, carouselVideo: null },
  linkedin: { name: "LinkedIn", images: ["image/jpeg", "image/png"], imageBytes: 8 * MB, feedShape: false, carouselMax: MAX_SLIDES, carouselVideo: null },
  x: { name: "X", images: ["image/jpeg", "image/png", "image/webp"], imageBytes: 5 * MB, feedShape: false, carouselMax: 4, carouselVideo: null },
  // Bluesky keeps photos under 1 MB; the publisher shrinks anything bigger, so this is the size it starts from.
  bluesky: { name: "Bluesky", images: ["image/jpeg", "image/png", "image/webp"], imageBytes: 8 * MB, feedShape: false, carouselMax: 4, carouselVideo: null },
  // Telegram albums mix photos and videos; bots send files up to 50 MB and set no length.
  telegram: { name: "Telegram", images: ["image/jpeg", "image/png", "image/webp"], imageBytes: 10 * MB, feedShape: false, carouselMax: 10, carouselVideo: { max: Number.POSITIVE_INFINITY, bytes: 50e6 } },
};
const SLIDE_PLATFORMS = Object.keys(RULES) as Platform[];
const SUPPORT: Record<Exclude<PostFormat, "video">, readonly Platform[]> = {
  story: ["instagram"],
  photo: SLIDE_PLATFORMS,
  carousel: SLIDE_PLATFORMS,
  text: TEXT_PLATFORMS,
  document: DOCUMENT_PLATFORMS,
};
export function supportsFormat(p: Platform, f: PostFormat) {
  return f === "video" || SUPPORT[f].includes(p);
}
/** R1408: the most files one carousel can have on this platform (X takes 4). */
export const carouselMaxFor = (p: Platform) => RULES[p]?.carouselMax ?? MAX_SLIDES;
/** R1408: true when a post with several files can carry a video on this platform (Instagram, Threads). */
export const carouselTakesVideo = (p: Platform) => !!RULES[p]?.carouselVideo;
export const platformsFor = (f: PostFormat, all: readonly Platform[]) => all.filter((p) => supportsFormat(p, f));

/** Stories have no caption, no comments and no cover on Instagram. */
export const takesCaption = (f: PostFormat) => f !== "story";
export const takesFirstComment = (f: PostFormat) => f !== "story";

export interface SlideFacts {
  mimeType: string;
  size: number;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  /** R1445: a PDF's pages (null when not known). */
  pages?: number | null;
}
export interface FormatIssue {
  level: "error" | "warning";
  message: string;
}

/** The format a set of files makes by default: one video a video, one image a photo, several a carousel. */
export function defaultFormat(items: Pick<SlideFacts, "mimeType">[]): PostFormat {
  if (items.length > 1) return "carousel";
  if (items[0] && isPdfMime(items[0].mimeType)) return "document";
  return items[0] && isImageMime(items[0].mimeType) ? "photo" : "video";
}

/** The formats a set of files can be posted as (the switch in the composer). No files at all is a text post (R1425). */
export function formatsFor(items: Pick<SlideFacts, "mimeType">[]): PostFormat[] {
  if (items.length > 1) return ["carousel"];
  if (!items[0]) return ["text"];
  if (isPdfMime(items[0].mimeType)) return ["document"];
  return isImageMime(items[0].mimeType) ? ["photo", "story"] : ["video", "story"];
}

const ratio = (s: SlideFacts) => (s.width && s.height ? s.width / s.height : null);
const secs = (n: number) => `${Math.round(n)}s`;

const typeList = (m: readonly string[]) => {
  const n = m.map((x) => (x === "image/jpeg" ? "JPEG" : x === "image/png" ? "PNG" : x === "image/webp" ? "WebP" : x.replace("image/", "").toUpperCase()));
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} or ${n[n.length - 1]}` : n[0];
};

/**
 * Everything that stops (error) or should give pause (warning) before a non-video post goes to a platform.
 * Video posts keep their per-platform validateMedia checks; this is only for photo, carousel and story.
 */
export function formatIssues(p: Platform, f: PostFormat, items: SlideFacts[]): FormatIssue[] {
  if (f === "video") return [];
  if (f === "text") {
    // The words themselves (empty, over the limit) are checked by lib/posts/limits.ts and the save rules.
    if (!supportsFormat(p, f)) return [{ level: "error", message: `${PLATFORM_META[p].name} needs a photo or a video. ${TEXT_WHERE}` }];
    return items.length ? [{ level: "error", message: "A text post has no files. Make it a photo or video post to add one." }] : [];
  }
  if (f === "document") {
    if (!supportsFormat(p, f)) return [{ level: "error", message: `${PLATFORM_META[p].name} can't take a document from Outlly yet. ${DOC_WHERE}` }];
    if (!items.length) return [{ level: "error", message: "Add a PDF first." }];
    const issues: FormatIssue[] = [];
    if (items.length > 1) issues.push({ level: "error", message: "A document post is one PDF." });
    const s = items[0];
    if (!isPdfMime(s.mimeType)) issues.push({ level: "error", message: "A document post needs a PDF." });
    else {
      if (s.size > MAX_DOC_BYTES) issues.push({ level: "error", message: `The PDF is over ${MAX_DOC_BYTES / MB} MB. Outlly takes PDFs up to ${MAX_DOC_BYTES / MB} MB for now.` });
      if (s.pages != null && s.pages > MAX_DOC_PAGES) issues.push({ level: "error", message: `The PDF has ${s.pages} pages. LinkedIn takes up to ${MAX_DOC_PAGES}.` });
    }
    return issues;
  }
  const out: FormatIssue[] = [];
  const rules = RULES[p];
  const name = rules?.name ?? PLATFORM_META[p].name;
  if (!rules || !supportsFormat(p, f)) return [{ level: "error", message: `${name} can't take a ${FORMAT_LABEL[f].toLowerCase()} from Outlly yet.` }];
  if (!items.length) return [{ level: "error", message: "Add a photo or video first." }];
  const ig = p === "instagram";
  const imageCheck = (s: SlideFacts, where: string) => {
    if (!rules.images.includes(s.mimeType))
      out.push({ level: "error", message: ig ? `${where} needs to be a JPEG. Upload it again and Outlly will convert it.` : `${where} needs to be a ${typeList(rules.images)} for ${name}. Upload it again and Outlly will convert it.` });
    if (s.size > rules.imageBytes) out.push({ level: "error", message: `${where} is over ${name}'s ${Math.round(rules.imageBytes / MB)} MB limit for images.` });
  };
  const videoCheck = (s: SlideFacts, where: string, max: number, maxBytes: number) => {
    if (!isVideoMime(s.mimeType)) out.push({ level: "error", message: `${where} needs to be an MP4 or MOV.` });
    if (s.size > maxBytes) out.push({ level: "error", message: `${where} is over ${name}'s ${Math.round(maxBytes / 1e6)} MB limit here.` });
    if (s.duration && s.duration > max) out.push({ level: "error", message: `${where} is ${secs(s.duration)}. ${name} takes up to ${secs(max)} here.` });
    if (ig && s.duration && s.duration < 3) out.push({ level: "error", message: `${where} is under 3 seconds. Instagram needs at least 3.` });
    if (s.duration == null && isVideoMime(s.mimeType)) out.push({ level: "warning", message: `We couldn't read how long ${where.toLowerCase()} is, so ${name} will check its length when it goes up.` });
  };
  const outsideFeed = (s: SlideFacts) => {
    const r = ratio(s);
    return rules.feedShape && r !== null && (r < FEED_MIN_RATIO - 0.01 || r > FEED_MAX_RATIO + 0.01);
  };

  if (f === "story") {
    if (items.length > 1) out.push({ level: "error", message: "A Story is one photo or one video. Post the others as a carousel." });
    const s = items[0];
    if (isImageMime(s.mimeType)) imageCheck(s, "The photo");
    else videoCheck(s, "The video", 60, 100e6);
    const r = ratio(s);
    if (r && r > 0.7) out.push({ level: "warning", message: "Stories fill a tall 9:16 screen. This one will show with space around it." });
    return out;
  }
  if (f === "photo") {
    if (items.length > 1) out.push({ level: "error", message: "A photo post is one image. Two or more make a carousel." });
    const s = items[0];
    if (!isImageMime(s.mimeType)) out.push({ level: "error", message: "A photo post needs an image." });
    else imageCheck(s, "The photo");
    if (outsideFeed(s)) out.push({ level: "error", message: "Instagram feed photos must be between 4:5 tall and 1.91:1 wide. Upload it again and Outlly will crop it to fit." });
    return out;
  }
  // carousel
  if (items.length < 2) out.push({ level: "error", message: "A carousel needs at least 2 slides." });
  if (items.length > rules.carouselMax)
    out.push({ level: "error", message: rules.carouselMax === MAX_SLIDES ? `A carousel takes up to ${MAX_SLIDES} slides. This one has ${items.length}.` : `Outlly sends up to ${rules.carouselMax} photos in one ${name} post. This one has ${items.length}.` });
  let videos = 0;
  items.forEach((s, i) => {
    const where = `Slide ${i + 1}`;
    if (isImageMime(s.mimeType)) {
      imageCheck(s, where);
      if (outsideFeed(s)) out.push({ level: "error", message: `${where} is outside 4:5 to 1.91:1. Upload it again and Outlly will crop it to fit.` });
    } else if (isPdfMime(s.mimeType)) out.push({ level: "error", message: `${where} is a PDF. A PDF goes up on its own, as a LinkedIn document.` });
    else if (rules.carouselVideo) videoCheck(s, where, rules.carouselVideo.max, rules.carouselVideo.bytes);
    else videos++;
  });
  if (videos) out.push({ level: "error", message: `${name} can't mix a video into a post with several photos. Take out the ${videos === 1 ? "video" : "videos"} or switch ${name} off for this post.` });
  const first = ratio(items[0]);
  if (rules.feedShape && first && items.slice(1).some((s) => { const r = ratio(s); return r !== null && Math.abs(r - first) > 0.02; }))
    out.push({ level: "warning", message: "Instagram crops every slide to the shape of the first one. Slides with a different shape lose their edges." });
  return out;
}
