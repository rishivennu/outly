/**
 * R1363: the Clipper review screen shows real rendered clips. The pure view core (labels, the render line, honest
 * counts, when to poll, signed URL refresh, trim nudges, subtitle line checks, split preview maths) and the wiring
 * that the components must keep (native player, one read per failure, polling paused while hidden).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  POLL_MS,
  URL_MARGIN_MS,
  axisFor,
  cardState,
  clipCues,
  countsLine,
  cueProblems,
  fitsAlready,
  frameBox,
  kindLabel,
  liveClip,
  liveJob,
  mergePoll,
  needsPoll,
  nudge,
  personalLine,
  phaseWord,
  refreshAt,
  renderCounts,
  renderNote,
  screenFor,
  splitDraw,
  stateWords,
  tabExportProblem,
  timesLine,
} from "../components/clipper/view-core";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const media = (o: Partial<{ url: string | null; urlExpiresAt: string; duration: number | null; width: number | null; height: number | null }> = {}) => ({ id: "m", url: "https://r2/x.mp4?sig", thumbnailUrl: "https://r2/x.jpg?sig", mimeType: "video/mp4", size: 1, duration: 31.2, width: 1080, height: 1920, filename: "x.mp4", urlExpiresAt: new Date(Date.now() + 3600_000).toISOString(), ...o });
const clip = (o: Record<string, unknown> = {}) => liveClip({ id: "c", start: 10, end: 40, status: "draft", renderStatus: "pending", renderError: null, ...o });

describe("R1363 labels", () => {
  test("moment kinds map to the creator's words; an unknown kind shows as it is", () => {
    expect(kindLabel("hook")).toBe("Hook");
    expect(kindLabel("insight")).toBe("Insight");
    expect(kindLabel("story")).toBe("Story");
    expect(kindLabel("punchline")).toBe("Funny");
    expect(kindLabel("takeaway")).toBe("Educational");
    expect(kindLabel("text")).toBe("From your words");
    expect(kindLabel("manual")).toBe("Picked by hand");
    expect(kindLabel("rant")).toBe("rant");
    expect(kindLabel(null)).toBe("");
  });

  test("personal score: said in words when it moved, nothing when neutral", () => {
    expect(personalLine(0.5)).toBeNull();
    expect(personalLine(0.52)).toBeNull();
    expect(personalLine(undefined)).toBeNull();
    expect(personalLine(0.8)).toBe("Matches what works for your audience");
    expect(personalLine(0.3)).toContain("Unlike what has worked");
  });

  test("job phases read as steps", () => {
    expect(phaseWord("transcribing")).toBe("Transcribing");
    expect(phaseWord("detecting")).toBe("Detecting moments");
    expect(phaseWord("ranking")).toBe("Ranking clips");
    expect(phaseWord("rendering")).toBe("Rendering clips");
    expect(phaseWord("uploading_clips")).toBe("Uploading generated clips");
    expect(phaseWord("ready")).toBe("Ready for preview");
    expect(phaseWord("failed")).toBe("Failed");
  });

  test("times line uses the rendered file's duration when there is one", () => {
    expect(timesLine({ start: 72, end: 107 })).toBe("1:12 to 1:47 · 35 s");
    expect(timesLine({ start: 72, end: 107, media: { duration: 34.96 } })).toBe("1:12 to 1:47 · 35 s");
    expect(timesLine({ start: 0, end: 30, media: { duration: 29.4 } })).toBe("0:00 to 0:30 · 29.4 s");
  });
});

describe("R1363 render state", () => {
  test("ready only when rendered AND the file came with the view", () => {
    expect(cardState(clip({ renderStatus: "rendered", media: media() }))).toEqual({ kind: "ready" });
    expect(cardState(clip({ renderStatus: "rendered", media: null })).kind).toBe("missing");
    expect(cardState(clip({ renderStatus: "rendered", media: media({ url: null }) })).kind).toBe("missing");
  });

  test("the phases and the real progress", () => {
    expect(cardState(clip({ renderStatus: "pending", renderPhase: "queued" }))).toEqual({ kind: "queued" });
    expect(cardState(clip({ renderStatus: "rendering", renderPhase: "analysing" }))).toEqual({ kind: "analysing" });
    expect(cardState(clip({ renderStatus: "rendering", renderPhase: "rendering", renderProgress: 0.426 }))).toEqual({ kind: "rendering", pct: 43 });
    expect(cardState(clip({ renderStatus: "rendering", renderPhase: "uploading" }))).toEqual({ kind: "uploading" });
    expect(cardState(clip({ renderStatus: "pending" }))).toEqual({ kind: "not_rendered" });
    // Garbage progress never shows as more than done or less than nothing.
    expect(clip({ renderProgress: 7 }).renderProgress).toBe(1);
    expect(clip({ renderProgress: Number.NaN }).renderProgress).toBe(0);
  });

  test("a failed clip says why, with the real error", () => {
    const s = cardState(clip({ renderStatus: "failed", renderError: "ffmpeg exited with code 1" }));
    expect(stateWords(s, "server")).toBe("Render failed: ffmpeg exited with code 1");
    expect(stateWords(cardState(clip({ renderStatus: "failed", renderError: " " })), "server")).toContain("without a reason");
  });

  test("words for each state, and an honest line when this server cannot render", () => {
    expect(stateWords({ kind: "rendering", pct: 42 }, "server")).toBe("Rendering 42%");
    expect(stateWords({ kind: "analysing" }, "server")).toBe("Analysing the picture");
    expect(stateWords({ kind: "uploading" }, "server")).toBe("Uploading the clip");
    expect(stateWords({ kind: "queued" }, "server")).toBe("Queued to render");
    expect(stateWords({ kind: "not_rendered" }, "none")).toBe("Not exported yet. Open Edit to export it in this tab.");
    expect(stateWords({ kind: "queued" }, "none")).toContain("unavailable on this server");
  });

  test("an older view without the render fields reads as nothing rendered, never as ready", () => {
    const c = clip({ renderStatus: "rendered" });
    expect(c.media).toBeNull();
    expect(c.aspect).toBe("9:16");
    expect(c.kept).toBe(false);
    expect(clip({ status: "approved" }).kept).toBe(true);
    expect(cardState(c).kind).toBe("missing");
    expect(liveJob({ status: "ready", stage: "review" }).renderer).toBe("none");
    expect(liveJob({ status: "running", stage: "transcribe" }).phase).toBe("transcribing");
    expect(liveJob({ status: "running", stage: "render", renderer: "server", phase: "uploading_clips" } as never)).toEqual({ phase: "uploading_clips", renderer: "server", executor: "browser", serverClips: null, host: null });
  });
});

describe("R1363 counts", () => {
  test("the header line comes from the real clips and never says ready while renders are pending", () => {
    const clips = [
      clip({ renderStatus: "rendered", media: media() }),
      clip({ renderStatus: "rendered", media: media() }),
      clip({ renderStatus: "rendered", media: media() }),
      clip({ renderStatus: "rendering", renderPhase: "rendering", renderProgress: 0.2 }),
      clip({ renderStatus: "failed", renderError: "x" }),
    ];
    const n = renderCounts(clips);
    expect(n).toEqual({ total: 5, ready: 3, working: 1, failed: 1, notRendered: 0 });
    expect(countsLine(n)).toBe("3 of 5 clips ready, 1 rendering, 1 failed");
    expect(countsLine(renderCounts([clip({ renderStatus: "pending", renderPhase: "queued" })]))).toBe("0 of 1 clip ready, 1 rendering");
    expect(countsLine(renderCounts([clip({ renderStatus: "pending" })]))).toBe("0 of 1 clip ready, 1 not rendered");
    expect(countsLine(renderCounts([]))).toBe("No clips yet");
    // A rendered clip whose file did not come back is not counted as ready.
    expect(renderCounts([clip({ renderStatus: "rendered", media: null })]).ready).toBe(0);
  });
});

describe("R1363 live updates", () => {
  const job = (status: string) => ({ status });
  test("polls while the job runs or a clip is still worked on; stops when everything settled", () => {
    expect(POLL_MS).toBe(3000);
    expect(needsPoll(null)).toBe(false);
    expect(needsPoll({ job: job("running"), clips: [] })).toBe(true);
    expect(needsPoll({ job: job("queued"), clips: [] })).toBe(true);
    expect(needsPoll({ job: job("ready"), clips: [clip({ renderStatus: "rendering", renderPhase: "rendering" })] })).toBe(true);
    expect(needsPoll({ job: job("ready"), clips: [clip({ renderStatus: "pending", renderPhase: "queued" })] })).toBe(true);
    expect(needsPoll({ job: job("ready"), clips: [clip({ renderStatus: "rendered", media: media() }), clip({ renderStatus: "failed" })] })).toBe(false);
    // A pending clip that nobody queued (edited, saved without render) does not keep the page polling for ever.
    expect(needsPoll({ job: job("ready"), clips: [clip({ renderStatus: "pending" })] })).toBe(false);
  });

  test("signed URLs are re-read a minute before the soonest expiry; too late is left to the error path", () => {
    const now = Date.parse("2026-12-03T10:00:00Z");
    const at = (ms: number) => ({ media: { url: "u", urlExpiresAt: new Date(now + ms).toISOString() } });
    expect(refreshAt([at(3600_000), at(600_000)], now)).toBe(now + 600_000 - URL_MARGIN_MS);
    expect(refreshAt([at(30_000)], now)).toBeNull();
    expect(refreshAt([{ media: null }, { media: { url: null, urlExpiresAt: new Date(now + 600_000).toISOString() } }], now)).toBeNull();
  });

  test("a poll (no transcript) keeps the transcript lines of the first full read", () => {
    const full = { job: { id: "j" }, transcript: { cues: [{ start: 0, end: 1, text: "a" }] } };
    const poll = { job: { id: "j" }, transcript: { cues: [] as { start: number; end: number; text: string }[] } };
    expect(mergePoll(full, poll).transcript?.cues.length).toBe(1);
    expect(mergePoll(full, { job: { id: "other" }, transcript: { cues: [] } }).transcript?.cues.length).toBe(0);
    expect(mergePoll(null, poll)).toBe(poll);
  });

  test("while the server renders, the clips are on the review screen; a server job is never stalled for a tab", () => {
    const old = new Date(Date.now() - 3600_000).toISOString();
    expect(screenFor({ status: "running", stage: "render", heartbeatAt: old, updatedAt: old })).toBe("review");
    expect(screenFor({ status: "queued", stage: "transcribe", executor: "worker", heartbeatAt: null, updatedAt: old })).toBe("processing");
    expect(screenFor({ status: "queued", stage: "transcribe", executor: "browser", heartbeatAt: null, updatedAt: old })).toBe("stalled");
    expect(screenFor({ status: "ready", stage: "review", heartbeatAt: null, updatedAt: old })).toBe("review");
  });
});

describe("R1363 editor maths", () => {
  test("nudges move one end by 0.5 s and refuse to break the limits", () => {
    expect(nudge({ start: 10, end: 40 }, "start", -0.5, 300)).toEqual({ start: 9.5, end: 40 });
    expect(nudge({ start: 10, end: 40 }, "end", 0.5, 300)).toEqual({ start: 10, end: 40.5 });
    expect(nudge({ start: 10, end: 18 }, "start", 0.5, 300)).toEqual({ start: 10, end: 18 }); // under 8 s
    expect(nudge({ start: 0, end: 90 }, "end", 0.5, 300)).toEqual({ start: 0, end: 90 }); // over 90 s
    expect(nudge({ start: 0, end: 30 }, "start", -0.5, 300)).toEqual({ start: 0, end: 30 }); // before the video
    expect(nudge({ start: 280, end: 300 }, "end", 0.5, 300)).toEqual({ start: 280, end: 300 }); // after it
  });

  test("subtitle lines are checked one by one", () => {
    const p = cueProblems(
      [
        { start: 0, end: 2, text: "fine" },
        { start: 2, end: 1, text: "backwards" },
        { start: 3, end: 4, text: "  " },
        { start: 28, end: 31, text: "late" },
        { start: Number.NaN, end: 4, text: "nan" },
        { start: -1, end: 1, text: "early" },
      ],
      30,
    );
    expect(p.map((x) => x.index)).toEqual([1, 2, 3, 4, 5]);
    expect(p[0].message).toContain("Ends before it starts");
    expect(p[1].message).toContain("empty");
    expect(p[2].message).toContain("after the clip");
  });

  test("the clip's lines: the server's when it sent them, else the transcript's for the range", () => {
    const transcript = [
      { start: 5, end: 9, text: "before" },
      { start: 11, end: 13, text: "in" },
      { start: 39, end: 42, text: "edge" },
    ];
    expect(clipCues({ start: 10, end: 40, cues: [] }, transcript)).toEqual([
      { start: 1, end: 3, text: "in" },
      { start: 29, end: 30, text: "edge" },
    ]);
    expect(clipCues({ start: 10, end: 40, cues: [{ start: 0, end: 1, text: "mine" }] }, transcript)).toEqual([{ start: 0, end: 1, text: "mine" }]);
  });

  test("crop axis and the already-fits case per aspect", () => {
    expect(axisFor(1920, 1080, "9:16")).toBe("x");
    expect(axisFor(1920, 1080, "1:1")).toBe("x");
    expect(axisFor(1080, 1920, "16:9")).toBe("y");
    expect(axisFor(1080, 1920, "1:1")).toBe("y");
    expect(fitsAlready(1920, 1080, "16:9")).toBe(true);
    expect(fitsAlready(1920, 1080, "9:16")).toBe(false);
  });

  test("split halves cut the same windows as the server render: 85% tall, centred on the speaker, inside the picture", () => {
    const left = splitDraw(1920, 1080, "9:16", 0.4);
    expect(left.stacked).toBe(true);
    expect(left.half).toEqual({ w: 1080, h: 960 });
    expect(left.sh).toBe(Math.round(1080 * 0.85));
    expect(left.sw).toBe(Math.round(918 * (1080 / 960)));
    expect(left.sx).toBe(Math.round(0.4 * 1920 - left.sw / 2));
    expect(left.sy).toBe(Math.round((1080 - 918) * 0.35));
    expect(splitDraw(1920, 1080, "9:16", 0).sx).toBe(0);
    expect(splitDraw(1920, 1080, "9:16", 1).sx).toBe(1920 - left.sw);
    // Wide frames put the two speakers side by side.
    const wide = splitDraw(1920, 1080, "16:9", 0.25);
    expect(wide.stacked).toBe(false);
    expect(wide.half).toEqual({ w: 960, h: 1080 });
  });

  test("the card frame keeps the file's shape and a 9:16 card stays small", () => {
    expect(frameBox("9:16")).toEqual({ ratio: "9 / 16", maxWidth: 248 });
    expect(frameBox("1:1").ratio).toBe("1 / 1");
    expect(frameBox("16:9").maxWidth).toBe(480);
    expect(frameBox("9:16", { width: 1080, height: 1080 }).ratio).toBe("1080 / 1080");
  });

  test("the in-tab export says what it cannot make", () => {
    expect(tabExportProblem({ aspect: "9:16", reframe: { mode: "crop" } })).toBeNull();
    expect(tabExportProblem({ aspect: "9:16", reframe: { mode: "pillarbox" } })).toBeNull();
    expect(tabExportProblem({ aspect: "1:1", reframe: { mode: "crop" } })).toContain("9:16 only");
    // R1366: Auto exports as the centre crop the preview shows; only Split cannot be drawn in the tab.
    expect(tabExportProblem({ aspect: "9:16", reframe: { mode: "auto" } })).toBeNull();
    expect(tabExportProblem({ aspect: "9:16", reframe: { mode: "split" } })).toContain("cannot make a split screen");
  });

  test("the upload line about rendering follows what the server reported", () => {
    expect(renderNote("server")).toContain("renders the best moments");
    expect(renderNote("none")).toContain("unavailable on this server");
    expect(renderNote(null)).toBe("");
  });
});

describe("R1363 wiring", () => {
  test("the card plays the rendered file in a native player, never the source", () => {
    const player = read("components/clipper/ClipPlayer.tsx");
    expect(player).toContain("playsInline");
    expect(player).toContain('preload={started ? "auto" : "none"}');
    expect(player).toContain("controls={started}");
    expect(player).toContain("poster={media.thumbnailUrl ?? undefined}");
    expect(player).toContain('type="button"');
    expect(player).toContain("aria-label={`Play ${title}`}");
    expect(player).toContain("pauseOthers(e.currentTarget)");
    // One re-read per failure, then the card says it did not load (no loops).
    expect(player).toContain("if (reread.current) return setGaveUp(true);");
    const review = read("components/clipper/ReviewScreen.tsx");
    expect(review).toContain("<ClipPlayer media={c.media}");
    expect(review).not.toContain("detail.media.url} controls");
    expect(review).toContain("clipActions.retryFailed(detail.job.id)");
    expect(review).toContain('aria-live="polite"');
    expect(review).toContain("Not rendered yet");
    expect(review).toContain("clipActions.renderCandidate(c.id)");
  });

  test("the studio polls without the transcript, pauses while hidden, and drops a poll a newer read beat", () => {
    const studio = read("components/clipper/ClipperStudio.tsx");
    expect(studio).toContain("if (document.hidden) return;");
    expect(studio).toContain('"visibilitychange"');
    expect(studio).toContain("if (!off && seq.current === mine) apply(d);");
    expect(studio).toContain("screenFor(job, now)");
    expect(studio).not.toContain("you slide the 9:16 window yourself");
    const client = read("lib/client/clipper.ts");
    expect(client).toContain('api<JobDetail>(`/api/clipper/jobs/${jobId}`, { cache: "no-store", signal })');
    expect(client).toContain('json: { action: "retry_failed" }');
    expect(client).toContain('json: { action: "start" }');
    expect(client).toContain('json: { what }');
  });

  test("the editor renders on the server, marks old files out of date, and keeps the tab export as a fallback only", () => {
    const editor = read("components/clipper/ClipEditor.tsx");
    expect(editor).toContain("if (render) b.render = true;");
    expect(editor).toContain("Out of date: these changes are not rendered yet.");
    expect(editor).toContain('{renderer === "none" && (');
    expect(editor).toContain("Export in this tab");
    expect(editor).toContain("drawFor(size.w, size.h, plan, draft.aspect)");
    expect(editor).toContain("cues: draft.cues");
  });
});

describe("R1363 render off (JobView.renderer none)", () => {
  const none = (o: Record<string, unknown> = {}) => cardState(clip(o), "none");
  test("an older or render-off server is read as none", () => {
    expect(liveJob({ status: "ready", stage: "done" }).renderer).toBe("none");
    expect(liveJob({ status: "ready", stage: "done", renderer: "none" } as never).renderer).toBe("none");
    expect(liveJob({ status: "ready", stage: "done", renderer: "server" } as never).renderer).toBe("server");
  });

  test("a clip is a moment until a tab exports it: never queued, rendering or failed", () => {
    expect(none()).toEqual({ kind: "not_rendered" });
    expect(none({ renderPhase: "queued" })).toEqual({ kind: "not_rendered" });
    expect(none({ renderStatus: "rendering", renderPhase: "rendering", renderProgress: 0.4 })).toEqual({ kind: "not_rendered" });
    expect(none({ renderStatus: "rendering" })).toEqual({ kind: "not_rendered" });
    expect(none({ renderStatus: "failed", renderError: "server has no ffmpeg" })).toEqual({ kind: "not_rendered" });
    expect(none({ renderStatus: "rendered", media: media() })).toEqual({ kind: "ready" });
    expect(none({ renderStatus: "rendered", media: null })).toEqual({ kind: "missing" });
    expect(stateWords({ kind: "missing" }, "none")).toContain("Export it again");
    for (const s of [none(), none({ renderStatus: "failed" })]) expect(stateWords(s, "none")).not.toMatch(/render|fail|queued/i);
  });

  test("counts say moments and exports, never rendering or failed", () => {
    const clips = [clip({ renderPhase: "queued" }), clip({ renderStatus: "failed" }), clip({ renderStatus: "rendering" }), clip({ renderStatus: "rendered", media: media() })];
    const n = renderCounts(clips, "none");
    expect(n).toEqual({ total: 4, ready: 1, working: 0, failed: 0, notRendered: 3 });
    expect(countsLine(n, "none")).toBe("4 moments, 1 exported");
    expect(countsLine(renderCounts([clip()], "none"), "none")).toBe("1 moment");
  });

  test("polling stops when the job is done, even with clips the server never picked up", () => {
    const d = { job: { status: "ready" }, clips: [clip({ renderPhase: "queued" }), clip({ renderStatus: "rendering", renderPhase: "rendering" })] };
    expect(needsPoll(d)).toBe(true);
    expect(needsPoll(d, "none")).toBe(false);
    expect(needsPoll({ ...d, job: { status: "running" } }, "none")).toBe(true);
  });

  test("the components branch on the renderer: no play box, no server buttons, the in-tab export uploads", () => {
    const review = read("components/clipper/ReviewScreen.tsx");
    const editor = read("components/clipper/ClipEditor.tsx");
    const studio = read("components/clipper/ClipperStudio.tsx");
    const client = read("lib/client/clipper.ts");
    expect(review).toContain("cardState(c, renderer, host)");
    expect(review).toContain("renderCounts(clips, renderer)");
    expect(review).toContain("countsLine(counts, renderer)");
    expect(review).toContain(") : moment ? null : (");
    expect(review).toContain('state.kind === "failed" && renderer === "server"');
    expect(review).toContain('renderer === "server" ? clipActions.renderCandidate(c.id) : clipActions.approveCandidate(c.id)');
    expect(review).toContain('{counts.failed > 0 && renderer === "server" && (');
    expect(editor).toContain("cardState(clip, renderer, host)");
    expect(editor).toContain('{renderer === "none" && (');
    expect(editor).toContain("await exportClip(src, fresh.clip, sourceName");
    expect(studio).toContain("needsPoll({ job: detail.job, clips: detail.clips.map((c) => liveClip(c)) }, liveJob(detail.job).renderer)");
    // R1582: the upload sits in a try/finally that frees the device file, and the executor is spread.
    expect(client).toContain("up = await uploadVideo<");
    expect(client).toContain('report({ status: "rendered", mediaId: up.media.id, ...executor })');
  });
});
