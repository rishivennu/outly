"use client";
import { useMemo, useState } from "react";
import { Captions as CaptionsIcon, Paintbrush, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CAPTION_LANGUAGES } from "@/lib/captions/languages";
import { ApiError, api } from "@/lib/client/api";
import {
  CAPTION_POSITIONS, CAPTION_POSITION_LABEL, CAPTION_PRESETS, CAPTION_PRESET_LABEL, type CaptionLook, type CaptionPosition, type CaptionPreset, type CaptionSet, type ChunkWords, type LineRules, type Piece,
  applyCaptions, brandIsEmpty, captionCount, captionPlan, captionSets, captionStyle, captionTargets, captionTransform, linesFromParts, removeCaptions, restyleCaptions,
} from "@/lib/editor/ai-core";
import type { CaptionPart } from "@/lib/editor/captions";
import { US, type Clip, type ProjectDoc } from "@/lib/editor/doc-core";
import { sourceWindow } from "@/lib/editor/media-assist-core";
import { findClip } from "@/lib/editor/timeline-core";
import { Pick, Section, Seg } from "./controls";
import type { PanelProps } from "./extras";
import { smart, useBrand, useCaptionRun } from "./smart-store";
import { useEd, type Ed } from "./store";

/**
 * R1567: the Captions tab. One press listens to the selected clips (or every video clip), a part at a time, and puts
 * what was said on a "Captions" track as text clips: one undo step, each caption an ordinary text clip to edit.
 * Charged as Caption Studio is. A run goes on while another tab is open (components/editor/smart-store.ts).
 */

const HINT = "rounded-2xl bg-secondary/50 p-3 text-[12.5px] text-muted-foreground";
const LANGS = [{ value: "", label: "Detect it" }, ...CAPTION_LANGUAGES.map((l) => ({ value: l.code, label: l.name }))];
const PRESETS = CAPTION_PRESETS.map((value) => ({ value, label: CAPTION_PRESET_LABEL[value] }));
const POSITIONS = CAPTION_POSITIONS.map((value) => ({ value, label: CAPTION_POSITION_LABEL[value] }));

/** What was picked last, kept while the Editor is open (the panel is unmounted when another tab shows). */
const picked: { lang: string; preset: CaptionPreset; pos: CaptionPosition } = { lang: "", preset: "clean", pos: "bottom" };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done, stop) => {
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), stop(new DOMException("Stopped", "AbortError"))), { once: true });
  });

/** One part's words. A busy or failed model is asked again: the same run and the same sound are never charged twice. */
async function hear(url: string, json: unknown, signal: AbortSignal): Promise<CaptionPart> {
  for (let tries = 0; ; tries++) {
    try {
      return await api<CaptionPart>(url, { method: "POST", json, signal });
    } catch (e) {
      const again = e instanceof ApiError && tries < 2 && (e.status === 429 || e.status === 502 || e.status === 504);
      if (!again || signal.aborted) throw e;
      await wait(e.status === 429 ? 8_000 : 1_500, signal);
    }
  }
}

const windowOf = (ed: Ed) => (c: Clip) => sourceWindow(c, c.mediaId ? ed.sourceUs(c.mediaId) : null);

/** How many parts a press will listen to, and how much sound that is. Null with the reason when it can't start. */
function estimate(ed: Ed, doc: ProjectDoc, groups: readonly { clipIds: string[] }[]): { parts: number[]; sourceUs: number } | { error: string } {
  const parts: number[] = [];
  let sourceUs = 0;
  for (const g of groups) {
    const p = captionPlan(doc, g.clipIds, windowOf(ed));
    if (!p.ok) return { error: p.error };
    parts.push(p.chunks.length);
    sourceUs += p.sourceUs;
  }
  return { parts, sourceUs };
}

