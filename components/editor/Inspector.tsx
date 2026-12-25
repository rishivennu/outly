"use client";
import { Diamond, FlipHorizontal2, FlipVertical2, Trash2 } from "lucide-react";
import { EASES, FITS, IDENTITY, KEYS_MAX, US, clock, type Clip, type Crop, type Ease, type Fit, type Track } from "@/lib/editor/doc-core";
import { keyedAt, type Keyed } from "@/lib/editor/frame-core";
import { SPEED_MAX, SPEED_MIN, deleteKey, findClip, keyIndexAt, setKey, setSpeed, trackLabel, updateClip } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { deleteSelected, duplicateSelected } from "./actions";
import { usePlayhead } from "./clock";
import { Color, Mini, Num, Pick, Section, Seg, Slider, Toggle } from "./controls";
import { AdjustPanel, CanvasPanel, LookPicker, TextPanel, TransitionPanel, patchClip } from "./panels";
import { useEd, type Ed } from "./store";
import { clipName } from "./TimelineParts";
import { frameWords, secs } from "./view-core";

/**
 * R1563: the inspector. With one clip selected it shows everything that clip can change; with none, the canvas.
 * A clip with keyframes takes changes to its place, size, turn and opacity as a keyframe at the playhead, so
 * what you set is what you see at that moment.
 */

const FIT_LABEL: Record<Fit, string> = { contain: "Fit inside", cover: "Fill", fill: "Stretch" };
const EASE_LABEL: Record<Ease, string> = { linear: "Steady", in: "Start slow", out: "End slow", inout: "Slow at both ends" };
const NO_CROP: Crop = { l: 0, t: 0, r: 0, b: 0 };
const SPEEDS = [0.5, 1, 1.5, 2] as const;
const TOGGLE_BTN = "inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-secondary/60 px-2 text-[12.5px] font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-lime/25 aria-pressed:text-foreground aria-pressed:ring-2 aria-pressed:ring-lime touch:h-11";

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** R1579: one part of a clip's settings, shown on its own when a tool is picked in the tool bar under the picture. */
export type ClipPart = "text" | "text-font" | "text-size" | "text-color" | "text-style" | "text-motion" | "color" | "transform" | "crop" | "speed" | "volume" | "fades" | "adjust" | "keys" | "transition";
const TEXT_PART = { text: "words", "text-font": "font", "text-size": "size", "text-color": "color", "text-style": "style", "text-motion": "motion" } as const;

