"use client";
import { useEffect, useState } from "react";
import { Textarea } from "@/components/ui/field";
import { ASPECTS, ASPECT_INFO, DEFAULT_TEXT, FONTS, FPS, MIN_CLIP_US, TEXT_ANIMS, TEXT_MAX, TIER_LABEL, TRANSITIONS, TRANSITION_LABEL, US, exportSize, pLabel, type Adjust, type Aspect, type Clip, type FontName, type Fps, type TextAnim, type TextStyle, type TransitionKind } from "@/lib/editor/doc-core";
import { fontFile, fontWeights } from "@/lib/editor/text-core";
import { setCanvas, setTransition, transitionRoom, updateClip, type ClipPatch } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { Color, Mini, Pick, Section, Seg, Slider, Toggle } from "./controls";
import { previewChoices, previewLabel, previewShort, type PreviewChoice } from "@/lib/editor/preview-core";
import { pickPreview, useDeviceTier, usePreviewQuality } from "./device";
import { useEd, type Ed } from "./store";
import { secs } from "./view-core";

/** R1563: the panels that change one clip's text, colour and transition, and the canvas. The inspector and the left panel share them. */

/**
 * A change to one clip. With a `name` (a slider, a colour, typing), changes close together are one undo step;
 * without one (a choice, a switch, a reset) every change is its own step.
 */
export const patchClip = (ed: Ed, id: string, patch: ClipPatch, label: string, name?: string) => ed.apply(updateClip(ed.peek(), id, patch), label, name ? { merge: `${name}:${id}`, quiet: true } : { quiet: true });