async function makeCaptions(ed: Ed, o: { selection: readonly string[]; lang: string; look: CaptionLook }) {
  const projectId = ed.id;
  if (smart.get().run) return;
  const groups = captionTargets(ed.peek(), o.selection);
  if (!groups.length) return ed.notify("Add a video to the timeline first. Captions are made from what is said in it.", "info");
  const est = estimate(ed, ed.peek(), groups);
  if ("error" in est) return ed.notify(est.error, "error");
  const ctrl = new AbortController();
  let total = est.parts.reduce((a, b) => a + b, 0);
  let done = 0;
  const show = () => smart.setRun({ projectId, done, total, stop: () => ctrl.abort() });
  show();
  try {
    if (!(await ed.ensureSaved())) throw new Error("Your last changes couldn't be saved, so captions can't start yet. Check your connection and try again.");
    const run = `ed-${crypto.randomUUID()}`;
    const url = `/api/editor/projects/${encodeURIComponent(projectId)}/captions`;
    const sets: CaptionSet[] = [];
    for (const [gi, g] of groups.entries()) {
      const parts: ChunkWords[] = [];
      let rules: LineRules | null = null;
      let chunks = 1;
      for (let i = 0; i < chunks; i++) {
        const r = await hear(url, { clipIds: g.clipIds, chunk: i, run, ...(o.lang ? { lang: o.lang } : {}) }, ctrl.signal);
        if (i === 0) {
          // The server's count is the one that holds (it knows the file's real length).
          total += r.chunks - est.parts[gi]!;
          chunks = r.chunks;
        } else if (r.chunks !== chunks) throw new Error("The timeline was saved with different clips while captions were being made. Make captions again.");
        parts.push({ from: r.chunk.from, to: r.chunk.to, words: r.words });
        rules ??= r.lines;
        done++;
        show();
      }
      // Where the clips are now: one that was moved or trimmed meanwhile still gets the right lines.
      const now = ed.peek();
      const pieces = g.clipIds.flatMap((id): Piece[] => {
        const c = findClip(now, id)?.clip;
        return c ? [{ id: c.id, start: c.start, dur: c.dur, ...(c.in ? { in: c.in } : {}), ...(c.speed && c.speed !== 1 ? { speed: c.speed } : {}) }] : [];
      });
      sets.push(...captionSets(pieces, linesFromParts(parts, rules ?? {})));
    }
    if (ctrl.signal.aborted) throw new DOMException("Stopped", "AbortError");
    const r = applyCaptions(ed.peek(), sets, o.look);
    if (ed.apply(r, "Captions") && r.ok) ed.notify(`${r.ids.length} ${r.ids.length === 1 ? "caption" : "captions"} added. Undo takes them off again.`, "ok");
  } catch (e) {
    if (ctrl.signal.aborted) ed.notify("Captions stopped. Nothing was added.", "info");
    else ed.notify(e instanceof Error && e.message ? e.message : "Captions couldn't be made. Try again.", "error");
  } finally {
    if (smart.get().run?.projectId === projectId) smart.setRun(null);
  }
}

const mins = (us: number) => {
  const s = Math.round(us / US);
  return s < 60 ? `${Math.max(1, s)} s` : `${Math.round(s / 60)} min`;
};

