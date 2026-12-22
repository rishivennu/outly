"use client";
import { useEffect, useMemo, useState } from "react";
import { Crop, ImageIcon, LayoutTemplate, Plus, Scissors, Search, Stamp, Type, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { ApiError, api } from "@/lib/client/api";
import { BRAND_COLORS_MAX, type BrandKit, addLogo, applyBrand, applyReframe, applySilence, rangesTotalUs, reframeSummary } from "@/lib/editor/ai-core";
import type { BrandView, TemplateView } from "@/lib/editor/brand";
import { FONTS, US, clock, type Clip, type FontName } from "@/lib/editor/doc-core";
import { type Range, type ReframePiece, SILENCE_DB_DEFAULT, SILENCE_DB_MAX, SILENCE_DB_MIN, SILENCE_MIN_MS_DEFAULT, SILENCE_MIN_MS_MAX, SILENCE_MIN_MS_MIN, isReframeAspect } from "@/lib/editor/media-assist-core";
import type { EditorFile } from "@/lib/editor/projects";
import { findClip } from "@/lib/editor/timeline-core";
import { Color, Mini, Pick, Section, Seg, Slider } from "./controls";
import type { PanelProps } from "./extras";
import { FilePicker } from "./FilePicker";
import { cutsFit, smart, useBrand, useCuts } from "./smart-store";
import { fileFromLibrary, useEd, type Ed } from "./store";

/**
 * R1567: the Smart tools tab. Cut the quiet parts out of a clip (found on the server, each one yours to keep or
 * leave, drawn on the timeline before anything is cut), frame a clip for the canvas, the studio's brand kit, and
 * saving this project's layout as a template. Every change to the timeline is one undo step.
 */

const HINT = "rounded-2xl bg-secondary/50 p-3 text-[12.5px] text-muted-foreground";
const NOTE = "text-[12.5px] text-muted-foreground";
const FONT_OPTIONS = FONTS.map((f) => ({ value: f, label: f }));
const ROLES = [
  { value: "heading" as const, label: "Heading font" },
  { value: "body" as const, label: "Body font" },
];
/** A colour to start from when one is added: the first of these the kit doesn't hold yet. */
const STARTERS = ["#ffffff", "#000000", "#c6f432", "#ffe14a", "#ff5a5f", "#3b82f6", "#16181c"];

/** What was picked or found last, kept while the Editor is open (the panel is unmounted when another tab shows). */
const picked = { noiseDb: SILENCE_DB_DEFAULT, minMs: SILENCE_MIN_MS_DEFAULT };
type Framing = { projectId: string; clipId: string; at: { start: number; dur: number }; pieces: ReframePiece[]; facesSeen: number; note: string };
let framing: Framing | null = null;

const why = (e: unknown, fallback: string) => (e instanceof ApiError && e.message ? e.message : fallback);
const secs = (us: number) => `${(us / US).toFixed(1)} s`;
const nameOf = (c: Clip | null | undefined) => (c?.name ? `"${c.name}"` : "the clip");
const NOT_SAVED = "Your last changes couldn't be saved, so this can't start yet. Check your connection and try again.";
const CHANGED = "That clip was moved, trimmed or removed while it was being looked at, so nothing was kept. Select it and look again.";

type Place = { start: number; dur: number; in: number; speed: number };
/** Where a clip sits and which part of its file it plays, this instant. Null when it is gone. */
function placeOf(ed: Ed, id: string): Place | null {
  const c = findClip(ed.peek(), id)?.clip;
  return c ? { start: c.start, dur: c.dur, in: c.in ?? 0, speed: c.speed ?? 1 } : null;
}
const samePlace = (a: Place | null, b: Place | null): a is Place => !!a && !!b && a.start === b.start && a.dur === b.dur && a.in === b.in && a.speed === b.speed;

/* ------------------------------------------------------------------ quiet parts */

function QuietParts({ projectId, clip }: { projectId: string; clip: Clip | null }) {
  const ed = useEd();
  const cuts = useCuts(projectId);
  const [noiseDb, setNoiseDb] = useState(picked.noiseDb);
  const [minMs, setMinMs] = useState(picked.minMs);
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState<string | null>(null);
  const sound = clip && (clip.kind === "video" || clip.kind === "audio") ? clip : null;
  const scanned = cuts ? (findClip(ed.doc, cuts.clipId)?.clip ?? null) : null;
  const fits = cutsFit(cuts, scanned);
  const on = cuts ? cuts.ranges.filter((r) => r.on) : [];

  const find = async () => {
    if (!sound || busy) return;
    setBusy(true);
    setEmpty(null);
    try {
      if (!(await ed.ensureSaved())) throw new ApiError(0, NOT_SAVED);
      // The scan reads the clip as it was just saved; one that is moved, trimmed or deleted meanwhile makes its times wrong.
      const at = placeOf(ed, sound.id);
      const r = await api<{ clipId: string; ranges: Range[] }>(`/api/editor/projects/${encodeURIComponent(projectId)}/silence`, { method: "POST", json: { clipId: sound.id, noiseDb, minMs } });
      if (!samePlace(at, placeOf(ed, r.clipId))) return ed.notify(CHANGED, "info");
      if (!r.ranges.length) {
        smart.setCuts(null);
        setEmpty("No quiet parts were found. Raise the level or shorten the shortest pause, then look again.");
        return;
      }
      smart.setCuts({ projectId, clipId: r.clipId, at, ranges: r.ranges.map((x) => ({ ...x, on: true })) });
    } catch (e) {
      ed.notify(why(e, "The quiet parts couldn't be found. Try again."), "error");
    } finally {
      setBusy(false);
    }
  };

  const tick = (i: number, v: boolean) => cuts && smart.setCuts({ ...cuts, ranges: cuts.ranges.map((r, j) => (j === i ? { ...r, on: v } : r)) });
  const tickAll = (v: boolean) => cuts && smart.setCuts({ ...cuts, ranges: cuts.ranges.map((r) => ({ ...r, on: v })) });
  const cut = () => {
    if (!cuts || !on.length) return;
    const r = applySilence(ed.peek(), cuts.clipId, on);
    if (!ed.apply(r, "Cut quiet parts", { select: true })) return;
    smart.setCuts(null);
    ed.notify(`${on.length} quiet ${on.length === 1 ? "part" : "parts"} cut, ${secs(rangesTotalUs(on))} shorter. Undo puts them back.`, "ok");
  };

  return (
    <Section title="Cut the quiet parts" testid="editor-silence">
      {!sound && !cuts ? (
        <p className={HINT}>Select one video or sound clip on the timeline. Outlly finds the pauses in it, and you choose which ones to cut.</p>
      ) : (
        <>
          {sound && (
            <>
              <Slider label="Quieter than" value={noiseDb} min={SILENCE_DB_MIN} max={SILENCE_DB_MAX} step={1} show={`${noiseDb} dB`} reset={SILENCE_DB_DEFAULT} onChange={(v) => (setNoiseDb(v), (picked.noiseDb = v))} testid="editor-silence-level" />
              <Slider label="Shortest pause to cut" value={minMs} min={SILENCE_MIN_MS_MIN} max={SILENCE_MIN_MS_MAX} step={100} show={`${(minMs / 1000).toFixed(1)} s`} reset={SILENCE_MIN_MS_DEFAULT} onChange={(v) => (setMinMs(v), (picked.minMs = v))} testid="editor-silence-min" />
              <Button variant={cuts ? "subtle" : "lime"} size="sm" disabled={busy} onClick={() => void find()} data-testid="editor-silence-find">
                <Search className="h-4 w-4" aria-hidden />
                {busy ? "Listening..." : cuts ? "Look again" : "Find quiet parts"}
              </Button>
            </>
          )}
          {busy && (
            <p role="status" aria-live="polite" className={NOTE}>
              Listening to {nameOf(sound)}. A long clip takes a little while.
            </p>
          )}
          {empty && !cuts && !busy && (
            <p role="status" className={HINT} data-testid="editor-silence-none">
              {empty}
            </p>
          )}
          {cuts && !fits && (
            <div className="space-y-2" data-testid="editor-silence-stale">
              <p className="rounded-2xl bg-destructive/10 p-3 text-[12.5px] text-destructive">{scanned ? "That clip was moved or trimmed after it was scanned, so the quiet parts no longer line up. Find them again." : "The scanned clip is no longer on the timeline."}</p>
              <Button variant="subtle" size="sm" onClick={() => smart.setCuts(null)}>
                Clear
              </Button>
            </div>
          )}
          {cuts && fits && (
            <div className="space-y-2" data-testid="editor-silence-found">
              <div className="flex items-center justify-between gap-2">
                <p className={NOTE} role="status" aria-live="polite">
                  {cuts.ranges.length} quiet {cuts.ranges.length === 1 ? "part" : "parts"} in {nameOf(scanned)}, shaded on the timeline. Ticked ones are cut.
                </p>
                <Mini onClick={() => tickAll(on.length !== cuts.ranges.length)} testid="editor-silence-all">
                  {on.length === cuts.ranges.length ? "Untick all" : "Tick all"}
                </Mini>
              </div>
              <ul className="max-h-60 space-y-1 overflow-y-auto pr-0.5">
                {cuts.ranges.map((r, i) => (
                  <li key={`${r.start}-${r.end}`} className="flex items-center gap-1 rounded-xl bg-secondary/50 pl-2 hairline">
                    <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 text-[12.5px] touch:min-h-11">
                      <input type="checkbox" checked={r.on} onChange={(e) => tick(i, e.target.checked)} data-testid={`editor-silence-tick-${i}`} className="h-4 w-4 shrink-0 accent-[hsl(var(--lime))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                      <span className="min-w-0 truncate tabular-nums">
                        {clock(r.start)} to {clock(r.end)}
                        <span className="text-muted-foreground"> · {secs(r.end - r.start)}</span>
                      </span>
                    </label>
                    <Mini onClick={() => ed.clock.seek(r.start)} label={`Go to the quiet part at ${clock(r.start)}`} testid={`editor-silence-go-${i}`}>
                      Go to
                    </Mini>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-1.5">
                <Button variant="lime" size="sm" disabled={!on.length} onClick={cut} data-testid="editor-silence-cut">
                  <Scissors className="h-4 w-4" aria-hidden />
                  {on.length ? `Cut ${on.length} quiet ${on.length === 1 ? "part" : "parts"} (${secs(rangesTotalUs(on))})` : "Tick a part to cut"}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => smart.setCuts(null)} data-testid="editor-silence-clear">
                  Clear
                </Button>
              </div>
              <p className="text-[12px] text-muted-foreground">Clips after each cut on the same track move left to close the gap. Other tracks stay where they are.</p>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ auto reframe */

function Reframe({ projectId, clip, aspect }: { projectId: string; clip: Clip | null; aspect: string }) {
  const ed = useEd();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Framing | null>(framing?.projectId === projectId ? framing : null);
  const video = clip?.kind === "video" ? clip : null;
  const keep = (f: Framing | null) => ((framing = f), setFound(f));
  const mine = found && video && found.clipId === video.id && found.at.start === video.start && found.at.dur === video.dur ? found : null;

  const scan = async () => {
    if (!video || busy) return;
    setBusy(true);
    try {
      if (!(await ed.ensureSaved())) throw new ApiError(0, NOT_SAVED);
      const at = placeOf(ed, video.id);
      const r = await api<{ clipId: string; pieces: ReframePiece[]; facesSeen: number; note: string }>(`/api/editor/projects/${encodeURIComponent(projectId)}/reframe`, { method: "POST", json: { clipId: video.id } });
      if (!samePlace(at, placeOf(ed, r.clipId))) return ed.notify(CHANGED, "info");
      keep({ projectId, clipId: r.clipId, at, pieces: r.pieces, facesSeen: r.facesSeen, note: r.note });
    } catch (e) {
      ed.notify(why(e, "Auto reframe couldn't read this clip. Try again, or frame it by hand."), "error");
    } finally {
      setBusy(false);
    }
  };
  const use = () => {
    if (!mine) return;
    if (!ed.apply(applyReframe(ed.peek(), mine.clipId, mine.pieces), "Auto reframe", { select: true })) return;
    keep(null);
    ed.notify("Framing applied. Each piece's crop is in the inspector if you want to move it.", "ok");
  };

  return (
    <Section title="Auto reframe" testid="editor-reframe">
      {!isReframeAspect(aspect) ? (
        <p className={HINT}>Auto reframe works on 9:16, 1:1 and 16:9 canvases. This project is {aspect}.</p>
      ) : !video ? (
        <p className={HINT}>Select one video clip. Outlly looks for the people in it and frames each shot for this {aspect} canvas.</p>
      ) : (
        <>
          <Button variant={mine ? "subtle" : "lime"} size="sm" disabled={busy} onClick={() => void scan()} data-testid="editor-reframe-scan">
            <Crop className="h-4 w-4" aria-hidden />
            {busy ? "Looking..." : mine ? "Look again" : `Frame for ${aspect}`}
          </Button>
          {busy && (
            <p role="status" aria-live="polite" className={NOTE}>
              Looking through {nameOf(video)}. This can take a minute for a long clip.
            </p>
          )}
          {mine && !busy && (
            <div className="space-y-2" data-testid="editor-reframe-found">
              <p className={NOTE} role="status" aria-live="polite">
                {reframeSummary(mine.pieces)} {mine.note}
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Button variant="lime" size="sm" onClick={use} data-testid="editor-reframe-apply">
                  Apply framing
                </Button>
                <Button variant="ghost" size="sm" onClick={() => keep(null)}>
                  Clear
                </Button>
              </div>
              {mine.pieces.length > 1 && <p className="text-[12px] text-muted-foreground">The clip is split where the framing changes.</p>}
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ brand kit */

type Draft = BrandKit & { logo: EditorFile | null };
const draftOf = (b: BrandView | null | undefined): Draft => ({ colors: [...(b?.colors ?? [])], headingFont: b?.headingFont ?? FONTS[0], bodyFont: b?.bodyFont ?? FONTS[0], logoMediaId: b?.logoMediaId ?? null, logo: b?.logo ?? null });
const same = (a: Draft, b: Draft) => a.headingFont === b.headingFont && a.bodyFont === b.bodyFont && a.logoMediaId === b.logoMediaId && a.colors.length === b.colors.length && a.colors.every((c, i) => c === b.colors[i]);

/** Unsaved changes to the kit, kept while another tab of the left panel shows. They belong to one saved kit in one visit. */
let kept: { stamp: string; draft: Draft } | null = null;

function Brand({ ed, doc, selection }: { ed: Ed; doc: PanelProps["doc"]; selection: readonly string[] }) {
  const brand = useBrand();
  const stamp = `${smart.epoch()}:${brand === undefined ? "wait" : brand === null ? "none" : (brand.updatedAt ?? "new")}`;
  const [draft, setShown] = useState<Draft>(() => (kept?.stamp === stamp ? kept.draft : draftOf(brand)));
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [role, setRole] = useState<"heading" | "body">("heading");
  const setDraft = (change: (d: Draft) => Draft) => {
    const next = change(kept?.stamp === stamp ? kept.draft : draft);
    kept = { stamp, draft: next };
    setShown(next);
  };
  // The saved kit arriving (or changing) replaces what is on screen; changes made to this very kit stay.
  useEffect(() => {
    if (kept?.stamp === stamp) return;
    kept = null;
    setShown(draftOf(smart.get().brand));
  }, [stamp]);
  const dirty = !same(draft, draftOf(brand));
  const texts = useMemo(() => selection.filter((id) => findClip(doc, id)?.clip.kind === "text"), [doc, selection]);
  const kit: BrandKit = { colors: draft.colors, headingFont: draft.headingFont, bodyFont: draft.bodyFont, logoMediaId: draft.logoMediaId };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ brand: BrandView }>("/api/editor/brand", { method: "PUT", json: kit });
      kept = null;
      smart.setBrand(r.brand);
      setShown(draftOf(r.brand));
      ed.notify("Brand kit saved. It is the same in every project of this studio.", "ok");
    } catch (e) {
      ed.notify(why(e, "The brand kit couldn't be saved. Try again."), "error");
    } finally {
      setBusy(false);
    }
  };
  const setColor = (i: number, hex: string) => setDraft((d) => ({ ...d, colors: d.colors.map((c, j) => (j === i ? hex.toLowerCase() : c)) }));
  const addColor = () => setDraft((d) => (d.colors.length >= BRAND_COLORS_MAX ? d : { ...d, colors: [...d.colors, STARTERS.find((c) => !d.colors.includes(c)) ?? "#808080"] }));
  const logo = () => {
    if (!draft.logo || !draft.logoMediaId) return;
    ed.addFile(draft.logo);
    ed.apply(addLogo(ed.peek(), draft.logoMediaId), "Add logo", { select: true });
  };

  if (brand === undefined) {
    return (
      <Section title="Brand kit" testid="editor-brand">
        <p className={NOTE} role="status">
          Loading your brand kit...
        </p>
      </Section>
    );
  }
  return (
    <Section title="Brand kit" testid="editor-brand">
      {brand === null && <p className="rounded-2xl bg-destructive/10 p-3 text-[12.5px] text-destructive">Your saved brand kit couldn&apos;t be loaded. You can still set one up here and save it.</p>}
      <p className={NOTE}>Your colours, fonts and logo, shared by every project in this studio. The first colour is the text colour, the second the box behind it.</p>
      <div className="space-y-1.5">
        {draft.colors.map((c, i) => (
          <div key={i} className="flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <Color label={i === 0 ? "Colour 1 (text)" : i === 1 ? "Colour 2 (box)" : `Colour ${i + 1}`} value={c} onChange={(hex) => setColor(i, hex)} testid={`editor-brand-color-${i}`} />
            </div>
            <button type="button" onClick={() => setDraft((d) => ({ ...d, colors: d.colors.filter((_, j) => j !== i) }))} aria-label={`Remove colour ${i + 1}`} data-testid={`editor-brand-color-remove-${i}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:w-11">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        ))}
        {draft.colors.length < BRAND_COLORS_MAX ? (
          <Mini onClick={addColor} testid="editor-brand-color-add">
            <Plus className="h-3.5 w-3.5" aria-hidden />
            Add a colour
          </Mini>
        ) : (
          <p className="text-[12px] text-muted-foreground">A kit holds {BRAND_COLORS_MAX} colours.</p>
        )}
      </div>
      <Pick<FontName> label="Heading font" value={draft.headingFont} options={FONT_OPTIONS} onChange={(headingFont) => setDraft((d) => ({ ...d, headingFont }))} testid="editor-brand-heading" />
      <Pick<FontName> label="Body font" value={draft.bodyFont} options={FONT_OPTIONS} onChange={(bodyFont) => setDraft((d) => ({ ...d, bodyFont }))} testid="editor-brand-body" />
      <div className="flex items-center gap-2">
        <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-lg bg-[repeating-conic-gradient(hsl(var(--foreground)/0.08)_0_25%,transparent_0_50%)] bg-[length:12px_12px] hairline">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {draft.logo?.thumbnailUrl || draft.logo?.url ? <img src={draft.logo.thumbnailUrl ?? draft.logo.url ?? undefined} alt="" className="h-full w-full object-contain" /> : <ImageIcon className="h-4 w-4 text-muted-foreground" aria-hidden />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px]">Logo</span>
          <span className="block truncate text-[11.5px] text-muted-foreground">{draft.logo ? draft.logo.name : "A PNG with a clear background works best."}</span>
        </span>
        <Mini onClick={() => setPicking(true)} testid="editor-brand-logo-pick">
          {draft.logo ? "Change" : "Pick"}
        </Mini>
        {draft.logo && (
          <Mini onClick={() => setDraft((d) => ({ ...d, logoMediaId: null, logo: null }))} label="Remove the logo from the kit" testid="editor-brand-logo-remove">
            Remove
          </Mini>
        )}
      </div>
      <Button variant={dirty ? "lime" : "subtle"} size="sm" disabled={busy || !dirty} onClick={() => void save()} data-testid="editor-brand-save">
        {busy ? "Saving..." : dirty ? "Save brand kit" : "Saved"}
      </Button>
      <div className="space-y-2 border-t border-border/60 pt-2.5">
        <p className={NOTE}>Use it in this project</p>
        <Seg label="Which font to use on the selected text" value={role} options={ROLES} onChange={setRole} testid="editor-brand-role" />
        <div className="flex flex-wrap gap-1.5">
          <Button variant="subtle" size="sm" disabled={!texts.length} onClick={() => ed.apply(applyBrand(ed.peek(), texts, kit, role), "Brand style", { select: true })} data-testid="editor-brand-apply">
            <Type className="h-4 w-4" aria-hidden />
            {texts.length > 1 ? `Style ${texts.length} selected texts` : "Style the selected text"}
          </Button>
          <Button variant="subtle" size="sm" disabled={!draft.logo} onClick={logo} data-testid="editor-brand-logo-add">
            <Stamp className="h-4 w-4" aria-hidden />
            Add logo
          </Button>
        </div>
        <p className="text-[12px] text-muted-foreground">{!texts.length ? "Select a title or caption on the timeline to style it. " : ""}The logo goes in the top right corner for the whole video, on its own track. For captions, pick the Brand look in the Captions tab.</p>
      </div>
      <FilePicker
        open={picking}
        onOpenChange={setPicking}
        title="Pick a logo photo"
        onPick={(lf) => {
          const f = fileFromLibrary(lf);
          if (!f || f.kind !== "image") return ed.notify("A logo is a photo. Pick a PNG or JPEG from your library.", "error");
          setDraft((d) => ({ ...d, logoMediaId: f.id, logo: f }));
          setPicking(false);
        }}
      />
    </Section>
  );
}

/* ------------------------------------------------------------------ save as template */

function SaveTemplate({ ed, projectId }: { ed: Ed; projectId: string }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<TemplateView | null>(null);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await ed.ensureSaved())) throw new ApiError(0, NOT_SAVED);
      const n = name.trim();
      const r = await api<{ template: TemplateView }>("/api/editor/templates", { method: "POST", json: { projectId, ...(n ? { name: n } : {}) } });
      setSaved(r.template);
      setName("");
      ed.notify(`Saved as the template "${r.template.name}".`, "ok");
    } catch (e) {
      ed.notify(why(e, "The template couldn't be saved. Try again."), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Save as a template" testid="editor-template-save">
      <p className={NOTE}>Keeps this project&apos;s canvas, titles, text styles and where each clip sits. Your videos, photos, sound and captions stay behind: each clip becomes a place to drop a new file.</p>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="block text-[12px] text-muted-foreground" htmlFor="editor-template-name">
          Name
        </label>
        <Input id="editor-template-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="The project's name" autoComplete="off" data-testid="editor-template-name" />
        <Button type="submit" variant="subtle" size="sm" disabled={busy} data-testid="editor-template-save-button">
          <LayoutTemplate className="h-4 w-4" aria-hidden />
          {busy ? "Saving..." : "Save as a template"}
        </Button>
      </form>
      {saved && (
        <p role="status" className={HINT} data-testid="editor-template-saved">
          &quot;{saved.name}&quot; is saved with {saved.slots} {saved.slots === 1 ? "place" : "places"} for files and {saved.texts} {saved.texts === 1 ? "text" : "texts"}. Start a project from it under Templates on the Editor&apos;s first page.
        </p>
      )}
    </Section>
  );
}

export function SmartPanel({ projectId, doc, selection }: PanelProps) {
  const ed = useEd();
  const clip = selection.length === 1 ? (findClip(doc, selection[0]!)?.clip ?? null) : null;
  return (
    <>
      <QuietParts projectId={projectId} clip={clip} />
      <Reframe projectId={projectId} clip={clip} aspect={doc.canvas.aspect} />
      <Brand ed={ed} doc={doc} selection={selection} />
      <SaveTemplate ed={ed} projectId={projectId} />
    </>
  );
}
