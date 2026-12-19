import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cardLayout, zoneCopy, zoneMode } from "../components/create/step1/upload-view";
import { subtitleStatus, type SubtitleFacts } from "../components/create/VideoSubtitles";
import { captionsStyled } from "../components/create/captions/CaptionRun";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const ws = src("components/create/CreateWorkspace.tsx");
const card = src("components/create/UploadCard.tsx");
const stage = src("components/create/VideoStage.tsx");
const burner = src("components/create/CaptionBurner.tsx");
const subs = src("components/create/VideoSubtitles.tsx");
const css = src("app/globals.css");
const section = (from: string, to: string) => ws.slice(ws.indexOf(from), ws.indexOf(to, ws.indexOf(from)));
const stepOne = section("{stepOne && (", "{stage && (");
const storyStep = section("{stage && (", '{step === "everywhere" && (');

describe("R1484a Step 1: one container, one view at a time", () => {
  test("the layout is the drop zone when empty and the file once a video is in", () => {
    expect(cardLayout(false)).toBe("drop");
    expect(cardLayout(true)).toBe("file");
  });
  test("the drop zone and the file card are never mounted together", () => {
    expect(stepOne).toMatch(/\{hasMedia \? \(\s*<UploadFileCard/);
    expect(stepOne).toMatch(/\) : \(\s*<UploadCard /);
    expect(stepOne.match(/<UploadCard /g)).toHaveLength(1);
    expect(stepOne.match(/<UploadFileCard/g)).toHaveLength(1);
    expect(stepOne).not.toContain("md:grid-cols-2");
  });
  test("with a video in, a drop replaces it through the same confirm, and does nothing while bytes move", () => {
    expect(stepOne).toContain("onReplace={setReplacing}");
    expect(stepOne).toContain("dropMode={zoneMode(hasMedia, upload.kind)}");
    expect(zoneMode(true, "uploading")).toBe("locked");
    expect(zoneMode(true, "paused")).toBe("replace");
    expect(zoneCopy("locked", true).heading).toBe("Your video is uploading");
    expect(card).toContain('const over = useWindowDrop(locked ? "hold" : "take", pickOne);');
    expect(card).toContain('const over = useWindowDrop(disabled ? "off" : "take", take);');
    // One place adds the window listeners, shared by both views.
    expect(card.match(/window\.addEventListener\("drop"/g)).toHaveLength(1);
    expect(card).toContain('if (mode === "take") latest.current(e.dataTransfer?.files);');
  });
  test("done shows the playable video itself; while uploading, the poster", () => {
    const file = card.slice(card.indexOf("export function UploadFileCard("), card.indexOf("export function UploadTips("));
    expect(file).toMatch(/upload\.kind === "done" && src \? \(\s*<video/);
    expect(file).toContain("controls");
    expect(file).toContain("poster={poster ?? undefined}");
    expect(file.match(/<video/g)).toHaveLength(1);
    expect(stepOne).toContain("src={src}");
  });
  test("the real limits and the quota meter stay in the same container with a video in", () => {
    const file = card.slice(card.indexOf("export function UploadFileCard("), card.indexOf("export function UploadTips("));
    expect(file).toContain("const lim = limitFacts(limits);");
    expect(file).toContain("const meter = quotaMeter(limits);");
    expect(file).toContain("<QuotaMeterBar meter={meter}");
    expect(file).toContain('data-testid="upload-file-limits"');
    expect(file).not.toMatch(/\b\d+ ?(MB|GB)\b/);
  });
  test("pause, resume, cancel, try again, replace and remove are all still on the file card", () => {
    for (const s of ["{busy && !stitching && onPause && (", 'upload.kind === "paused" && onResume', "Cancel upload", "Try again", "Replace", '{busy ? "Stop" : "Remove"}']) expect(card).toContain(s);
    expect(stepOne).toContain("onCancel={upload.kind === \"uploading\" || upload.kind === \"paused\" ? () => setStopAsk(true) : undefined}");
  });
});

describe("R1484a Step 2: video-first bento", () => {
  test("the section is the bento container, with the cards in editing order", () => {
    expect(storyStep).toContain('className="bento"');
    expect(storyStep).toContain('className="bento-grid grid-flow-row-dense" data-testid="story-bento"');
    // R1533: Your caption is second, beside the player; the subtitle cards come after it.
    const order = ['data-testid="bento-video"', "<StoryComposer", "<CaptionBurner", "<SaveDraft"].map((s) => storyStep.indexOf(s));
    for (const i of order) expect(i).toBeGreaterThan(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(storyStep).toContain('data-testid="bento-video" className="glass bento-card b-7"');
  });
  test("one player: VideoStage in hero mode, one <video> in it, the live canvas over the picture", () => {
    expect(storyStep.match(/<VideoStage/g)).toHaveLength(1);
    expect(storyStep).not.toMatch(/<video\s/);
    expect(storyStep).toMatch(/<VideoStage\s+hero/);
    expect(storyStep).toContain("overlay={<canvas ref={capCanvas}");
    expect(stage.match(/<video\b/g)).toHaveLength(1);
    expect(stage).toContain("`min(100%, calc(100% * ${ratio.toFixed(4)} / var(--fr)))`");
    expect(css).toContain(".story-frame { --fr: 1.7778; aspect-ratio: 16 / 9; }");
  });
  test("the editor is one component that returns its cards into the grid, never mounted twice", () => {
    expect(ws.match(/<CaptionBurner/g)).toHaveLength(1);
    expect(burner).toMatch(/return \(\n\s*<>\n\s*<SubtitleStatusCard/);
    for (const id of ["bento-transcript", "bento-subtitle-style"]) expect(burner).toContain(`data-testid="${id}"`);
    expect(subs).toContain('data-testid="bento-status"');
    expect(burner).toContain("<ol ref={list} data-lenis-prevent");
    expect(burner).toContain("<TimeStepper");
    expect(burner).toContain("<CaptionShift");
    expect(burner).toContain("<CaptionLanguage");
  });
  test("before captions are on, the transcript card offers the actions, not an empty box", () => {
    expect(burner).toContain('data-testid="transcript-off"');
    expect(burner).toContain("offAsk(() => void transcribe())");
  });
  test("R1533: the caption card sits beside the player; the transcript beside the status until the style card is up", () => {
    expect(captionsStyled({ on: true, tracks: { orig: [{ start: 0, end: 1, text: "a" }] } as never })).toBe(true);
    expect(captionsStyled({ on: false, tracks: { orig: [{ start: 0, end: 1, text: "a" }] } as never })).toBe(false);
    expect(captionsStyled({ on: true, tracks: { orig: [] } as never })).toBe(false);
    expect(storyStep).toContain('<StoryComposer\n                  className="b-5"');
    expect(storyStep).not.toContain("capStyled");
    expect(burner).toContain('className={cn("glass bento-card story-pane", styled ? "b-12" : "b-7")}');
    expect(burner).toContain('className={styled ? "bt-half b-5" : "b-5"}');
  });
  test("the status never rests on colour alone and has no dashes", () => {
    const f: SubtitleFacts = { lines: 0, busy: null, failed: true, gaps: 0, english: false };
    expect(subtitleStatus(f).label).toBe("Failed, try again");
    expect(subs).toContain("const ICON: Record<SubtitleTone, LucideIcon>");
  });
  test("no em or en dashes in the files lane a touched", () => {
    for (const f of ["components/create/UploadCard.tsx", "components/create/step1/upload-view.ts", "components/create/VideoStage.tsx", "components/create/VideoSubtitles.tsx", "components/create/CaptionBurner.tsx", "components/create/StoryComposer.tsx", "components/create/captions/CaptionRun.tsx"]) expect(src(f), f).not.toMatch(/[\u2013\u2014]/);
  });
});