export function CaptionsPanel({ projectId, doc, selection }: PanelProps) {
  const ed = useEd();
  const run = useCaptionRun(projectId);
  const brand = useBrand();
  const [lang, setLang] = useState(picked.lang);
  const [preset, setPreset] = useState<CaptionPreset>(picked.preset);
  const [pos, setPos] = useState<CaptionPosition>(picked.pos);

  const groups = useMemo(() => captionTargets(doc, selection), [doc, selection]);
  const clips = groups.reduce((n, g) => n + g.clipIds.length, 0);
  const fromSelection = groups.some((g) => g.clipIds.some((id) => selection.includes(id)));
  // A file's length can arrive after the timeline did (ed.files, ed.info), and changes how much there is to hear.
  const est = useMemo(() => (groups.length ? estimate(ed, doc, groups) : null), [ed, ed.files, ed.info, doc, groups]);
  const look = useMemo((): CaptionLook => ({ style: captionStyle(preset, doc.canvas, brand && !brandIsEmpty(brand) ? brand : null), transform: captionTransform(pos, doc.canvas) }), [preset, pos, doc.canvas, brand]);
  const have = captionCount(doc);
  // With source clips selected that have captions, the buttons below act on those only.
  const ids = groups.flatMap((g) => g.clipIds);
  const scope = fromSelection && captionCount(doc, ids) > 0 ? ids : undefined;
  const inScope = scope ? captionCount(doc, scope) : have;
  const s = look.style;

  return (
    <>
      <Section title="Auto captions" testid="editor-captions">
        {groups.length === 0 ? (
          <p className={HINT}>Add a video to the timeline first. Captions are made from what is said in it.</p>
        ) : (
          <>
            <p className="text-[12.5px] text-muted-foreground" data-testid="editor-captions-target">
              {fromSelection ? (clips === 1 ? "For the selected clip." : `For the ${clips} selected clips.`) : clips === 1 ? "For the video on the timeline. Select a clip to caption only that one." : `For all ${clips} video clips. Select clips to caption only those.`}
              {est && !("error" in est) && ` About ${mins(est.sourceUs)} of sound.`}
            </p>
            <Pick label="Spoken language" value={lang} options={LANGS} onChange={(v) => (setLang(v), (picked.lang = v))} testid="editor-captions-lang" />
            <div className="space-y-1">
              <p className="text-[12.5px] text-muted-foreground">Look</p>
              <Seg label="Caption look" value={preset} options={PRESETS} onChange={(v) => (setPreset(v), (picked.preset = v))} testid="editor-captions-preset" wrap />
              <div aria-hidden className="grid h-14 place-items-center rounded-xl bg-[#16181c] px-2">
                <span className="max-w-full truncate text-[15px] leading-tight" style={{ color: s.color, fontWeight: s.weight, textTransform: s.upper ? "uppercase" : undefined, letterSpacing: s.letter ? `${s.letter}em` : undefined, background: s.bg ?? undefined, padding: s.bg ? "2px 8px" : undefined, borderRadius: 4, WebkitTextStroke: s.strokeW ? `0.6px ${s.stroke ?? "#000"}` : undefined }}>
                  What is being said
                </span>
              </div>
              {preset === "brand" && brand !== undefined && (!brand || brandIsEmpty(brand)) && <p className="text-[12px] text-muted-foreground">Your brand kit is empty, so this looks like Clean. Set it up under Smart tools.</p>}
            </div>
            <div className="space-y-1">
              <p className="text-[12.5px] text-muted-foreground">Position</p>
              <Seg label="Caption position" value={pos} options={POSITIONS} onChange={(v) => (setPos(v), (picked.pos = v))} testid="editor-captions-position" />
            </div>
            {est && "error" in est && <p className="rounded-2xl bg-destructive/10 p-3 text-[12.5px] text-destructive">{est.error}</p>}
            {run ? (
              <div role="status" aria-live="polite" className="space-y-2" data-testid="editor-captions-progress">
                <div role="progressbar" aria-label="Making captions" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done} className="h-2 overflow-hidden rounded-full bg-secondary">
                  <div className="h-full rounded-full bg-lime transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${Math.max(4, Math.round((run.done / Math.max(1, run.total)) * 100))}%` }} />
                </div>
                <p className="text-[12.5px] text-muted-foreground">
                  Listening to part {Math.min(run.done + 1, run.total)} of {run.total}. You can keep editing.
                </p>
                <Button variant="subtle" size="sm" onClick={run.stop} data-testid="editor-captions-stop">
                  <Square className="h-3.5 w-3.5" aria-hidden />
                  Stop
                </Button>
              </div>
            ) : (
              <Button variant="lime" size="sm" disabled={!!est && "error" in est} onClick={() => void makeCaptions(ed, { selection, lang, look })} data-testid="editor-captions-make">
                <CaptionsIcon className="h-4 w-4" aria-hidden />
                {inScope > 0 ? "Make captions again" : "Make captions"}
              </Button>
            )}
            <p className="text-[12px] text-muted-foreground">Uses your plan&apos;s AI captions, as Caption Studio does: each video file counts once a month, however often you caption it.{groups.length > 1 ? ` These clips come from ${groups.length} files.` : ""}</p>
          </>
        )}
      </Section>
      {have > 0 && (
        <Section title="Captions on the timeline" testid="editor-captions-have">
          <p className="text-[12.5px] text-muted-foreground">
            {scope ? `${inScope} of ${have} belong to the selected ${clips === 1 ? "clip" : "clips"}.` : `${have} ${have === 1 ? "caption" : "captions"}.`} Each one is a text clip: select it on the timeline to change its words, timing or look.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button variant="subtle" size="sm" onClick={() => ed.apply(restyleCaptions(ed.peek(), look, scope), "Restyle captions")} data-testid="editor-captions-restyle">
              <Paintbrush className="h-4 w-4" aria-hidden />
              Use this look and position
            </Button>
            <Button variant="subtle" size="sm" onClick={() => ed.apply(removeCaptions(ed.peek(), scope), "Remove captions")} data-testid="editor-captions-remove">
              <Trash2 className="h-4 w-4" aria-hidden />
              {scope ? "Remove these captions" : "Remove all captions"}
            </Button>
          </div>
        </Section>
      )}
    </>
  );
}