function ClipPanels({ ed, clip, track, only }: { ed: Ed; clip: Clip; track: Track; only?: ClipPart }) {
  const t = usePlayhead(ed.clock, 4);
  const id = clip.id;
  const visual = clip.kind !== "audio";
  const sound = clip.kind === "video" || clip.kind === "audio";
  const pictures = clip.kind === "video" || clip.kind === "image";
  const keyed = !!clip.keys?.length;
  const tl = Math.min(clip.dur, Math.max(0, t - clip.start));
  const v: Keyed = visual ? keyedAt(clip, tl) : { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
  const fps = ed.doc.canvas.fps;
  const keyHere = keyed ? keyIndexAt(clip, tl, fps) : -1;
  const done = ed.seal;

  /** Place, size, turn or opacity: onto the keyframe at the playhead when the clip has keyframes, else onto the clip. */
  const move = (patch: Partial<Keyed>, name: string, label: string) => {
    const doc = ed.peek();
    const f = findClip(doc, id);
    if (!f) return;
    const o = { merge: `${name}:${id}`, quiet: true };
    if (f.clip.keys?.length) return ed.apply(setKey(doc, id, Math.min(f.clip.dur, Math.max(0, ed.clock.t - f.clip.start)), patch), label, o);
    const { opacity, ...place } = patch;
    return ed.apply(updateClip(doc, id, { ...(opacity !== undefined ? { opacity } : {}), ...(Object.keys(place).length ? { transform: { ...(f.clip.transform ?? IDENTITY), ...place } } : {}) }), label, o);
  };
  const flip = (key: "flipH" | "flipV") => patchClip(ed, id, { transform: { ...(clip.transform ?? IDENTITY), [key]: !clip.transform?.[key] } }, "Flip");
  const crop = clip.crop ?? NO_CROP;
  const setCrop = (side: keyof Crop, val: number) => patchClip(ed, id, { crop: { ...crop, [side]: val } }, "Crop", `crop-${side}`);
  const fadeMax = Math.max(0.1, Math.floor(secs(clip.dur / 2) * 10) / 10);
  const speed = clip.speed ?? 1;
  const show = (p: ClipPart) => !only || only === p;
  const textPart = only && only in TEXT_PART ? TEXT_PART[only as keyof typeof TEXT_PART] : undefined;

  const speedPart = (
    <>
      <Slider label="Speed" min={0.25} max={4} step={0.05} value={speed} show={`${Math.round(speed * 100) / 100}x`} reset={1} onChange={(n) => ed.apply(setSpeed(ed.peek(), id, Math.min(SPEED_MAX, Math.max(SPEED_MIN, n))), "Speed", { merge: `speed:${id}`, quiet: true })} onDone={done} testid="editor-speed" />
      <Seg label="Speed presets" value={(SPEEDS as readonly number[]).includes(speed) ? speed : null} options={SPEEDS.map((s) => ({ value: s as number, label: `${s}x` }))} onChange={(s) => ed.apply(setSpeed(ed.peek(), id, s), `Speed ${s}x`)} />
      <p className="text-[12px] text-muted-foreground">Lasts {clock(clip.dur)} on the timeline at this speed.</p>
    </>
  );
  const volumePart = (
    <>
      <Slider label="Volume" min={0} max={200} step={1} value={(clip.volume ?? 1) * 100} show={pct(clip.volume ?? 1)} reset={100} onChange={(n) => patchClip(ed, id, { volume: n / 100 }, "Volume", "volume")} onDone={done} testid="editor-volume" />
      <Toggle label="Clean up the sound" hint="Lowers background noise and evens out the level." on={!!clip.enhance} onChange={(enhance) => patchClip(ed, id, { enhance }, enhance ? "Clean up the sound" : "Sound as recorded")} testid="editor-enhance" />
    </>
  );

  return (
    <>
      {track.locked && <p role="status" className="rounded-2xl bg-secondary/60 p-3 text-[12.5px] text-muted-foreground">{trackLabel(ed.doc, track)} is locked. Unlock the track to change this clip.</p>}
      {clip.kind === "text" && (!only || textPart) && <TextPanel clip={clip} only={textPart} />}
      {clip.kind === "color" && show("color") && (
        <Section title="Colour clip">
          <Color label="Colour" value={clip.color ?? "#000000"} onChange={(color) => patchClip(ed, id, { color }, "Colour", "color")} onDone={done} />
        </Section>
      )}
      {visual && show("transform") && (
        <Section
          title="Place and size"
          testid="editor-transform"
          action={
            <Mini onClick={() => (keyed ? move({ x: 0, y: 0, scale: 1, rotation: 0 }, "reset", "Reset place and size") : patchClip(ed, id, { transform: null }, "Reset place and size"))} testid="editor-transform-reset">
              Reset
            </Mini>
          }
        >
          {keyed && <p className="text-[12px] text-muted-foreground">This clip has keyframes. A change here sets a keyframe at the playhead.</p>}
          <div className="grid grid-cols-2 gap-2">
            <Num label="Across" value={Math.round(v.x)} suffix="px" onChange={(x) => move({ x }, "x", "Move")} onDone={done} min={-20000} max={20000} testid="editor-x" />
            <Num label="Down" value={Math.round(v.y)} suffix="px" onChange={(y) => move({ y }, "y", "Move")} onDone={done} min={-20000} max={20000} testid="editor-y" />
          </div>
          <Slider label="Size" min={5} max={400} step={1} value={v.scale * 100} show={pct(v.scale)} reset={100} onChange={(n) => move({ scale: n / 100 }, "scale", "Resize")} onDone={done} testid="editor-scale" />
          <Slider label="Turn" min={-180} max={180} step={1} value={v.rotation} show={`${Math.round(v.rotation)}°`} reset={0} onChange={(rotation) => move({ rotation }, "rotation", "Turn")} onDone={done} testid="editor-rotation" />
          <Slider label="Opacity" min={0} max={100} step={1} value={v.opacity * 100} show={pct(v.opacity)} reset={100} onChange={(n) => move({ opacity: n / 100 }, "opacity", "Opacity")} onDone={done} testid="editor-opacity" />
          <div className="flex gap-1.5">
            <button type="button" className={TOGGLE_BTN} aria-pressed={!!clip.transform?.flipH} onClick={() => flip("flipH")} data-testid="editor-flip-h">
              <FlipHorizontal2 className="h-4 w-4" aria-hidden />
              Mirror
            </button>
            <button type="button" className={TOGGLE_BTN} aria-pressed={!!clip.transform?.flipV} onClick={() => flip("flipV")} data-testid="editor-flip-v">
              <FlipVertical2 className="h-4 w-4" aria-hidden />
              Upside down
            </button>
          </div>
        </Section>
      )}
      {pictures && show("crop") && (
        <Section title="Fit and crop" testid="editor-fit" action={<Mini onClick={() => patchClip(ed, id, { crop: null }, "Reset crop")} disabled={!clip.crop}>Reset crop</Mini>}>
          <Seg label="How it fills the frame" value={clip.fit ?? "contain"} options={FITS.map((f) => ({ value: f, label: FIT_LABEL[f] }))} onChange={(fit) => patchClip(ed, id, { fit }, FIT_LABEL[fit])} testid="editor-fit-mode" />
          <div className="grid grid-cols-2 gap-x-3 gap-y-1">
            {(
              [
                ["l", "Crop left"],
                ["r", "Crop right"],
                ["t", "Crop top"],
                ["b", "Crop bottom"],
              ] as const
            ).map(([side, label]) => (
              <Slider key={side} label={label} min={0} max={90} step={1} value={crop[side] * 100} show={pct(crop[side])} reset={0} onChange={(n) => setCrop(side, n / 100)} onDone={done} testid={`editor-crop-${side}`} />
            ))}
          </div>
        </Section>
      )}
      {sound && !only && (
        <Section title="Speed and sound" testid="editor-sound">
          {speedPart}
          {volumePart}
        </Section>
      )}
      {sound && only === "speed" && (
        <Section title="Speed" testid="editor-speed-part">
          {speedPart}
        </Section>
      )}
      {sound && only === "volume" && (
        <Section title="Sound" testid="editor-volume-part">
          {volumePart}
        </Section>
      )}
      {show("fades") && (
        <Section title="Fades" testid="editor-fades">
          <Slider label="Fade in" min={0} max={fadeMax} step={0.1} value={secs(clip.fadeIn ?? 0)} show={`${secs(clip.fadeIn ?? 0)} s`} reset={0} onChange={(n) => patchClip(ed, id, { fadeIn: Math.round(n * US) }, "Fade in", "fadein")} onDone={done} testid="editor-fade-in" />
          <Slider label="Fade out" min={0} max={fadeMax} step={0.1} value={secs(clip.fadeOut ?? 0)} show={`${secs(clip.fadeOut ?? 0)} s`} reset={0} onChange={(n) => patchClip(ed, id, { fadeOut: Math.round(n * US) }, "Fade out", "fadeout")} onDone={done} testid="editor-fade-out" />
        </Section>
      )}
      {visual && show("adjust") &&
        (only ? (
          <>
            <Section title="Looks">
              <LookPicker clip={clip} />
            </Section>
            <AdjustPanel clip={clip} />
          </>
        ) : (
          <AdjustPanel clip={clip} />
        ))}
      {visual && show("keys") && (
        <Section
          title="Keyframes"
          testid="editor-keys"
          action={
            <Mini onClick={() => ed.apply(setKey(ed.peek(), id, Math.min(clip.dur, Math.max(0, ed.clock.t - clip.start))), "Add keyframe")} disabled={keyHere >= 0 || (clip.keys?.length ?? 0) >= KEYS_MAX} testid="editor-key-add">
              <Diamond className="h-3.5 w-3.5" aria-hidden />
              Add at playhead
            </Mini>
          }
        >
          {!keyed ? (
            <p className="text-[12.5px] text-muted-foreground">A keyframe remembers the clip's place, size, turn and opacity at one moment. Add two and the clip moves between them.</p>
          ) : (
            <ul className="space-y-1">
              {clip.keys!.map((k, i) => (
                <li key={k.t} className={cn("flex items-center gap-1 rounded-xl px-1", i === keyHere && "bg-lime/20")}>
                  <button type="button" onClick={() => ed.clock.seek(clip.start + k.t)} aria-label={`Go to the keyframe at ${secs(k.t)} seconds`} className="flex min-h-9 flex-1 items-center gap-1.5 rounded-lg px-1 text-left text-[12.5px] tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11">
                    <Diamond className="h-3 w-3 text-muted-foreground" aria-hidden />
                    {secs(k.t)} s
                  </button>
                  {i > 0 && (
                    <label className="flex items-center">
                      <span className="sr-only">How it arrives at the keyframe at {secs(k.t)} seconds</span>
                      <select value={k.ease ?? "linear"} onChange={(e) => ed.apply(setKey(ed.peek(), id, k.t, { ease: e.target.value as Ease }), "Keyframe easing")} className="h-8 rounded-lg bg-secondary/60 px-1.5 text-[12px] hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
                        {EASES.map((x) => (
                          <option key={x} value={x}>
                            {EASE_LABEL[x]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button type="button" onClick={() => ed.apply(deleteKey(ed.peek(), id, i), "Delete keyframe")} aria-label={`Delete the keyframe at ${secs(k.t)} seconds`} className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:w-11">
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {keyed && (
            <Mini onClick={() => ed.apply(deleteKey(ed.peek(), id), "Delete all keyframes")} testid="editor-key-clear">
              Delete all keyframes
            </Mini>
          )}
        </Section>
      )}
      {visual && show("transition") && <TransitionPanel clip={clip} />}
    </>
  );
}

/** R1579: one part of the selected clip's settings on its own, for a tool picked in the tool bar. */
export function ClipTool({ part }: { part: ClipPart }) {
  const ed = useEd();
  const only = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  if (!only) return <p className="rounded-2xl bg-secondary/50 p-3 text-[12.5px] text-muted-foreground">Select a clip first.</p>;
  return (
    <div className="space-y-2.5" data-testid={`editor-tool-${part}`}>
      <ClipPanels key={only.clip.id} ed={ed} clip={only.clip} track={only.track} only={part} />
    </div>
  );
}

export function Inspector({ maxP, planName, className }: { maxP: number; planName: string; className?: string }) {
  const ed = useEd();
  const only = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  return (
    <aside aria-label="Inspector" data-testid="editor-inspector" className={cn("space-y-2.5", className)}>
      {ed.sel.length > 1 ? (
        <Section title={`${ed.sel.length} clips selected`}>
          <p className="text-[12.5px] text-muted-foreground">Drag one to move them together. Select a single clip to change its settings.</p>
          <div className="flex gap-1.5">
            <Mini onClick={() => duplicateSelected(ed)}>Duplicate</Mini>
            <Mini onClick={() => deleteSelected(ed)}>Delete</Mini>
          </div>
        </Section>
      ) : only ? (
        <>
          <div className="px-1">
            <p className="truncate text-[14px] font-semibold" data-testid="editor-inspector-title">
              {clipName(only.clip, only.clip.mediaId ? ed.files.get(only.clip.mediaId) : undefined)}
            </p>
            <p className="text-[12px] capitalize text-muted-foreground">
              {only.clip.kind === "color" ? "Colour" : only.clip.kind === "image" ? "Photo" : only.clip.kind} · {trackLabel(ed.doc, only.track)} · {clock(only.clip.dur)}
            </p>
            <p className="text-[12px] tabular-nums text-muted-foreground" data-testid="editor-inspector-start">
              Starts at {frameWords(only.clip.start, ed.doc.canvas.fps)}
            </p>
          </div>
          <ClipPanels key={only.clip.id} ed={ed} clip={only.clip} track={only.track} />
        </>
      ) : (
        <>
          <p className="px-1 text-[12.5px] text-muted-foreground">Select a clip to change it. With nothing selected, these are the project's own settings.</p>
          <CanvasPanel maxP={maxP} planName={planName} />
        </>
      )}
    </aside>
  );
}
