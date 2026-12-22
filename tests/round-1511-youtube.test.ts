/**
 * R1511: the Clipper takes a YouTube link, and has its own icon in the sidebar. The link is read and judged in pure
 * code (youtube-core); the fetch runs in the clip worker; the job waits at stage "fetch" with no video until it is
 * stored. These pin the link rules, the judgement of what yt-dlp reports, the file pick inside the account's room,
 * the progress and error words, the state machine around "fetch", and the wiring that makes it run.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  FETCH_FAILED,
  INFO_WORDS,
  LINK_WORDS,
  PROGRESS_TEMPLATE,
  YT_MAX_BYTES,
  YT_MAX_SEC,
  budgetLine,
  fetchProblem,
  fetchProgress,
  infoProblem,
  parseSourceMeta,
  parseYouTubeUrl,
  pickFormats,
  progressLine,
  sizeOf,
  tooLongLine,
  ytFileName,
  type YtFormat,
} from "../lib/clipper/youtube-core";
import { BROWSER_MAX_SEC } from "../lib/clipper/executor-core";
import { FETCH_STAGE, JOB_PHASES, MIN_SOURCE_SEC, nextState, overallProgress, phaseOf, stageWords } from "../lib/clipper/settings-core";
import { CLIP_STEPS, PHASE_WORD, jobBadge, liveJob, screenFor, stepLabels, stepStates } from "../components/clipper/view-core";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ID = "AbCdEfGhI_0";
const NOW = Date.parse("2026-12-18T10:00:00Z");

describe("R1511 the link", () => {
  test("every common shape of a video link gives the id and one canonical URL", () => {
    const good = [
      `https://www.youtube.com/watch?v=${ID}`,
      `https://youtube.com/watch?v=${ID}&t=42s&si=xyz`,
      `http://m.youtube.com/watch?feature=share&v=${ID}`,
      `https://music.youtube.com/watch?v=${ID}&list=RDAMVM${ID}`,
      `https://youtu.be/${ID}?si=abc123`,
      `youtu.be/${ID}`,
      `www.youtube.com/shorts/${ID}`,
      `https://www.youtube.com/live/${ID}?feature=shared`,
      `https://www.youtube.com/embed/${ID}`,
      `https://www.youtube-nocookie.com/embed/${ID}?start=10`,
      `https://www.youtube.com/watch?v=${ID}&list=PL0123456789abcdef&index=3`,
      `  https://YOUTU.BE/${ID}  `,
    ];
    for (const g of good) {
      const r = parseYouTubeUrl(g);
      expect(r, g).toEqual({ ok: true, id: ID, url: `https://www.youtube.com/watch?v=${ID}` });
    }
  });

  test("what is not one video is refused in words that say what to paste instead", () => {
    const err = (s: string) => {
      const r = parseYouTubeUrl(s);
      return r.ok ? null : r.error;
    };
    expect(err("")).toBe(LINK_WORDS.empty);
    expect(err("   ")).toBe(LINK_WORDS.empty);
    expect(err("https://www.youtube.com/playlist?list=PL0123456789abcdef")).toBe(LINK_WORDS.playlist);
    expect(err("https://www.youtube.com/@somechannel")).toBe(LINK_WORDS.channel);
    expect(err("https://www.youtube.com/channel/UC0123456789")).toBe(LINK_WORDS.channel);
    expect(err("https://vimeo.com/123456")).toBe(LINK_WORDS.notYoutube);
    expect(err("https://example.com/watch?v=" + ID)).toBe(LINK_WORDS.notYoutube);
    expect(err("https://youtube.com.evil.example/watch?v=" + ID)).toBe(LINK_WORDS.bad);
    expect(err("https://www.youtube.com/watch?v=short")).toBe(LINK_WORDS.bad);
    expect(err("https://www.youtube.com/watch?v=" + ID + "x")).toBe(LINK_WORDS.bad);
    expect(err("https://www.youtube.com/")).toBe(LINK_WORDS.bad);
    expect(err("javascript:alert(1)")).toBe(LINK_WORDS.bad);
    expect(err("ftp://youtu.be/" + ID)).toBe(LINK_WORDS.bad);
    expect(err(`https://user:pw@youtu.be/${ID}`)).toBe(LINK_WORDS.bad);
    expect(err(`https://youtu.be/${ID} and more`)).toBe(LINK_WORDS.bad);
    expect(err("x".repeat(3000))).toBe(LINK_WORDS.bad);
  });
});

describe("R1511 what yt-dlp says about the video", () => {
  const ok = { _type: "video", id: ID, title: "A talk", duration: 20 * 60, live_status: "not_live", availability: "public", age_limit: 0 };
  test("a public video of a clippable length passes", () => {
    expect(infoProblem(ok)).toBeNull();
  });
  test("live, upcoming, private, members, premium, sign-in, age, DRM and lengths each get their own words", () => {
    expect(infoProblem(null)).toBe(INFO_WORDS.unknown);
    expect(infoProblem({ ...ok, _type: "playlist" })).toBe(LINK_WORDS.playlist);
    expect(infoProblem({ ...ok, live_status: "is_live" })).toBe(INFO_WORDS.live);
    expect(infoProblem({ ...ok, live_status: null, is_live: true })).toBe(INFO_WORDS.live);
    expect(infoProblem({ ...ok, live_status: "is_upcoming" })).toBe(INFO_WORDS.upcoming);
    expect(infoProblem({ ...ok, live_status: "post_live" })).toBe(INFO_WORDS.postLive);
    expect(infoProblem({ ...ok, availability: "private" })).toBe(INFO_WORDS.private);
    expect(infoProblem({ ...ok, availability: "subscriber_only" })).toBe(INFO_WORDS.members);
    expect(infoProblem({ ...ok, availability: "premium_only" })).toBe(INFO_WORDS.premium);
    expect(infoProblem({ ...ok, availability: "needs_auth" })).toBe(INFO_WORDS.signIn);
    expect(infoProblem({ ...ok, age_limit: 18 })).toBe(INFO_WORDS.age);
    expect(infoProblem({ ...ok, _has_drm: true })).toBe(INFO_WORDS.drm);
    expect(infoProblem({ ...ok, duration: null })).toBe(INFO_WORDS.noLength);
    expect(infoProblem({ ...ok, duration: 30 })).toContain("30 seconds");
    expect(infoProblem({ ...ok, duration: YT_MAX_SEC + 60 })).toBe(tooLongLine(YT_MAX_SEC + 60));
    expect(infoProblem({ ...ok, duration: 3 * 3600 })).toContain("over 2 hours");
    // A previously live stream that YouTube saved is an ordinary video.
    expect(infoProblem({ ...ok, live_status: "was_live" })).toBeNull();
  });
  test("the ceiling is the tab's: listening still runs in the browser", () => {
    expect(YT_MAX_SEC).toBe(BROWSER_MAX_SEC);
    expect(tooLongLine(55 * 60)).toContain("55 minutes");
    expect(tooLongLine(55 * 60)).toContain("up to 40 minutes");
    expect(MIN_SOURCE_SEC).toBeGreaterThan(0);
  });
});

describe("R1511 which files to fetch", () => {
  const D = 600;
  const f = (o: Partial<YtFormat> & { format_id: string }): YtFormat => ({ protocol: "https", ...o });
  const MB = 1024 * 1024;
  const formats: YtFormat[] = [
    f({ format_id: "sb0", vcodec: "none", acodec: "none", protocol: "mhtml" }),
    f({ format_id: "139", vcodec: "none", acodec: "mp4a.40.5", abr: 48, filesize: 3 * MB }),
    f({ format_id: "140", vcodec: "none", acodec: "mp4a.40.2", abr: 129, filesize: 9 * MB }),
    f({ format_id: "251", vcodec: "none", acodec: "opus", abr: 130, filesize: 8 * MB }),
    f({ format_id: "18", vcodec: "avc1.42001E", acodec: "mp4a.40.2", height: 360, filesize: 20 * MB }),
    f({ format_id: "134", vcodec: "avc1.4d401e", acodec: "none", height: 360, filesize: 15 * MB }),
    f({ format_id: "136", vcodec: "avc1.4d401f", acodec: "none", height: 720, filesize: 60 * MB }),
    f({ format_id: "247", vcodec: "vp9", acodec: "none", height: 720, filesize: 40 * MB }),
    f({ format_id: "137", vcodec: "avc1.640028", acodec: "none", height: 1080, filesize: 150 * MB }),
    f({ format_id: "248", vcodec: "vp9", acodec: "none", height: 1080, filesize: 100 * MB }),
    f({ format_id: "401", vcodec: "av01.0.12M.08", acodec: "none", height: 2160, filesize: 900 * MB }),
    f({ format_id: "96", vcodec: "avc1.640028", acodec: "mp4a.40.2", height: 1080, protocol: "m3u8_native", tbr: 5000 }),
    f({ format_id: "999", vcodec: "avc1.640028", acodec: "none", height: 1080, filesize: 10 * MB, has_drm: true }),
  ];
  test("the tallest picture up to 1080p, H.264 first, with AAC sound, when the room allows", () => {
    const p = pickFormats(formats, D, 10 * 1024 * MB);
    expect(p).toMatchObject({ ok: true, formatSpec: "137+140", height: 1080, bytes: 159 * MB });
  });
  test("tighter room: the same height in a smaller codec, then a lower height", () => {
    expect(pickFormats(formats, D, 120 * MB)).toMatchObject({ ok: true, formatSpec: "248+140", height: 1080 });
    expect(pickFormats(formats, D, 70 * MB)).toMatchObject({ ok: true, formatSpec: "136+140", height: 720 });
    expect(pickFormats(formats, D, 25 * MB)).toMatchObject({ ok: true, formatSpec: "134+140", height: 360 });
  });
  test("nothing fits: refused with the smallest good copy's size, never a picture under 360p", () => {
    // A 144p copy (1 MB + 9 MB sound) would fit the 12 MB of room, but it is never fetched; the smallest good copy is the 20 MB 360p file.
    const tiny = [...formats, f({ format_id: "160", vcodec: "avc1.4d400c", acodec: "none", height: 144, filesize: 1 * MB })];
    const p = pickFormats(tiny, D, 12 * MB);
    expect(p.ok).toBe(false);
    if (!p.ok) {
      expect(p.error).toBe("");
      expect(p.needBytes).toBe(20 * MB);
    }
  });
  test("live pieces (HLS), DRM files and storyboards are never picked; 4K is never fetched", () => {
    const p = pickFormats(formats, D, 10 * 1024 * MB);
    expect(p.ok && p.ids).not.toContain("96");
    expect(p.ok && p.ids).not.toContain("999");
    expect(p.ok && p.ids).not.toContain("401");
    expect(p.ok && p.ids).not.toContain("sb0");
  });
  test("the room is capped by what the tab can read back", () => {
    const big = [f({ format_id: "137", vcodec: "avc1", acodec: "none", height: 1080, filesize: YT_MAX_BYTES }), f({ format_id: "140", vcodec: "none", acodec: "mp4a.40.2", filesize: MB })];
    expect(pickFormats(big, D, Infinity).ok).toBe(false);
  });
  test("a video YouTube only has below 360p is refused as blurry, not as too big", () => {
    const old = [
      f({ format_id: "140", vcodec: "none", acodec: "mp4a.40.2", filesize: 300_000 }),
      f({ format_id: "160", vcodec: "avc1.4D400B", acodec: "none", height: 144, filesize: 195_000 }),
      f({ format_id: "133", vcodec: "avc1.4D400C", acodec: "none", height: 240, filesize: 433_000 }),
      f({ format_id: "18", vcodec: "avc1.42001E", acodec: "mp4a.40.2", height: 240, filesize_approx: 635_000 }),
    ];
    expect(pickFormats(old, 19, 1024 * MB)).toEqual({ ok: false, error: INFO_WORDS.lowRes });
    expect(INFO_WORDS.lowRes).not.toMatch(/too big/);
  });
  test("a single file with both is the fallback", () => {
    const only = formats.filter((x) => x.format_id === "18");
    expect(pickFormats(only, D, 100 * MB)).toMatchObject({ ok: true, formatSpec: "18", height: 360 });
  });
  test("no sound, no picture, nothing usable", () => {
    expect(pickFormats(formats.filter((x) => x.acodec === "none"), D, 1e12)).toEqual({ ok: false, error: INFO_WORDS.noSound });
    expect(pickFormats(formats.filter((x) => x.vcodec === "none" && x.acodec !== "none"), D, 1e12)).toEqual({ ok: false, error: INFO_WORDS.noPicture });
    expect(pickFormats([], D, 1e12).ok).toBe(false);
    expect(pickFormats(null, D, 1e12).ok).toBe(false);
  });
  test("a size from the bitrate when YouTube gives none; unknown sizes are skipped", () => {
    expect(sizeOf(f({ format_id: "x", tbr: 1000 }), 60)).toBe(1000 * 125 * 60);
    expect(sizeOf(f({ format_id: "x", filesize_approx: 1234.5 }), 60)).toBe(1235);
    expect(sizeOf(f({ format_id: "x" }), 60)).toBeNull();
  });
  test("the words when nothing fits name the limit that binds", () => {
    expect(budgetLine(24 * MB, { bytes: 10 * MB, why: "storage" })).toContain("storage you have left (about 24 MB even at 360p)");
    expect(budgetLine(24 * MB, { bytes: 10 * MB, why: "file" })).toContain("plan's 10 MB per video");
    expect(budgetLine(undefined, { bytes: 1, why: "tab" })).toBe("That video is too big to listen to in the browser. Pick a shorter video.");
  });
});

describe("R1511 the download", () => {
  test("yt-dlp's progress lines are read; anything else is not", () => {
    expect(PROGRESS_TEMPLATE.startsWith("download:YTP ")).toBe(true);
    expect(progressLine("YTP 137 1048576 2097152 NA")).toEqual({ formatId: "137", done: 1048576, total: 2097152 });
    expect(progressLine("YTP 140 500 NA 900.5")).toEqual({ formatId: "140", done: 500, total: 900.5 });
    expect(progressLine("YTP 140 NA NA NA")).toBeNull();
    expect(progressLine("[download] 50% of 10MiB")).toBeNull();
    expect(progressLine("")).toBeNull();
  });
  test("progress is the share of the planned bytes, never 1 before the file is stored", () => {
    const plan = { bytes: 100, sizes: { a: 90, b: 10 } };
    expect(fetchProgress({}, plan)).toBe(0);
    expect(fetchProgress({ a: 45 }, plan)).toBe(0.45);
    expect(fetchProgress({ a: 90, b: 10 }, plan)).toBe(0.99);
    expect(fetchProgress({ a: 500 }, plan)).toBe(0.9);
    expect(fetchProgress({ a: 1 }, { bytes: 0, sizes: {} })).toBe(0);
  });
  test("yt-dlp errors become plain words; the raw text is never shown", () => {
    expect(fetchProblem("ERROR: [youtube] x: Private video. Sign in if you've been granted access")).toBe(INFO_WORDS.private);
    expect(fetchProblem("ERROR: [youtube] x: Sign in to confirm you're not a bot. Use --cookies")).toContain("refusing our server");
    expect(fetchProblem("ERROR: unable to download video data: HTTP Error 429: Too Many Requests")).toContain("refusing our server");
    expect(fetchProblem("ERROR: [youtube] x: The uploader has not made this video available in your country")).toContain("country our server is in");
    expect(fetchProblem("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.")).toBe(INFO_WORDS.age);
    expect(fetchProblem("ERROR: [youtube] x: Join this channel to get access to members-only content")).toBe(INFO_WORDS.members);
    expect(fetchProblem("ERROR: [youtube] x: Video unavailable")).toContain("unavailable on YouTube");
    expect(fetchProblem("ERROR: [youtube] x: This live event will begin in 3 hours.")).toBe(INFO_WORDS.upcoming);
    expect(fetchProblem("OSError: [Errno 28] No space left on device")).toContain("disk space");
    expect(fetchProblem("Traceback ... KeyError: 'secret-ish'")).toBe(FETCH_FAILED);
    expect(fetchProblem("")).toBe(FETCH_FAILED);
  });
  test("the stored file is named after the title, safely", () => {
    expect(ytFileName("My talk: part 1/2?", ID)).toBe("My talk part 1 2.mp4");
    expect(ytFileName("...hidden", ID)).toBe("hidden.mp4");
    expect(ytFileName("", ID)).toBe(`youtube-${ID}.mp4`);
    expect(ytFileName(null, ID)).toBe(`youtube-${ID}.mp4`);
    expect(ytFileName("x".repeat(200), ID).length).toBe(84);
  });
  test("the job's source note is read defensively", () => {
    expect(parseSourceMeta(null)).toBeNull();
    expect(parseSourceMeta("{bad")).toBeNull();
    expect(parseSourceMeta(JSON.stringify({ provider: "vimeo", videoId: ID }))).toBeNull();
    expect(parseSourceMeta(JSON.stringify({ provider: "youtube", videoId: "nope" }))).toBeNull();
    expect(parseSourceMeta(JSON.stringify({ provider: "youtube", videoId: ID, title: "T", channel: 5, filed: { uploadedById: "u1", workspaceKey: 3 }, height: 720 }))).toEqual({
      provider: "youtube",
      videoId: ID,
      title: "T",
      channel: null,
      filed: { uploadedById: "u1", workspaceKey: null },
      height: 720,
    });
  });
});

describe("R1511 the fetch stage", () => {
  const at = { heartbeatAt: new Date(NOW - 60 * 60_000).toISOString(), updatedAt: new Date(NOW - 60 * 60_000).toISOString() };
  test("only the fetch moves a job out of it: no tab may start or report on it", () => {
    expect(FETCH_STAGE).toBe("fetch");
    expect(nextState({ status: "queued", stage: "fetch" }, "start")).toBeNull();
    expect(nextState({ status: "failed", stage: "fetch" }, "start")).toBeNull();
    expect(nextState({ status: "running", stage: "fetch" }, "transcribed")).toBeNull();
    expect(nextState({ status: "running", stage: "fetch" }, "detected")).toBeNull();
    expect(nextState({ status: "failed", stage: "fetch" }, "retry")).toEqual({ status: "queued", stage: "fetch" });
    expect(nextState({ status: "running", stage: "fetch" }, "cancel")).toEqual({ status: "cancelled", stage: "fetch" });
    expect(nextState({ status: "running", stage: "fetch" }, "fail")).toEqual({ status: "failed", stage: "fetch" });
    // After the fetch the job is an ordinary queued upload job.
    expect(nextState({ status: "queued", stage: "transcribe" }, "start")).toEqual({ status: "running", stage: "transcribe" });
  });
  test("its words, phase and bar", () => {
    expect(overallProgress("fetch", 0.8)).toBe(0);
    expect(stageWords({ status: "queued", stage: "fetch" })).toBe("Waiting for the server to fetch the video");
    expect(stageWords({ status: "running", stage: "fetch", progress: 0 })).toBe("Asking YouTube for the video");
    expect(stageWords({ status: "running", stage: "fetch", progress: 0.4 })).toBe("Fetching the video from YouTube");
    expect(stageWords({ status: "failed", stage: "fetch", error: INFO_WORDS.private })).toBe(`Stopped: ${INFO_WORDS.private}`);
    expect(JOB_PHASES).toContain("fetching");
    expect(phaseOf({ status: "queued", stage: "fetch" }, { rendering: 0, pending: 0 })).toBe("fetching");
    expect(phaseOf({ status: "running", stage: "fetch" }, { rendering: 0, pending: 0 })).toBe("fetching");
    expect(phaseOf({ status: "failed", stage: "fetch" }, { rendering: 0, pending: 0 })).toBe("failed");
    expect(PHASE_WORD.fetching).toBe("Fetching from YouTube");
    expect(liveJob({ status: "queued", stage: "fetch" }).phase).toBe("fetching");
  });
  test("a fetch is the server's: never stalled for lack of a tab, however old", () => {
    expect(screenFor({ status: "queued", stage: "fetch", ...at }, NOW)).toBe("processing");
    expect(screenFor({ status: "running", stage: "fetch", ...at }, NOW)).toBe("processing");
    expect(screenFor({ status: "failed", stage: "fetch", ...at }, NOW)).toBe("failed");
    expect(jobBadge({ status: "running", stage: "fetch", ...at }, NOW)).toEqual({ label: "Fetching", tone: "busy" });
    // Fetched, not started: the tab that pasted it starts it; any other tab offers to.
    expect(screenFor({ status: "queued", stage: "transcribe", ...at }, NOW)).toBe("stalled");
  });
  test("the first step is the fetch", () => {
    expect(stepStates({ job: { status: "running", stage: "fetch" } })).toEqual(["active", "next", "next", "next"]);
    expect(stepStates({ job: { status: "failed", stage: "fetch" } })).toEqual(["stopped", "next", "next", "next"]);
    expect(stepLabels(true)).toEqual(["Fetch", "Listen", "Find moments", "Make clips"]);
    expect(stepLabels(false)).toEqual(CLIP_STEPS);
  });
});

describe("R1511 wiring", () => {
  test("the sidebar gives the Clipper its own icon, not Content's", () => {
    expect(read("components/shell/nav-items.ts")).toContain('"/clipper": "clipper"');
    const icons = read("components/icons/animated/index.tsx");
    expect(icons).toMatch(/clipper: ScissorsIcon/);
    expect(icons).not.toMatch(/clipper: ContentIcon/);
    expect(read("components/icons/animated/nav-extra.tsx")).toContain("export const ScissorsIcon");
  });
  test("the image carries a pinned, checksummed yt-dlp", () => {
    const d = read("Dockerfile");
    expect(d).toContain("releases/download/2026.12.12/yt-dlp_linux");
    expect(d).toMatch(/[0-9a-f]{64} {2}\/usr\/local\/bin\/yt-dlp" \| sha256sum -c -/);
  });
  test("the schema has the link columns in both files", () => {
    for (const p of ["prisma/schema.template.prisma", "prisma/schema.prisma"]) {
      const s = read(p);
      expect(s, p).toMatch(/sourceUrl\s+String\?/);
      expect(s, p).toMatch(/sourceMeta\s+String\?/);
      expect(s, p).toMatch(/fetchAttempts Int\s+@default\(0\)/);
      expect(s, p).toContain("@@index([status, stage])");
    }
  });
  test("the worker fetches beside its renders and stays idle only when neither had work; both sweeps look after fetches", () => {
    const w = read("app/api/internal/clipper/worker/route.ts");
    expect(w).toContain("drainFetches(deadline)");
    expect(w).toContain("idle: r.idle && fetched === 0 && editor === 0 && !ed.held"); // R1564: Editor exports count as work, a held one is not idle
    expect(read("lib/queue/sweeper.ts")).toContain("sweepFetches()");
    const c = read("app/api/cron/sweep/route.ts");
    expect(c).toContain("sweepFetches(now)");
    expect(c).toContain("clipRenders, editorExports, clipFetches,"); // R1564 editorExports
  });
  test("the web process never runs yt-dlp in job mode; the worker never hands fetches to itself", () => {
    const y = read("lib/clipper/youtube.ts");
    expect(y).toContain('if (mode === "job" && !w.isWorkerProcess()) return w.workerConfigured() ? "worker" : "none";');
    expect(y).toContain("if (w.isWorkerProcess()) return true;");
    expect(y).toContain("await recordUpload(media, size)");
    expect(y).toContain('redirect: "error"');
  });
  test("the studio offers the link box only when the server can fetch, and follows the job", () => {
    expect(read("app/api/clipper/allowance/route.ts")).toContain('youtube: f !== "none"');
    const s = read("components/clipper/ClipperStudio.tsx");
    expect(s).toContain("{youtubeOn && <YouTubeLink onSubmit={onLink} disabled={active} />}");
    expect(s).toContain('"/api/clipper/youtube"');
    expect(s).toContain("ytMine.current = j.id;");
    expect(read("app/api/clipper/youtube/route.ts")).toContain("fileOrigin(user)");
  });
});

describe("R1511 review fixes", () => {
  const MB = 1024 * 1024;
  const f = (o: Partial<YtFormat> & { format_id: string }): YtFormat => ({ protocol: "https", ...o });
  test("a vertical source is judged by its short side: 1080x1920 is fetched, not capped at 606x1080", () => {
    const vertical = [
      f({ format_id: "140", vcodec: "none", acodec: "mp4a.40.2", filesize: 5 * MB }),
      f({ format_id: "137", vcodec: "avc1.640028", acodec: "none", width: 1080, height: 1920, filesize: 60 * MB }),
      f({ format_id: "136", vcodec: "avc1.4d401f", acodec: "none", width: 720, height: 1280, filesize: 30 * MB }),
      f({ format_id: "313", vcodec: "vp9", acodec: "none", width: 2160, height: 3840, filesize: 400 * MB }),
    ];
    expect(pickFormats(vertical, 600, 1024 * MB)).toMatchObject({ ok: true, formatSpec: "137+140", height: 1080 });
  });
  test("bidi controls never reach a file name", () => {
    expect(ytFileName("abc\u202Ezyx\u2066q\u2069\u200F", "AbCdEfGhI_0")).toBe("abc zyx q.mp4");
  });
  test("the fetch is fenced by its attempt, ready and moved in one transaction, and booked only after", () => {
    const y = read("lib/clipper/youtube.ts");
    expect(y).toContain('const mine = { id: j.id, status: "running", stage: "fetch", fetchAttempts: attempt, deletedAt: null } as const;');
    expect(y.match(/where: mine/g)?.length).toBeGreaterThanOrEqual(4);
    expect(y).not.toMatch(/where: \{ id: j\.id, status: "running", stage: "fetch" \}/);
    const tx = y.indexOf("await db.$transaction(async (tx)");
    expect(tx).toBeGreaterThan(0);
    expect(y.indexOf("await recordUpload(media, size)")).toBeGreaterThan(tx);
    expect(y).not.toContain("binMedia");
    // R1512: a fourth before a fresh proxy round (nextRound), so a cancel stops the retry too.
    expect(y.match(/await still\(\);/g)?.length).toBe(4);
  });
  test("yt-dlp runs in its own process group with no server secrets, and the whole tree is killed", () => {
    const y = read("lib/clipper/youtube.ts");
    expect(y).toContain("detached: posix, env: childEnv(o.cwd, o.proxy ?? null)");
    expect(y).toContain("process.kill(-pid, sig)");
    expect(y).toContain('"taskkill", ["/T", "/F", "/PID"');
    expect(y).toContain('c.stdout.setEncoding("utf8")');
    expect(y).toContain('c.on("exit"');
    const ce = y.slice(y.indexOf("function childEnv"), y.indexOf("function killTree"));
    expect(ce).not.toContain("...process.env");
    expect(ce).toContain("TMPDIR: home");
    expect(y).toContain("Math.min(budget.bytes, YT_MAX_BYTES, Math.ceil(bytes * HEADROOM)"); // R1512: capFor(bytes), recomputed on a new pick
    expect(y).toContain("workDir = mkdtempSync");
  });
  test("the sweep ends deleted fetches and fails ones no worker started; the drain keeps the worker alive", () => {
    const y = read("lib/clipper/youtube.ts");
    expect(y).toContain("FETCH_WAIT_MAX_MS");
    expect(y).toContain('data: { status: "failed", error: FETCH_NO_WORKER');
    expect(y).toContain('data: { status: "cancelled", completedAt: now }');
    expect(y).toContain("alive = setInterval(() => void w.heartbeat()");
  });
  test("only the tab that made or restarted a fetch listens by itself, and a reload keeps that", () => {
    const s = read("components/clipper/ClipperStudio.tsx");
    expect(s).toContain("if (r.created || r.retried) {");
    expect(s).toContain("ytMine.current === job.id || hasYt(job.id)");
    expect(read("lib/clipper/jobs.ts")).toContain("created: false, retried: true");
    const l = read("components/clipper/YouTubeLink.tsx");
    expect(l).toContain("readOnly={busy}");
    expect(l).toContain("input.current?.focus()");
  });
});

describe("R1511 re-check fixes", () => {
  test("a retry never resets the attempt counter (claims stay unique); the sweep counts from retryBase", () => {
    const m = parseSourceMeta(JSON.stringify({ provider: "youtube", videoId: "AbCdEfGhI_0", filed: {}, retryBase: 3 }));
    expect(m?.retryBase).toBe(3);
    expect(parseSourceMeta(JSON.stringify({ provider: "youtube", videoId: "AbCdEfGhI_0", filed: {}, retryBase: -1 }))?.retryBase).toBeUndefined();
    expect(read("lib/clipper/jobs.ts")).not.toContain("fetchAttempts: 0");
    expect(read("lib/clipper/jobs.ts")).toContain("retryBase: j.fetchAttempts");
    expect(read("lib/clipper/youtube.ts")).toContain("j.fetchAttempts - (parseSourceMeta(j.sourceMeta)?.retryBase ?? 0)");
  });
  test("a commit that reported an error after it went through never deletes the job's file", () => {
    const y = read("lib/clipper/youtube.ts");
    expect(y.indexOf("where: { id: j.id, mediaId: made.mediaId }")).toBeLessThan(y.indexOf("await db.media.deleteMany({ where: { id: made.mediaId } })"));
  });
});