const pct = (n: number) => `${Math.round(n * 100)}%`;
const signed = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n * 100)}`;

/* ------------------------------------------------------------------ colour */

export const LOOKS: readonly { id: string; label: string; adjust: Adjust | null }[] = [
  { id: "none", label: "As shot", adjust: null },
  { id: "vivid", label: "Vivid", adjust: { saturation: 1.4, contrast: 1.15 } },
  { id: "warm", label: "Warm", adjust: { warmth: 0.45, saturation: 1.1 } },
  { id: "cool", label: "Cool", adjust: { warmth: -0.45 } },
  { id: "soft", label: "Soft", adjust: { contrast: 0.9, brightness: 0.05 } },
  { id: "faded", label: "Faded", adjust: { contrast: 0.85, saturation: 0.8, brightness: 0.06 } },
  { id: "moody", label: "Moody", adjust: { contrast: 1.2, brightness: -0.08, saturation: 0.9, vignette: 0.5 } },
  { id: "bw", label: "Black and white", adjust: { saturation: 0, contrast: 1.1 } },
];

const sameLook = (a: Adjust | undefined, b: Adjust | null) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

export function LookPicker({ clip }: { clip: Clip }) {
  const ed = useEd();
  return (
    <div role="radiogroup" aria-label="Looks" className="grid grid-cols-2 gap-1.5">
      {LOOKS.map((l) => {
        const on = sameLook(clip.adjust, l.adjust);
        return (
          <button key={l.id} type="button" role="radio" aria-checked={on} data-testid={`editor-look-${l.id}`} onClick={() => !on && patchClip(ed, clip.id, { adjust: l.adjust }, `Look: ${l.label}`)} className={cn("min-h-10 rounded-xl px-2 text-[12.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11", on ? "bg-lime/25 text-foreground ring-2 ring-lime" : "bg-secondary/60 text-muted-foreground hover:text-foreground")}>
            {l.label}
          </button>
        );
      })}
    </div>
  );
}

export function AdjustPanel({ clip }: { clip: Clip }) {
  const ed = useEd();
  const a = clip.adjust ?? {};
  const set = (patch: Adjust, name: string) => patchClip(ed, clip.id, { adjust: { ...a, ...patch } }, "Colour", `adjust-${name}`);
  const done = ed.seal;
  return (
    <Section title="Colour" testid="editor-adjust" action={<Mini onClick={() => patchClip(ed, clip.id, { adjust: null }, "Reset colour")} disabled={!clip.adjust}>Reset</Mini>}>
      <Slider label="Brightness" min={-100} max={100} step={1} value={(a.brightness ?? 0) * 100} show={signed(a.brightness ?? 0)} reset={0} onChange={(v) => set({ brightness: v / 100 }, "brightness")} onDone={done} testid="editor-adjust-brightness" />
      <Slider label="Contrast" min={0} max={200} step={1} value={(a.contrast ?? 1) * 100} show={pct(a.contrast ?? 1)} reset={100} onChange={(v) => set({ contrast: v / 100 }, "contrast")} onDone={done} />
      <Slider label="Saturation" min={0} max={200} step={1} value={(a.saturation ?? 1) * 100} show={pct(a.saturation ?? 1)} reset={100} onChange={(v) => set({ saturation: v / 100 }, "saturation")} onDone={done} />
      <Slider label="Hue" min={-180} max={180} step={1} value={a.hue ?? 0} show={`${Math.round(a.hue ?? 0)}°`} reset={0} onChange={(v) => set({ hue: v }, "hue")} onDone={done} />
      <Slider label="Warmth" min={-100} max={100} step={1} value={(a.warmth ?? 0) * 100} show={signed(a.warmth ?? 0)} reset={0} onChange={(v) => set({ warmth: v / 100 }, "warmth")} onDone={done} />
      <Slider label="Blur" min={0} max={60} step={0.5} value={a.blur ?? 0} show={`${a.blur ?? 0} px`} reset={0} onChange={(v) => set({ blur: v }, "blur")} onDone={done} />
      <Slider label="Vignette" min={0} max={100} step={1} value={(a.vignette ?? 0) * 100} show={pct(a.vignette ?? 0)} reset={0} onChange={(v) => set({ vignette: v / 100 }, "vignette")} onDone={done} />
    </Section>
  );
}

/* ------------------------------------------------------------------ transition into a clip */

const DEFAULT_TRANSITION_US = Math.round(0.5 * US);

export function TransitionPanel({ clip }: { clip: Clip }) {
  const ed = useEd();
  const room = transitionRoom(ed.doc, clip.id);
  const cur = clip.transition;
  const set = (kind: TransitionKind | null, dur?: number) => ed.apply(setTransition(ed.peek(), clip.id, kind ? { kind, dur: Math.min(room, dur ?? cur?.dur ?? DEFAULT_TRANSITION_US) } : null), kind ? `Transition: ${TRANSITION_LABEL[kind]}` : "Remove transition", dur === undefined ? {} : { merge: `transition:${clip.id}` });
  return (
    <Section title="Transition in" testid="editor-transition">
      {room <= 0 ? (
        <p className="text-[12.5px] text-muted-foreground">A transition joins this clip to the one right before it on the same track. Move the two clips together first.</p>
      ) : (
        <>
          <div role="radiogroup" aria-label="Transition into this clip" className="grid grid-cols-2 gap-1.5">
            {([null, ...TRANSITIONS] as const).map((k) => {
              const on = (cur?.kind ?? null) === k;
              return (
                <button key={k ?? "none"} type="button" role="radio" aria-checked={on} data-testid={`editor-transition-${k ?? "none"}`} onClick={() => !on && set(k)} className={cn("min-h-10 rounded-xl px-2 text-[12.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11", on ? "bg-lime/25 text-foreground ring-2 ring-lime" : "bg-secondary/60 text-muted-foreground hover:text-foreground")}>
                  {k ? TRANSITION_LABEL[k] : "None"}
                </button>
              );
            })}
          </div>
          {cur && <Slider label="Length" min={Math.ceil((MIN_CLIP_US / US) * 100) / 100} max={Math.floor(secs(room) * 100) / 100} step={0.01} value={secs(cur.dur)} show={`${secs(cur.dur)} s`} onChange={(v) => set(cur.kind, Math.round(v * US))} onDone={ed.seal} />}
        </>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ text */

const WEIGHT_LABEL: Record<number, string> = { 400: "Regular", 500: "Medium", 700: "Bold", 900: "Black" };
const ANIM_LABEL: Record<TextAnim, string> = { none: "None", fade: "Fade", rise: "Rise", pop: "Pop", slide: "Slide" };

/** R1580: quick sizes and colours for a text, one tap each, next to the slider and the picker. */
const TEXT_SIZES = [
  { value: 48, label: "Small" },
  { value: 72, label: "Medium" },
  { value: 110, label: "Large" },
  { value: 160, label: "Huge" },
] as const;
const TEXT_SWATCHES = [
  { value: "#ffffff", label: "White" },
  { value: "#000000", label: "Black" },
  { value: "#aef50a", label: "Lime" },
  { value: "#ffe14d", label: "Yellow" },
  { value: "#ff4d4d", label: "Red" },
  { value: "#4da3ff", label: "Blue" },
] as const;

/** A text's one part on its own, for a tool on a phone and a tablet. */
export type TextOnly = "words" | "font" | "size" | "color" | "style" | "motion";

/**
 * R1579: `only` shows one part on its own (the words and the font, the box and outline, or the spacing and motion), for a tool on a phone.
 * R1580: the words, the font, the size and the colour are tools of their own too, each with quick picks.
 */
export function TextPanel({ clip, only }: { clip: Clip; only?: TextOnly }) {
  const ed = useEd();
  const s: TextStyle = clip.style ?? DEFAULT_TEXT;
  const [words, setWords] = useState(clip.text ?? "");
  useEffect(() => setWords(clip.text ?? ""), [clip.id, clip.text]);
  const set = (patch: Partial<TextStyle>, name?: string) => patchClip(ed, clip.id, { style: { ...s, ...patch } }, "Text style", name && `text-${name}`);
  const done = ed.seal;
  const weights = fontWeights(s.font);
  const show = (p: TextOnly) => !only || only === p;
  const fontPart = (
    <>
      <Pick label="Font" value={s.font} options={FONTS.map((f) => ({ value: f, label: f }))} onChange={(font: FontName) => set({ font, weight: fontFile(font, s.weight).weight })} testid="editor-text-font" />
      {weights.length > 1 && <Pick label="Weight" value={fontFile(s.font, s.weight).weight} options={weights.map((w) => ({ value: w, label: WEIGHT_LABEL[w] ?? String(w) }))} onChange={(weight) => set({ weight })} testid="editor-text-weight" />}
    </>
  );
  const sizePart = <Slider label="Size" min={16} max={300} step={1} value={s.size} show={`${Math.round(s.size)} px`} reset={DEFAULT_TEXT.size} onChange={(size) => set({ size }, "size")} onDone={done} testid="editor-text-size" />;
  const colorPart = <Color label="Colour" value={s.color} onChange={(color) => set({ color }, "color")} onDone={done} testid="editor-text-color" />;
  const alignPart = (
    <Seg
      label="Alignment"
      value={s.align}
      onChange={(align) => set({ align })}
      options={[
        { value: "left", label: "Left" },
        { value: "center", label: "Centre" },
        { value: "right", label: "Right" },
      ]}
    />
  );
  const casePart = (
    <>
      <Toggle label="Capitals" on={!!s.upper} onChange={(upper) => set({ upper })} />
      <Toggle label="Slanted" on={!!s.italic} onChange={(italic) => set({ italic })} />
    </>
  );
  return (
    <>
      {only === "font" && (
        <Section title="Font" testid="editor-text-font-part">
          {fontPart}
          {casePart}
        </Section>
      )}
      {only === "size" && (
        <Section title="Size" testid="editor-text-size-part">
          <Seg label="Quick sizes" value={TEXT_SIZES.some((x) => x.value === Math.round(s.size)) ? Math.round(s.size) : null} options={TEXT_SIZES.map((x) => ({ value: x.value as number, label: x.label }))} onChange={(size) => set({ size })} testid="editor-text-sizes" />
          {sizePart}
        </Section>
      )}
      {only === "color" && (
        <Section title="Colour" testid="editor-text-color-part">
          <div role="radiogroup" aria-label="Quick colours" className="flex flex-wrap gap-1.5">
            {TEXT_SWATCHES.map((c) => {
              const on = s.color.toLowerCase() === c.value;
              return (
                <button key={c.value} type="button" role="radio" aria-checked={on} aria-label={c.label} title={c.label} data-testid={`editor-text-swatch-${c.label.toLowerCase()}`} onClick={() => !on && set({ color: c.value })} className={cn("grid h-10 w-10 place-items-center rounded-full ring-1 ring-border transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:w-11", on && "ring-[3px] ring-lime")}>
                  <span aria-hidden className="h-7 w-7 rounded-full ring-1 ring-black/15" style={{ background: c.value }} />
                </button>
              );
            })}
          </div>
          {colorPart}
        </Section>
      )}
      {show("words") && (
        <Section title="Text" testid="editor-text">
          <label className="block">
            <span className="sr-only">Words</span>
            <Textarea
              value={words}
              rows={3}
              maxLength={TEXT_MAX}
              data-testid="editor-text-words"
              onChange={(e) => {
                setWords(e.target.value);
                // A text clip can't be empty: the last words stay until there are new ones.
                if (e.target.value.trim()) patchClip(ed, clip.id, { text: e.target.value }, "Edit text", "text-words");
              }}
              onBlur={() => {
                if (!words.trim()) setWords(clip.text ?? "");
                done();
              }}
            />
          </label>
          {!only && fontPart}
          {!only && sizePart}
          {!only && colorPart}
          {alignPart}
          {!only && casePart}
        </Section>
      )}
      {show("style") && (
        <Section title="Box, outline and shadow">
          <Toggle label="Box behind the words" on={!!s.bg} onChange={(on) => set({ bg: on ? "#000000" : null, bgOpacity: on ? (s.bgOpacity ?? 0.6) : undefined })} testid="editor-text-box" />
          {s.bg && (
            <>
              <Color label="Box colour" value={s.bg} onChange={(bg) => set({ bg }, "bg-color")} onDone={done} />
              <Slider label="Box strength" min={0} max={100} step={1} value={(s.bgOpacity ?? 1) * 100} show={pct(s.bgOpacity ?? 1)} onChange={(v) => set({ bgOpacity: v / 100 }, "bg-opacity")} onDone={done} />
            </>
          )}
          <Slider label="Outline" min={0} max={24} step={0.5} value={s.strokeW ?? 0} show={`${s.strokeW ?? 0} px`} reset={0} onChange={(strokeW) => set({ strokeW, stroke: s.stroke ?? "#000000" }, "stroke")} onDone={done} />
          {(s.strokeW ?? 0) > 0 && <Color label="Outline colour" value={s.stroke ?? "#000000"} onChange={(stroke) => set({ stroke }, "stroke-color")} onDone={done} />}
          <Toggle label="Shadow" on={!!s.shadow} onChange={(shadow) => set({ shadow })} />
        </Section>
      )}
      {show("motion") && (
        <Section title="Spacing and motion">
          <Slider label="Line height" min={0.7} max={3} step={0.05} value={s.lineHeight ?? 1.15} show={(s.lineHeight ?? 1.15).toFixed(2)} reset={1.15} onChange={(lineHeight) => set({ lineHeight }, "line")} onDone={done} />
          <Slider label="Letter spacing" min={-0.2} max={1} step={0.01} value={s.letter ?? 0} show={(s.letter ?? 0).toFixed(2)} reset={0} onChange={(letter) => set({ letter }, "letter")} onDone={done} />
          <Slider label="Widest line" min={10} max={100} step={1} value={(s.maxW ?? 0.86) * 100} show={pct(s.maxW ?? 0.86)} reset={86} onChange={(v) => set({ maxW: v / 100 }, "maxw")} onDone={done} />
          <Pick label="Comes in" value={s.animIn ?? "none"} options={TEXT_ANIMS.map((a) => ({ value: a, label: ANIM_LABEL[a] }))} onChange={(animIn) => set({ animIn })} />
          <Pick label="Goes out" value={s.animOut ?? "none"} options={TEXT_ANIMS.map((a) => ({ value: a, label: ANIM_LABEL[a] }))} onChange={(animOut) => set({ animOut })} />
        </Section>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ the canvas */

export function CanvasPanel({ maxP, planName }: { maxP: number; planName: string }) {
  const ed = useEd();
  const tier = useDeviceTier();
  const quality = usePreviewQuality();
  const canvas = ed.doc.canvas;
  const out = exportSize(canvas, maxP);
  return (
    <>
      <Section title="Canvas" testid="editor-canvas-panel">
        <Seg label="Shape" value={canvas.aspect} wrap testid="editor-aspect" options={ASPECTS.map((a: Aspect) => ({ value: a, label: a, title: ASPECT_INFO[a].use }))} onChange={(a) => ed.apply(setCanvas(ed.peek(), a), `Shape ${a}`)} />
        <p className="text-[12px] text-muted-foreground">
          {ASPECT_INFO[canvas.aspect].label}, {canvas.width} x {canvas.height}. {ASPECT_INFO[canvas.aspect].use}.
        </p>
        <Seg label="Frames a second" value={canvas.fps} testid="editor-fps" options={FPS.map((f: Fps) => ({ value: f, label: String(f) }))} onChange={(f) => ed.apply(setCanvas(ed.peek(), ed.peek().canvas.aspect, f), `${f} frames a second`)} />
        <p className="text-[12px] text-muted-foreground">Frames a second. Every cut sits on a frame, so changing this moves cuts to the nearest one.</p>
        <Color label="Background" value={canvas.background} testid="editor-background" onChange={(background) => ed.apply({ ...ed.peek(), canvas: { ...ed.peek().canvas, background } }, "Background", { merge: "background" })} onDone={ed.seal} />
      </Section>
      <Section title="Quality">
        <p className="text-[12.5px] text-muted-foreground">
          {planName} exports up to {pLabel(maxP)}: {out.width} x {out.height} for this shape.
        </p>
        {tier && (
          <>
            <Seg label="Preview quality" value={quality.choice} wrap testid="editor-preview-quality" options={previewChoices(tier).map((c: PreviewChoice) => ({ value: c, label: previewLabel(c) }))} onChange={pickPreview} />
            <p className="text-[12.5px] text-muted-foreground" data-testid="editor-preview-note">
              {quality.choice === "auto"
                ? `Auto draws the preview at up to ${previewShort("auto", tier, quality.lowered)}p on this device (${TIER_LABEL[tier]}).${quality.lowered > 0 ? " It was lowered to keep playback smooth." : " It steps down when playback misses frames."}`
                : `The preview is drawn at up to ${previewShort(quality.choice, tier, 0)}p.`}{" "}
              The export is not affected.
            </p>
          </>
        )}
      </Section>
    </>
  );
}
