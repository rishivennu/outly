import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cardLayout, fileHeadline, videoShape, zoneCopy, zoneMode } from "../components/create/step1/upload-view";
import { uploadFigures } from "../components/create/UploadCard";
import { barState, type BarInput } from "../components/create/ActionBar";
import type { UploadState } from "../components/create/types";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const base: BarInput = { online: true, hasMedia: true, uploadFailed: false, hasCaption: false, ready: false, enabledCount: 1, launching: false, saving: false, step: "video" };
const KINDS: UploadState[] = [{ kind: "idle" }, { kind: "uploading", progress: 0.999 }, { kind: "paused", progress: 0.5 }, { kind: "failed", message: "Too big" }, { kind: "done" }];

describe("R1364 Step 1 card: what it shows comes from the real upload state", () => {
  test("empty: the drop zone is the whole card; with a video (R1484): the same card shows the file", () => {
    expect(cardLayout(false)).toBe("drop");
    expect(cardLayout(true)).toBe("file");
  });
  test("the drop zone picks when empty, replaces with a video in, and takes nothing while bytes move", () => {
    expect(zoneMode(false, "idle")).toBe("pick");
    expect(zoneMode(false, "failed")).toBe("pick");
    expect(zoneMode(true, "uploading")).toBe("locked");
    // Same rule as the Replace button: a paused, failed or finished upload may be replaced.
    for (const k of ["paused", "failed", "done", "idle"] as const) expect(zoneMode(true, k)).toBe("replace");
  });
  test("drop zone words", () => {
    expect(zoneCopy("pick", false)).toEqual({ heading: "Drag & drop your video here", sub: null });
    expect(zoneCopy("pick", true).heading).toBe("Let go to upload");
    expect(zoneCopy("replace", true).heading).toBe("Let go to replace your video");
    expect(zoneCopy("replace", false).sub).toContain("once you confirm");
    // Locked never says "let go": a drop there does nothing.
    expect(zoneCopy("locked", true).heading).toBe("Your video is uploading");
  });
  test("Upload complete only once the server has the file", () => {
    for (const u of KINDS) {
      const h = fileHeadline(u, uploadFigures(u).label);
      if (u.kind === "done") expect(h).toBe("Upload complete");
      else expect(h).not.toContain("complete");
    }
    expect(fileHeadline({ kind: "uploading", progress: 1, info: { phase: "processing" } as never }, uploadFigures({ kind: "uploading", progress: 1, info: { phase: "processing" } as never }).label)).toBe("Processing");
    expect(fileHeadline({ kind: "failed", message: "x" }, uploadFigures({ kind: "failed", message: "x" }).label)).toBe("Didn't upload");
  });
  test("the preview keeps the video's own shape", () => {
    expect(videoShape(1920, 1080)).toEqual({ shape: "Horizontal", ratio: "1920 / 1080" });
    expect(videoShape(1080, 1920)?.shape).toBe("Vertical");
    expect(videoShape(1080, 1080)?.shape).toBe("Square");
    expect(videoShape(null, 1080)).toBeNull();
    expect(videoShape(0, 0)).toBeNull();
  });
});

describe("R1364 action bar on Step 1", () => {
  test("Save draft shows as soon as there is a video, before any draft exists, and never on an empty step", () => {
    expect(barState({ ...base, upload: "uploading", progress: 0.4 }).buttons.map((b) => b.id)).toEqual(["save", "continue"]);
    expect(barState({ ...base, hasMedia: false, upload: "idle" }).buttons.map((b) => b.id)).toEqual(["continue"]);
  });
  test("status line words and Continue stay on the existing rules", () => {
    const done = barState({ ...base, upload: "done" });
    expect(done.note).toBe("Your video is in. Nothing is posted yet.");
    expect(done.buttons.at(-1)).toMatchObject({ id: "continue", label: "Continue to Your Story", disabled: false });
    const up = barState({ ...base, upload: "uploading", progress: 0.5 });
    expect(up.note).toBe("Your video is uploading (50%). Continue opens as soon as it's in.");
    expect(up.buttons.at(-1)!.disabled).toBe(true);
    expect(barState({ ...base, upload: "paused" }).buttons[0]).toMatchObject({ id: "save", disabled: true });
    expect(barState({ ...base, upload: "failed", uploadFailed: true }).buttons.at(-1)!.disabled).toBe(true);
  });
});

describe("R1364 wiring", () => {
  const ws = src("components/create/CreateWorkspace.tsx");
  const card = src("components/create/UploadCard.tsx");
  const bar = src("components/create/ActionBar.tsx");
  test("one card on Step 1 (R1484): the drop zone when empty, the file in its place once there is one", () => {
    expect(ws).toContain('data-testid="upload-step" data-layout={cardLayout(hasMedia)}');
    expect(ws).toContain("dropMode={zoneMode(hasMedia, upload.kind)}");
    expect(ws).not.toContain('hasMedia && "md:grid-cols-2"');
    expect(ws.match(/<UploadCard /g)).toHaveLength(1);
  });
  test("a replace through the drop zone goes through the same confirm as the Replace button", () => {
    expect(card).toContain("if (replace && onReplace) return onReplace(good[0]);");
    expect(card).toContain("const batchMax = mode === \"pick\" ? batchProp : 1;");
    expect(card).toContain("multiple={!compact}");
  });
  test("draft controls stay reachable: on Step 1 they sit above the heading at every width, not squeezed into the stepper", () => {
    // R1523: from md up they sit above the heading; on phones Start over moved into the step row and the sync line + View drafts stay above the heading
    expect(ws).toContain('<div className="-mt-1 mb-1 hidden justify-end md:flex">{railStatus}</div>');
    expect(ws).toContain("phoneTrailing={stepOne ? startOverBtn(true) : undefined}");
    expect(ws).toContain("trailing={stepOne ? undefined : railStatus}");
    expect(ws).toContain("{hasMedia && !stage && !stepOne && <SaveDraft");
  });
  test("the Continue arrow trails its words; real limits only", () => {
    expect(bar).toContain('{b.id === "continue" && Icon === ArrowRight && <ArrowRight');
    expect(card).toContain("{facts.formats}");
    const zone = card.slice(card.indexOf("export function UploadCard("), card.indexOf("const pct = (p: number)"));
    expect(zone).toContain("{facts.size}");
    expect(zone).not.toMatch(/\b\d+ ?(MB|GB)\b/);
  });
  test("browser pass: at 360px Step 1's two buttons size to their words, and Save draft drops its icon under 380px", () => {
    expect(bar).toContain('fill && state.buttons.length === 2 ? "grid-cols-[auto_minmax(0,1fr)]"');
    expect(bar).toContain('fill && !on && Icon !== Loader2 && "max-[379px]:hidden"');
  });
  test("browser pass: the tips toggle reports aria-expanded, and the batch link is a 44px target on phones", () => {
    const tips = card.slice(card.indexOf("export function UploadTips("));
    expect(tips).toContain("onToggle={(e) => setOpen(e.currentTarget.open)}");
    expect(tips).toContain("<summary aria-expanded={open}");
    expect(card).toMatch(/href="\/create\/bulk" className="inline-flex min-h-11 [^"]*sm:min-h-0 touch:min-h-11"/);
  });
  test("copy rules: no dashes in the files this round touched", () => {
    for (const f of ["components/create/step1/upload-view.ts", "components/create/UploadCard.tsx", "components/create/ActionBar.tsx", "components/create/PostKindSwitch.tsx", "components/create/StepProgress.tsx"]) expect(src(f), f).not.toMatch(/[\u2013\u2014]/);
  });
});
