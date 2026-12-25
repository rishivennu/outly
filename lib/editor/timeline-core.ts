import {
  IDENTITY,
  KEYS_MAX,
  MARKERS_MAX,
  MAX_CLIPS,
  MAX_DURATION_US,
  MAX_TRACKS,
  MIN_CLIP_US,
  NAME_MAX,
  PHOTO_US,
  TRACK_HOLDS,
  TRANSITION_MAX_US,
  US,
  an,
  clipCount,
  fileUs,
  parseDoc,
  withCanvas,
  type Adjust,
  type Aspect,
  type Clip,
  type ClipKind,
  type Ease,
  type Fps,
  type Key,
  type ProjectDoc,
  type TextStyle,
  type Track,
  type TrackKind,
  type Transform,
  type Transition,
} from "./doc-core";
import { clipBefore, keyedAt, type Keyed } from "./frame-core";

/**
 * R1563: every change the Editor makes to a timeline, as a pure function: a project document in, a new one out (the
 * old one is never touched), or a sentence saying why not. The screen calls these, the history keeps their results,
 * and the tests run them without a browser.
 *
 * Rules every function keeps:
 *  - THE FRAME GRID. Frame n of a project sits at round(n x 1,000,000 / fps) microseconds. Every start and end these
 *    functions write is on that grid, so a cut is always between two frames. Work is done in frame numbers and turned
 *    back into microseconds at the end, which is why a clip's length may change by one microsecond when it moves.
 *  - No two clips on a track overlap, a clip sits on a track that holds its kind, and no clip is shorter than
 *    MIN_CLIP_US. A locked track refuses every change to its clips.
 *  - Whatever comes out passed parseDoc (the same check the server runs on save). If a change would not pass, the
 *    function answers { ok: false, error } and the caller keeps the document it had.
 *  - Follow-ups are tidied, not refused: a transition whose clips no longer touch is dropped, one longer than either
 *    clip is shortened, fades longer than the clip shrink, keyframes past the end are dropped.
 */

export type Ok = { ok: true; doc: ProjectDoc; /** The clips (or the track) this change made or moved, for the selection. */ ids: string[] };
export type Fail = { ok: false; error: string };
export type Result = Ok | Fail;
/** A file's length in microseconds by Media id, or null when it is not known (then trims are not limited by it). */
export type SourceUs = (mediaId: string) => number | null | undefined;

export const LOCKED = "That track is locked. Unlock it to change its clips.";
const NOT_FOUND = "That clip is no longer on the timeline.";
const NO_TRACK = "That track is no longer in the project.";
const TOO_LONG = "The timeline is at most 3 hours long.";
const fail = (error: string): Fail => ({ ok: false, error });

/* ------------------------------------------------------------------ the frame grid */

/** The frame a time falls on (the nearest one). */
export const frameOf = (us: number, fps: number) => Math.round((us * fps) / US);
/** Where frame `n` starts. */
export const frameUs = (n: number, fps: number) => Math.round((n * US) / fps);
/** A time moved onto the frame grid. */
export const toFrame = (us: number, fps: number) => frameUs(frameOf(us, fps), fps);
/** The first frame a clip starting at frame `sf` may end on: at least one frame, and at least MIN_CLIP_US. */
export function minEnd(sf: number, fps: number): number {
  let ef = sf + 1;
  while (frameUs(ef, fps) - frameUs(sf, fps) < MIN_CLIP_US) ef++;
  return ef;
}
/** The last frame a clip ending at frame `ef` may start on. */
function maxStart(ef: number, fps: number): number {
  let sf = ef - 1;
  while (sf > 0 && frameUs(ef, fps) - frameUs(sf, fps) < MIN_CLIP_US) sf--;
  return sf;
}
const MAX_F = (fps: number) => Math.floor((MAX_DURATION_US * fps) / US);

type Span = { sf: number; ef: number };
const span = (c: Pick<Clip, "start" | "dur">, fps: number): Span => ({ sf: frameOf(c.start, fps), ef: frameOf(c.start + c.dur, fps) });
const place = <T extends Pick<Clip, "start" | "dur">>(c: T, sf: number, ef: number, fps: number): T => ({ ...c, start: frameUs(sf, fps), dur: frameUs(ef, fps) - frameUs(sf, fps) });

/* ------------------------------------------------------------------ finding things */

export type Found = { track: Track; clip: Clip; ti: number };

export function findClip(doc: ProjectDoc, id: string): Found | null {
  for (let ti = 0; ti < doc.tracks.length; ti++) {
    const track = doc.tracks[ti]!;
    const clip = track.clips.find((c) => c.id === id);
    if (clip) return { track, clip, ti };
  }
  return null;
}

export const findTrack = (doc: ProjectDoc, id: string) => doc.tracks.find((t) => t.id === id) ?? null;
export const allClips = (doc: ProjectDoc) => doc.tracks.flatMap((t) => t.clips);
/** The clips under a time, bottom track first. */
export const clipsAt = (doc: ProjectDoc, t: number) => doc.tracks.flatMap((tr) => tr.clips.filter((c) => t >= c.start && t < c.start + c.dur));
export const trackKindFor = (k: ClipKind): TrackKind => (k === "audio" ? "audio" : k === "text" ? "text" : "video");
const sorted = (clips: readonly Clip[]) => [...clips].sort((a, b) => a.start - b.start);

/** "Video 2", "Text 1": a track's own name, or its kind and its place among the tracks of that kind. */
export function trackLabel(doc: ProjectDoc, track: Track): string {
  if (track.name?.trim()) return track.name.trim();
  const n = doc.tracks.filter((t) => t.kind === track.kind).findIndex((t) => t.id === track.id) + 1;
  return `${track.kind === "video" ? "Video" : track.kind === "audio" ? "Audio" : "Text"} ${n}`;
}

function newId(doc: ProjectDoc, prefix: "c" | "t", also: ReadonlySet<string> = new Set()): string {
  const used = new Set<string>(also);
  for (const t of doc.tracks) {
    used.add(t.id);
    for (const c of t.clips) used.add(c.id);
  }
  let n = (prefix === "c" ? clipCount(doc) : doc.tracks.length) + 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

/* ------------------------------------------------------------------ keeping a document valid */

const VISUAL: readonly ClipKind[] = ["video", "image", "color", "text"];

function omit<T extends object, K extends keyof T>(o: T, key: K): T {
  if (!(key in o)) return o;
  const c = { ...o };
  delete c[key];
  return c;
}

/** Fades that fit, keyframes inside the clip, nothing left as an empty leftover. */
function tidyClip(c: Clip): Clip {
  let out = c;
  const fi = c.fadeIn ?? 0;
  const fo = c.fadeOut ?? 0;
  if (fi + fo > c.dur) {
    const k = c.dur / (fi + fo);
    out = { ...out, fadeIn: Math.floor(fi * k), fadeOut: Math.floor(fo * k) };
  }
  if (out.fadeIn === 0) out = omit(out, "fadeIn");
  if (out.fadeOut === 0) out = omit(out, "fadeOut");
  if (out.keys) {
    const dur = out.dur;
    const keys = out.keys.filter((k, i, all) => k.t >= 0 && k.t <= dur && (i === 0 || k.t > all[i - 1]!.t));
    out = keys.length ? (keys.length === out.keys.length ? out : { ...out, keys }) : omit(out, "keys");
  }
  return out;
}

/** Clips in time order, each tidy, and transitions only where two clips touch (shortened to fit both). */
function tidyTrack(track: Track): Track {
  const clips = sorted(track.clips).map(tidyClip);
  const fixed = clips.map((c) => {
    if (!c.transition) return c;
    const prev = clipBefore({ clips }, c);
    if (!prev || !VISUAL.includes(c.kind)) return omit(c, "transition");
    const dur = Math.min(c.transition.dur, prev.dur, c.dur, TRANSITION_MAX_US);
    if (dur < MIN_CLIP_US) return omit(c, "transition");
    return dur === c.transition.dur ? c : { ...c, transition: { ...c.transition, dur } };
  });
  return { ...track, clips: fixed };
}

const withTrack = (doc: ProjectDoc, track: Track): ProjectDoc => ({ ...doc, tracks: doc.tracks.map((t) => (t.id === track.id ? tidyTrack(track) : t)) });

/** The last word: the same check the server runs. */
function done(doc: ProjectDoc, ids: string[] = []): Result {
  const r = parseDoc(doc);
  return r.ok ? { ok: true, doc, ids } : fail(r.error);
}

/* ------------------------------------------------------------------ room on a track */

const others = (track: Track, skip?: ReadonlySet<string>) => sorted(skip ? track.clips.filter((c) => !skip.has(c.id)) : track.clips);
/** A clip's edges in frames, rounded outwards, so a neighbour that is off the grid (an older project) keeps a whole frame clear. */
const startF = (c: Clip, fps: number) => Math.floor((c.start * fps) / US + 1e-9);
const endF = (c: Clip, fps: number) => Math.ceil(((c.start + c.dur) * fps) / US - 1e-9);

/** Is [sf, ef) free on the track (leaving out the clips in `skip`)? */
function isFree(track: Track, sf: number, ef: number, fps: number, skip?: ReadonlySet<string>): boolean {
  if (sf < 0) return false;
  const a = frameUs(sf, fps);
  const b = frameUs(ef, fps);
  return others(track, skip).every((c) => c.start + c.dur <= a || c.start >= b);
}

/** The start frame nearest to `want` where `len` frames fit on the track. */
function nearestFree(track: Track, len: number, want: number, fps: number, skip?: ReadonlySet<string>): number {
  let best = -1;
  let gapStart = 0;
  const consider = (from: number, to: number) => {
    if (to - from < len) return;
    const at = Math.min(Math.max(want, from), to - len);
    if (best < 0 || Math.abs(at - want) < Math.abs(best - want)) best = at;
  };
  for (const c of others(track, skip)) {
    consider(gapStart, startF(c, fps));
    gapStart = Math.max(gapStart, endF(c, fps));
  }
  consider(gapStart, Number.MAX_SAFE_INTEGER);
  return best < 0 ? gapStart : best;
}

/** The first start at or after `from` where `len` frames fit. */
function firstFreeAfter(track: Track, len: number, from: number, fps: number): number {
  let at = from;
  for (const c of sorted(track.clips)) {
    if (endF(c, fps) <= at) continue;
    if (startF(c, fps) - at >= len) break;
    at = Math.max(at, endF(c, fps));
  }
  return at;
}

const trackEnd = (track: Track, fps: number) => track.clips.reduce((m, c) => Math.max(m, endF(c, fps)), 0);

/** Where a new track of a kind goes: pictures stack upwards (later = on top), text above them, sound at the end. */
function trackSlot(doc: ProjectDoc, kind: TrackKind): number {
  if (kind === "audio") return doc.tracks.length;
  let last = -1;
  doc.tracks.forEach((t, i) => {
    if (t.kind === "video" || (kind === "text" && t.kind === "text")) last = i;
  });
  return last + 1;
}

/* ------------------------------------------------------------------ adding */

export type Where = { /** The time to place it at (the playhead). Left out: at the end of the track. */ at?: number; /** The track to try first. */ trackId?: string; id?: string };
type Body = Omit<Clip, "id" | "start" | "dur">;

/** Puts a new clip on a track that holds it: the asked one first, then any with room at that time, else a new track. */
function insert(doc: ProjectDoc, body: Body, durUs: number, o: Where, taken: ReadonlySet<string> = new Set()): Result {
  const fps = doc.canvas.fps;
  if (clipCount(doc) >= MAX_CLIPS) return fail(`A project holds at most ${MAX_CLIPS} clips. Delete some first.`);
  const kind = trackKindFor(body.kind);
  const id = o.id ?? newId(doc, "c", taken);
  const asked = o.trackId ? findTrack(doc, o.trackId) : null;
  const pool = [...(asked && asked.kind === kind ? [asked] : []), ...doc.tracks.filter((t) => t.kind === kind && t.id !== asked?.id)].filter((t) => !t.locked);
  const len = Math.max(1, frameOf(durUs, fps));
  let track: Track | null = null;
  let sf = 0;
  if (o.at === undefined) {
    track = pool[0] ?? null;
    sf = track ? trackEnd(track, fps) : 0;
  } else {
    sf = Math.max(0, frameOf(o.at, fps));
    track = pool.find((t) => isFree(t, sf, Math.max(sf + len, minEnd(sf, fps)), fps)) ?? null;
  }
  const ef = Math.max(sf + len, minEnd(sf, fps));
  if (ef > MAX_F(fps)) return fail(TOO_LONG);
  const clip = place({ ...body, id, start: 0, dur: 0 } as Clip, sf, ef, fps);
  if (track) return done(withTrack(doc, { ...track, clips: [...track.clips, clip] }), [id]);
  if (doc.tracks.length >= MAX_TRACKS) return fail(`A project holds at most ${MAX_TRACKS} tracks, and none of them has room there. Move a clip or pick another time.`);
  const made: Track = { id: newId(doc, "t", new Set([id])), kind, clips: [clip] };
  const at = trackSlot(doc, kind);
  return done({ ...doc, tracks: [...doc.tracks.slice(0, at), made, ...doc.tracks.slice(at)] }, [id]);
}

export type FileRef = { id: string; kind: "video" | "image" | "audio"; /** Seconds. */ duration: number | null };

/**
 * A file from the library onto the timeline. A video goes on a video track with its own sound; `as: "audio"` places
 * only its sound on an audio track. A photo lasts PHOTO_US. With `at` it lands at that time on a track with room
 * there (a new track when none has); without, at the end of the first track of its kind.
 */
export function addFileClip(doc: ProjectDoc, file: FileRef, o: Where & { as?: "audio" } = {}): Result {
  const kind: ClipKind = o.as === "audio" || file.kind === "audio" ? "audio" : file.kind;
  if (kind === "image") return insert(doc, { kind, mediaId: file.id }, PHOTO_US, o);
  return insert(doc, { kind, mediaId: file.id, in: 0, speed: 1, volume: 1 }, fileUs({ kind: "video", duration: file.duration }), o);
}

export const TEXT_US = 3 * US;

export function addTextClip(doc: ProjectDoc, t: { text: string; style?: TextStyle; name?: string; transform?: Transform; dur?: number; captionOf?: string }, o: Where = {}): Result {
  if (!t.text.trim()) return fail("Type the words first.");
  const body: Body = { kind: "text", text: t.text };
  if (t.style) body.style = t.style;
  if (t.name) body.name = t.name.slice(0, NAME_MAX);
  if (t.transform) body.transform = t.transform;
  if (t.captionOf) body.captionOf = t.captionOf;
  return insert(doc, body, t.dur ?? TEXT_US, o);
}

export function addColorClip(doc: ProjectDoc, color: string, o: Where & { dur?: number } = {}): Result {
  return insert(doc, { kind: "color", color }, o.dur ?? PHOTO_US, o);
}

/**
 * R1579: several files at once, in the order given. With `at` the first lands there and each next one right where the
 * one before it ends, on the same track when it has room (so a pick from the media library plays in the order it was
 * picked); without, each goes to the end of the first track of its kind. One result, so the whole pick is one undo step.
 */
export function addFileClips(doc: ProjectDoc, files: readonly FileRef[], o: { at?: number; as?: "audio" } = {}): Result {
  if (!files.length) return fail("Pick a file first.");
  let out = doc;
  const made: string[] = [];
  let at = o.at;
  let trackId: string | undefined;
  for (const f of files) {
    const r = addFileClip(out, f, { at, as: o.as, trackId });
    if (!r.ok) return r;
    out = r.doc;
    made.push(...r.ids);
    // The next one tries the same track first, right after this one.
    const got = findClip(out, r.ids[0]!);
    if (got) trackId = got.track.id;
    if (at !== undefined && got) at = got.clip.start + got.clip.dur;
  }
  return done(out, made);
}

/**
 * R1579: a video's sound onto its own audio clip, under the video and exactly as long, playing the same part of the
 * file at the same speed with the same level, fades and clean-up. The video itself goes quiet, so nothing is heard
 * twice, and the sound can now be trimmed, moved or faded apart from the picture.
 */
export function extractAudio(doc: ProjectDoc, id: string): Result {
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const c = f.clip;
  if (c.kind !== "video" || !c.mediaId) return fail("Only a video has sound to take out.");
  if ((c.volume ?? 1) === 0) return fail("This video is already silent. Its sound may be on an audio track already.");
  const body: Body = { kind: "audio", mediaId: c.mediaId, in: c.in ?? 0, speed: c.speed ?? 1, volume: c.volume ?? 1 };
  if (c.fadeIn) body.fadeIn = c.fadeIn;
  if (c.fadeOut) body.fadeOut = c.fadeOut;
  if (c.enhance) body.enhance = true;
  const r = insert(doc, body, c.dur, { at: c.start });
  if (!r.ok) return r;
  const quiet = updateClip(r.doc, id, { volume: 0 });
  if (!quiet.ok) return quiet;
  return done(quiet.doc, r.ids);
}

/** R1580: how big an overlay starts, so it reads as laid over the picture and not in its place. */
export const OVERLAY_SCALE = 0.6;

/**
 * R1580: a video or a photo laid over the picture at `at`: on a video track above the first one that has room
 * there, else on a new track on top (named Overlay), a little smaller than the frame. One step.
 */
export function addOverlay(doc: ProjectDoc, file: FileRef, at: number): Result {
  if (file.kind === "audio") return fail("Pick a video or a photo to lay over the picture.");
  const fps = doc.canvas.fps;
  const videos = doc.tracks.filter((t) => t.kind === "video");
  const len = Math.max(1, frameOf(file.kind === "image" ? PHOTO_US : fileUs({ kind: "video", duration: file.duration }), fps));
  const sf = Math.max(0, frameOf(at, fps));
  const free = videos.length > 1 ? videos.slice(1).reverse().find((t) => !t.locked && isFree(t, sf, Math.max(sf + len, minEnd(sf, fps)), fps)) : undefined;
  let out = doc;
  let trackId = free?.id;
  if (!trackId) {
    const r = addTrack(doc, "video", { name: "Overlay" });
    if (!r.ok) return r;
    out = r.doc;
    trackId = r.ids[0]!;
  }
  const r = addFileClip(out, file, { at, trackId });
  if (!r.ok) return r;
  const id = r.ids[0]!;
  const s = updateClip(r.doc, id, { transform: { ...IDENTITY, scale: OVERLAY_SCALE } });
  return s.ok ? done(s.doc, [id]) : s;
}

/** R1580: how long a freeze frame holds, unless asked. */
export const FREEZE_US = 3 * US;

/**
 * R1580: one moment of a video held still. `imageId` is that frame, already in the library as a photo. The video is cut
 * at `atUs` (a frame inside it, or its start or its end), the clips after that moment on its track move right by
 * the hold, and the photo fills the room, framed the way the video is there (fit, crop, place, size, turn, opacity,
 * colour), so nothing jumps when the picture stops. Other tracks stay where they are.
 */
export function freezeFrame(doc: ProjectDoc, id: string, atUs: number, imageId: string, holdUs = FREEZE_US): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const c = f.clip;
  if (c.kind !== "video") return fail("Only a video can be frozen.");
  if (clipCount(doc) + 2 > MAX_CLIPS) return fail(`A project holds at most ${MAX_CLIPS} clips. Delete some first.`);
  const { sf, ef } = span(c, fps);
  let at = Math.min(Math.max(frameOf(atUs, fps), sf), ef);
  const hold = Math.max(1, frameOf(holdUs, fps));
  let out = doc;
  let track = f.track;
  if (at > sf && at < ef) {
    const r = splitOne(doc, f, frameUs(at, fps), new Set());
    if (r) {
      out = r.doc;
      track = findTrack(out, f.track.id)!;
    } else at = at - sf < ef - at ? sf : ef;
  }
  const from = frameUs(at, fps);
  const moved = track.clips.map((x) => {
    if (x.start < from) return x;
    const s = span(x, fps);
    return place(x, s.sf + hold, s.ef + hold, fps);
  });
  if (moved.some((x) => x.start + x.dur > MAX_DURATION_US)) return fail(TOO_LONG);
  const pose = c.keys?.length ? keyedAt(c, Math.min(c.dur, Math.max(0, from - c.start))) : null;
  const still: Clip = place({ id: newId(out, "c"), kind: "image", mediaId: imageId, start: 0, dur: 0 } as Clip, at, Math.max(at + hold, minEnd(at, fps)), fps);
  if (c.fit) still.fit = c.fit;
  if (c.crop) still.crop = c.crop;
  if (c.adjust) still.adjust = c.adjust;
  if (pose) {
    const t: Transform = { ...(c.transform ?? IDENTITY), x: pose.x, y: pose.y, scale: pose.scale, rotation: pose.rotation };
    if (!isIdentity(t)) still.transform = t;
    if (pose.opacity < 1) still.opacity = pose.opacity;
  } else {
    if (c.transform) still.transform = c.transform;
    if (c.opacity !== undefined) still.opacity = c.opacity;
  }
  // Frozen at the very start: the photo takes the video's place, and the way in that the video had.
  let clips = moved;
  if (at === sf && c.transition) {
    still.transition = c.transition;
    clips = moved.map((x) => (x.id === c.id ? omit(x, "transition") : x));
  }
  return done(withTrack(out, { ...track, clips: [...clips, still] }), [still.id]);
}

/**
 * R1580: another file in a clip's place. It keeps its start, its settings (fit, crop, place, colour, fades, the way
 * in, speed and sound) and its length when the new file is long enough; when it is not, the clip ends with the file.
 * A video that started past the new file's end plays it from the start. A video swapped for a photo becomes a photo
 * (no speed, no sound), and a photo swapped for a video plays it from the start at normal speed.
 */
export function replaceMedia(doc: ProjectDoc, id: string, file: FileRef, src?: SourceUs): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const c = f.clip;
  if (c.kind !== "video" && c.kind !== "image") return fail("Only a video or a photo can be replaced.");
  if (file.kind === "audio") return fail("Pick a video or a photo.");
  if (file.id === c.mediaId) return fail("That is the file this clip already shows.");
  let next: Clip = { ...c, kind: file.kind, mediaId: file.id };
  if (file.kind === "image") {
    for (const k of ["in", "speed", "volume", "enhance"] as const) next = omit(next, k);
    return done(swap(doc, f, next), [id]);
  }
  const speed = c.kind === "video" ? (c.speed ?? 1) : 1;
  let from = c.kind === "video" ? (c.in ?? 0) : 0;
  const len = file.duration && file.duration > 0 ? Math.round(file.duration * US) : (src?.(file.id) ?? null);
  if (len && from >= len - MIN_CLIP_US * speed) from = 0;
  next = { ...next, in: from, speed, volume: c.kind === "video" ? (c.volume ?? 1) : 1 };
  if (len && len > 0) {
    const { sf, ef } = span(c, fps);
    const room = Math.floor(((frameUs(sf, fps) + (len - from) / speed) * fps) / US + 1e-6);
    if (room < ef) {
      next = place(next, sf, Math.max(room, minEnd(sf, fps)), fps);
      next = setKeys(next, cutKeys(c, 0, next.dur));
    }
  }
  return done(swap(doc, f, next), [id]);
}

/* ------------------------------------------------------------------ moving */

/** One clip to a new start, on its own track or another that holds its kind. It lands in the free spot nearest to where it was dropped. */
export function moveClip(doc: ProjectDoc, id: string, to: { start: number; trackId?: string }): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  const target = to.trackId && to.trackId !== f.track.id ? findTrack(doc, to.trackId) : f.track;
  if (!target) return fail(NO_TRACK);
  if (f.track.locked || target.locked) return fail(LOCKED);
  if (!TRACK_HOLDS[target.kind].includes(f.clip.kind)) return fail(`${an(target.kind, true)} track can't hold ${an(f.clip.kind)} clip.`);
  const { sf, ef } = span(f.clip, fps);
  const len = Math.max(1, ef - sf);
  const skip = new Set([id]);
  const at = nearestFree(target, len, Math.max(0, frameOf(to.start, fps)), fps, skip);
  const end = Math.max(at + len, minEnd(at, fps));
  if (end > MAX_F(fps)) return fail(TOO_LONG);
  if (!isFree(target, at, end, fps, skip)) return fail("There is no room for it there.");
  const moved = place(f.clip, at, end, fps);
  if (target.id === f.track.id) return done(withTrack(doc, { ...target, clips: target.clips.map((c) => (c.id === id ? moved : c)) }), [id]);
  const out = withTrack(withTrack(doc, { ...f.track, clips: f.track.clips.filter((c) => c.id !== id) }), { ...target, clips: [...target.clips, moved] });
  return done(out, [id]);
}

/** Several clips by the same amount, each on its own track. Refused when one of them would land on a clip that stays. */
export function shiftClips(doc: ProjectDoc, ids: readonly string[], deltaUs: number): Result {
  const fps = doc.canvas.fps;
  const set = new Set(ids);
  const picked = doc.tracks.flatMap((t) => t.clips.filter((c) => set.has(c.id)).map((c) => ({ t, c })));
  if (!picked.length) return fail(NOT_FOUND);
  if (picked.some((p) => p.t.locked)) return fail(LOCKED);
  const first = Math.min(...picked.map((p) => span(p.c, fps).sf));
  const d = Math.max(Math.round((deltaUs * fps) / US), -first);
  if (d === 0) return done(doc, [...ids]);
  let out = doc;
  for (const track of doc.tracks) {
    if (!track.clips.some((c) => set.has(c.id))) continue;
    const clips = track.clips.map((c) => {
      if (!set.has(c.id)) return c;
      const s = span(c, fps);
      return place(c, s.sf + d, Math.max(s.ef + d, minEnd(s.sf + d, fps)), fps);
    });
    if (clips.some((c) => c.start + c.dur > MAX_DURATION_US)) return fail(TOO_LONG);
    out = withTrack(out, { ...track, clips });
  }
  const r = done(out, [...ids]);
  return r.ok ? r : fail("There is a clip in the way.");
}

/* ------------------------------------------------------------------ keyframes through a cut */

const keyOf = (t: number, v: Keyed, ease?: Ease): Key => ({ t, x: v.x, y: v.y, scale: v.scale, rotation: v.rotation, opacity: v.opacity, ...(ease ? { ease } : {}) });

/**
 * A clip's keyframes when the clip now shows [from, to] of its old self (times since the old start). Keys inside
 * move with the cut; where the cut falls between two keys a key is added on the edge, so the motion that is left
 * looks the same.
 */
function cutKeys(c: Clip, from: number, to: number): Key[] | undefined {
  const keys = c.keys;
  if (!keys?.length) return undefined;
  const inside = keys.filter((k) => k.t >= from && k.t <= to).map((k) => ({ ...k, t: k.t - from }));
  const before = keys.some((k) => k.t < from);
  const after = keys.some((k) => k.t > to);
  if (before && !inside.some((k) => k.t === 0)) inside.unshift(keyOf(0, keyedAt(c, from)));
  if (after && !inside.some((k) => k.t === to - from)) {
    const next = keys.find((k) => k.t > to);
    inside.push(keyOf(to - from, keyedAt(c, to), next?.ease));
  }
  return inside.length ? inside.slice(0, KEYS_MAX) : undefined;
}

const setKeys = (c: Clip, keys: Key[] | undefined): Clip => (keys?.length ? { ...c, keys } : omit(c, "keys"));
const hasSource = (c: Clip) => c.kind === "video" || c.kind === "audio";
const swap = (doc: ProjectDoc, f: Found, next: Clip) => withTrack(doc, { ...f.track, clips: f.track.clips.map((x) => (x.id === f.clip.id ? next : x)) });

/* ------------------------------------------------------------------ trimming */

/**
 * Drags a clip's left edge to `startUs`; its end stays. A video or sound shows later (or earlier) in its file, never
 * before the file's first frame. It stops at the clip before it and one clip-length short of its own end.
 */
export function trimStart(doc: ProjectDoc, id: string, startUs: number): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const c = f.clip;
  const { sf, ef } = span(c, fps);
  const speed = c.speed ?? 1;
  let low = f.track.clips.filter((x) => x.id !== id && x.start + x.dur <= c.start).reduce((m, x) => Math.max(m, endF(x, fps)), 0);
  if (hasSource(c)) low = Math.max(low, Math.ceil(((c.start - (c.in ?? 0) / speed) * fps) / US - 1e-6));
  const nf = Math.min(Math.max(frameOf(startUs, fps), low), maxStart(ef, fps));
  if (nf === sf && c.start === frameUs(sf, fps)) return done(doc, [id]);
  let out = place(c, nf, ef, fps);
  const delta = out.start - c.start;
  if (hasSource(c)) out = { ...out, in: Math.max(0, Math.round((c.in ?? 0) + delta * speed)) };
  out = setKeys(out, delta >= 0 ? cutKeys(c, delta, c.dur) : c.keys?.map((k) => ({ ...k, t: k.t - delta })));
  return done(swap(doc, f, out), [id]);
}

/**
 * Drags a clip's right edge to `endUs`; its start stays. A video or sound can't run past the end of its file (when
 * `src` knows its length); a photo, text or colour can be any length. It stops at the next clip.
 */
export function trimEnd(doc: ProjectDoc, id: string, endUs: number, src?: SourceUs): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const c = f.clip;
  const { sf, ef } = span(c, fps);
  const speed = c.speed ?? 1;
  let high = f.track.clips.filter((x) => x.id !== id && x.start >= c.start + c.dur).reduce((m, x) => Math.min(m, startF(x, fps)), MAX_F(fps));
  const len = hasSource(c) && c.mediaId ? src?.(c.mediaId) : null;
  if (len && len > 0) high = Math.min(high, Math.floor(((frameUs(sf, fps) + (len - (c.in ?? 0)) / speed) * fps) / US + 1e-6));
  const nf = Math.max(Math.min(frameOf(endUs, fps), high), minEnd(sf, fps));
  if (nf === ef && c.start === frameUs(sf, fps) && c.start + c.dur === frameUs(ef, fps)) return done(doc, [id]);
  let out = place(c, sf, nf, fps);
  out = setKeys(out, cutKeys(c, 0, out.dur));
  return done(swap(doc, f, out), [id]);
}

/* ------------------------------------------------------------------ splitting */

function splitOne(doc: ProjectDoc, f: Found, atUs: number, taken: ReadonlySet<string>): { doc: ProjectDoc; id: string } | null {
  const fps = doc.canvas.fps;
  const c = f.clip;
  const { sf, ef } = span(c, fps);
  const at = frameOf(atUs, fps);
  if (at < minEnd(sf, fps) || minEnd(at, fps) > ef) return null;
  const speed = c.speed ?? 1;
  let left = place(c, sf, at, fps);
  let right = place({ ...c, id: newId(doc, "c", taken) }, at, ef, fps);
  const cut = left.dur;
  left = setKeys(omit(left, "fadeOut"), cutKeys(c, 0, cut));
  right = setKeys(omit(omit(right, "fadeIn"), "transition"), cutKeys(c, cut, c.dur));
  if (hasSource(c)) right = { ...right, in: Math.round((c.in ?? 0) + cut * speed) };
  const clips = f.track.clips.flatMap((x) => (x.id === c.id ? [left, right] : [x]));
  return { doc: withTrack(doc, { ...f.track, clips }), id: right.id };
}

/** Cuts one clip in two at a time inside it. The second half is a new clip; fades stay on the outer ends. */
export function splitClip(doc: ProjectDoc, id: string, atUs: number): Result {
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const r = splitOne(doc, f, atUs, new Set());
  return r ? done(r.doc, [r.id]) : fail("Move the playhead inside the clip to split it.");
}

/** Split at the playhead: the given clips when any of them is under it, else every clip under it on an unlocked track. */
export function splitAt(doc: ProjectDoc, atUs: number, ids: readonly string[] = []): Result {
  const under = clipsAt(doc, atUs);
  const chosen = under.filter((c) => ids.includes(c.id));
  const targets = chosen.length ? chosen : under;
  let out = doc;
  const made: string[] = [];
  let locked = false;
  for (const c of targets) {
    const f = findClip(out, c.id);
    if (!f) continue;
    if (f.track.locked) {
      locked = true;
      continue;
    }
    const r = splitOne(out, f, atUs, new Set(made));
    if (r) {
      out = r.doc;
      made.push(r.id);
    }
  }
  if (!made.length) return fail(locked ? LOCKED : "Nothing to split here. Move the playhead inside a clip.");
  return done(out, made);
}

/* ------------------------------------------------------------------ deleting, duplicating, pasting */

/** Removes clips. With `ripple` the clips after each one on its track move left to close the gap it leaves. */
export function deleteClips(doc: ProjectDoc, ids: readonly string[], o: { ripple?: boolean } = {}): Result {
  const fps = doc.canvas.fps;
  const set = new Set(ids);
  const hit = doc.tracks.filter((t) => t.clips.some((c) => set.has(c.id)));
  if (!hit.length) return fail(NOT_FOUND);
  if (hit.some((t) => t.locked)) return fail(LOCKED);
  let out = doc;
  for (const track of hit) {
    const gone = sorted(track.clips.filter((c) => set.has(c.id)));
    let kept = track.clips.filter((c) => !set.has(c.id));
    if (o.ripple) {
      kept = kept.map((c) => {
        const shift = gone.filter((g) => g.start + g.dur <= c.start).reduce((n, g) => n + (span(g, fps).ef - span(g, fps).sf), 0);
        if (!shift) return c;
        const s = span(c, fps);
        return place(c, s.sf - shift, s.ef - shift, fps);
      });
    }
    out = withTrack(out, { ...track, clips: kept });
  }
  return done(out, []);
}

/** A copy of each clip right after it on the same track (in the first gap that holds it). */
export function duplicateClips(doc: ProjectDoc, ids: readonly string[]): Result {
  const fps = doc.canvas.fps;
  const set = new Set(ids);
  const picked = sorted(allClips(doc).filter((c) => set.has(c.id)));
  if (!picked.length) return fail(NOT_FOUND);
  if (clipCount(doc) + picked.length > MAX_CLIPS) return fail(`A project holds at most ${MAX_CLIPS} clips. Delete some first.`);
  let out = doc;
  const made: string[] = [];
  for (const c of picked) {
    const f = findClip(out, c.id)!;
    if (f.track.locked) return fail(LOCKED);
    const { sf, ef } = span(c, fps);
    const at = firstFreeAfter(f.track, ef - sf, ef, fps);
    if (at + (ef - sf) > MAX_F(fps)) return fail(TOO_LONG);
    const copy = place({ ...omit(c, "transition"), id: newId(out, "c", new Set(made)) }, at, Math.max(at + (ef - sf), minEnd(at, fps)), fps);
    made.push(copy.id);
    out = withTrack(out, { ...f.track, clips: [...f.track.clips, copy] });
  }
  return done(out, made);
}

/**
 * Copied clips back onto the timeline with the earliest one at `atUs` and the rest as far after it as they were.
 * Each goes to the track it was copied from when that still has room there (`tracks` names them, in the same order
 * as `clips`), else to another track of its kind, else to a new one.
 */
export function pasteClips(doc: ProjectDoc, clips: readonly Clip[], atUs: number, tracks: readonly (string | undefined)[] = []): Result {
  if (!clips.length) return fail("Nothing copied yet.");
  const first = Math.min(...clips.map((c) => c.start));
  let out = doc;
  const made: string[] = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i]!;
    const body: Record<string, unknown> = { ...c };
    for (const k of ["id", "start", "dur", "transition"]) delete body[k];
    const r = insert(out, body as Body, c.dur, { at: atUs + (c.start - first), trackId: tracks[i] }, new Set(made));
    if (!r.ok) return r;
    out = r.doc;
    made.push(...r.ids);
  }
  return done(out, made);
}

/* ------------------------------------------------------------------ speed */

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 16;

/**
 * A new speed for a video or sound. The same part of the file plays, so the clip gets shorter or longer; when it
 * grows into the next clip, the clips after it on the track move right to make room. Keyframes keep their place in
 * the picture (their times stretch with the clip).
 */
export function setSpeed(doc: ProjectDoc, id: string, speed: number): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const c = f.clip;
  if (!hasSource(c)) return fail("Only videos and sounds have a speed.");
  if (!Number.isFinite(speed)) return fail("Type a speed between 0.1 and 16.");
  const next = Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(speed * 100) / 100));
  const old = c.speed ?? 1;
  if (next === old) return done(doc, [id]);
  const { sf } = span(c, fps);
  const ef = Math.max(frameOf(frameUs(sf, fps) + (c.dur * old) / next, fps), minEnd(sf, fps));
  if (ef > MAX_F(fps)) return fail(TOO_LONG);
  let out = place({ ...c, speed: next }, sf, ef, fps);
  const k = out.dur / c.dur;
  const dur = out.dur;
  if (c.keys?.length) out = { ...out, keys: c.keys.map((key) => ({ ...key, t: Math.min(dur, Math.round(key.t * k)) })) };
  const after = sorted(f.track.clips.filter((x) => x.id !== id && x.start >= c.start + c.dur));
  const push = after.length ? ef - startF(after[0]!, fps) : 0;
  const clips = f.track.clips.map((x) => {
    if (x.id === id) return out;
    if (push <= 0 || x.start < c.start + c.dur) return x;
    const s = span(x, fps);
    return place(x, s.sf + push, s.ef + push, fps);
  });
  if (clips.some((x) => x.start + x.dur > MAX_DURATION_US)) return fail(TOO_LONG);
  return done(withTrack(doc, { ...f.track, clips }), [id]);
}

/* ------------------------------------------------------------------ a clip's look */

/** What the inspector may change on a clip. `null` takes a setting off. Times, speed and the file have their own functions. */
export type ClipPatch = {
  name?: string | null;
  volume?: number | null;
  fit?: Clip["fit"] | null;
  transform?: Transform | null;
  crop?: Clip["crop"] | null;
  opacity?: number | null;
  adjust?: Adjust | null;
  fadeIn?: number | null;
  fadeOut?: number | null;
  text?: string;
  style?: TextStyle | null;
  enhance?: boolean | null;
  color?: string;
};

const isIdentity = (t: Transform) => t.x === IDENTITY.x && t.y === IDENTITY.y && t.scale === IDENTITY.scale && t.rotation === IDENTITY.rotation && !t.flipH && !t.flipV;

function cleanAdjust(a: Adjust): Adjust | null {
  const out: Adjust = {};
  if (a.brightness) out.brightness = a.brightness;
  if (a.contrast !== undefined && a.contrast !== 1) out.contrast = a.contrast;
  if (a.saturation !== undefined && a.saturation !== 1) out.saturation = a.saturation;
  if (a.hue) out.hue = a.hue;
  if (a.warmth) out.warmth = a.warmth;
  if (a.blur) out.blur = a.blur;
  if (a.vignette) out.vignette = a.vignette;
  return Object.keys(out).length ? out : null;
}

export function updateClip(doc: ProjectDoc, id: string, patch: ClipPatch): Result {
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const c: Record<string, unknown> = { ...f.clip };
  const put = (key: string, v: unknown, off: boolean) => {
    if (off) delete c[key];
    else c[key] = v;
  };
  if ("name" in patch) put("name", patch.name?.slice(0, NAME_MAX), !patch.name?.trim());
  if ("volume" in patch) put("volume", patch.volume, patch.volume == null);
  if ("fit" in patch) put("fit", patch.fit, !patch.fit || patch.fit === "contain");
  if ("transform" in patch) {
    const t = patch.transform;
    const flat: Transform | null = t ? { x: t.x, y: t.y, scale: t.scale, rotation: t.rotation, ...(t.flipH ? { flipH: true } : {}), ...(t.flipV ? { flipV: true } : {}) } : null;
    put("transform", flat, !flat || isIdentity(flat));
  }
  if ("crop" in patch) put("crop", patch.crop, !patch.crop || (!patch.crop.l && !patch.crop.t && !patch.crop.r && !patch.crop.b));
  if ("opacity" in patch) put("opacity", patch.opacity, patch.opacity == null || patch.opacity === 1);
  if ("adjust" in patch) {
    const a = patch.adjust ? cleanAdjust(patch.adjust) : null;
    put("adjust", a, !a);
  }
  if ("fadeIn" in patch) put("fadeIn", Math.round(patch.fadeIn ?? 0), !patch.fadeIn);
  if ("fadeOut" in patch) put("fadeOut", Math.round(patch.fadeOut ?? 0), !patch.fadeOut);
  if (patch.text !== undefined) c.text = patch.text;
  if ("style" in patch) put("style", patch.style, !patch.style);
  if ("enhance" in patch) put("enhance", true, !patch.enhance);
  if (patch.color !== undefined) c.color = patch.color;
  return done(swap(doc, f, c as Clip), [id]);
}

/* ------------------------------------------------------------------ transitions */

/** The longest transition into a clip: no longer than it, than the clip before it, or TRANSITION_MAX_US. 0 = none can go here. */
export function transitionRoom(doc: ProjectDoc, id: string): number {
  const f = findClip(doc, id);
  if (!f || !VISUAL.includes(f.clip.kind)) return 0;
  const prev = clipBefore(f.track, f.clip);
  if (!prev) return 0;
  const max = Math.min(TRANSITION_MAX_US, prev.dur, f.clip.dur);
  return max >= MIN_CLIP_US ? max : 0;
}

/** Sets (or with null removes) the transition into a clip. Only between two clips that touch on one track. */
export function setTransition(doc: ProjectDoc, id: string, t: Transition | null): Result {
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  if (!t) return done(swap(doc, f, omit(f.clip, "transition")), [id]);
  if (!VISUAL.includes(f.clip.kind)) return fail("Transitions are for pictures. Use fades on a sound.");
  const room = transitionRoom(doc, id);
  if (!room) return fail("A transition needs a clip right before this one on the same track. Move the two clips together first.");
  return done(swap(doc, f, { ...f.clip, transition: { kind: t.kind, dur: Math.round(Math.min(room, Math.max(MIN_CLIP_US, t.dur))) } }), [id]);
}

/* ------------------------------------------------------------------ keyframes */

/** Half a frame: two moments closer than this are the same frame. */
const near = (fps: number) => Math.floor(US / fps / 2);

/** The keyframe at a time (since the clip's start), within half a frame; -1 when there is none there. */
export function keyIndexAt(clip: Pick<Clip, "keys">, t: number, fps: number): number {
  const keys = clip.keys ?? [];
  const gap = near(fps);
  let best = -1;
  for (let i = 0; i < keys.length; i++) {
    const d = Math.abs(keys[i]!.t - t);
    if (d <= gap && (best < 0 || d < Math.abs(keys[best]!.t - t))) best = i;
  }
  return best;
}

/** A time since the clip's start, moved onto the project's frame grid and kept inside the clip. */
function keyTime(c: Clip, t: number, fps: number): number {
  const on = toFrame(c.start + Math.max(0, t), fps) - c.start;
  return Math.min(c.dur, Math.max(0, on));
}

export type KeyPatch = Partial<Keyed> & { ease?: Ease | null };

/**
 * Sets a keyframe at `t` (since the clip's start). Where one already sits, the given values replace its own; where
 * none does, a new one is made holding what the clip shows at that moment, then the given values on top.
 */
export function setKey(doc: ProjectDoc, id: string, t: number, patch: KeyPatch = {}): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  if (!VISUAL.includes(f.clip.kind)) return fail("Keyframes move a picture. A sound has fades and volume instead.");
  const at = keyTime(f.clip, t, fps);
  const keys = [...(f.clip.keys ?? [])];
  const i = keyIndexAt(f.clip, at, fps);
  const { ease: e, ...values } = patch;
  if (i >= 0) {
    const next: Key = { ...keys[i]!, ...values };
    if (e === null || e === "linear") delete next.ease;
    else if (e) next.ease = e;
    keys[i] = next;
  } else {
    if (keys.length >= KEYS_MAX) return fail(`A clip holds at most ${KEYS_MAX} keyframes. Delete one first.`);
    const made = keyOf(at, { ...keyedAt(f.clip, at), ...values }, e && e !== "linear" ? e : undefined);
    keys.push(made);
    keys.sort((a, b) => a.t - b.t);
  }
  return done(swap(doc, f, { ...f.clip, keys }), [id]);
}

/** Moves a keyframe in time. It stays between its neighbours: two keyframes never share a frame. */
export function moveKey(doc: ProjectDoc, id: string, index: number, t: number): Result {
  const fps = doc.canvas.fps;
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const keys = f.clip.keys ?? [];
  const k = keys[index];
  if (!k) return fail("That keyframe is no longer there.");
  const at = keyTime(f.clip, t, fps);
  const lo = index > 0 ? keys[index - 1]!.t : -1;
  const hi = index < keys.length - 1 ? keys[index + 1]!.t : Number.MAX_SAFE_INTEGER;
  if (at <= lo || at >= hi) return fail("There is already a keyframe there.");
  return done(swap(doc, f, { ...f.clip, keys: keys.map((x, i) => (i === index ? { ...x, t: at } : x)) }), [id]);
}

/** Removes one keyframe, or with no index every keyframe of the clip. */
export function deleteKey(doc: ProjectDoc, id: string, index?: number): Result {
  const f = findClip(doc, id);
  if (!f) return fail(NOT_FOUND);
  if (f.track.locked) return fail(LOCKED);
  const keys = f.clip.keys ?? [];
  if (index !== undefined && !keys[index]) return fail("That keyframe is no longer there.");
  return done(swap(doc, f, setKeys(f.clip, index === undefined ? undefined : keys.filter((_, i) => i !== index))), [id]);
}

/* ------------------------------------------------------------------ tracks */

/** A new empty track. Pictures stack upwards, text goes above them, sound at the end. `ids` holds the new track's id. */
export function addTrack(doc: ProjectDoc, kind: TrackKind, o: { name?: string } = {}): Result {
  if (doc.tracks.length >= MAX_TRACKS) return fail(`A project holds at most ${MAX_TRACKS} tracks. Delete one first.`);
  const made: Track = { id: newId(doc, "t"), kind, clips: [] };
  if (o.name?.trim()) made.name = o.name.trim().slice(0, NAME_MAX);
  const at = trackSlot(doc, kind);
  return done({ ...doc, tracks: [...doc.tracks.slice(0, at), made, ...doc.tracks.slice(at)] }, [made.id]);
}

/** Deletes a track and every clip on it. The last track stays, and a locked track is unlocked first. */
export function removeTrack(doc: ProjectDoc, id: string): Result {
  const t = findTrack(doc, id);
  if (!t) return fail(NO_TRACK);
  if (t.locked) return fail("That track is locked. Unlock it to delete it.");
  if (doc.tracks.length <= 1) return fail("A project keeps at least one track. Delete its clips instead.");
  return done({ ...doc, tracks: doc.tracks.filter((x) => x.id !== id) }, []);
}

/** A track to another place in the stack (0 = the bottom: later tracks draw on top). */
export function moveTrack(doc: ProjectDoc, id: string, toIndex: number): Result {
  const from = doc.tracks.findIndex((t) => t.id === id);
  if (from < 0) return fail(NO_TRACK);
  const to = Math.min(doc.tracks.length - 1, Math.max(0, Math.round(toIndex)));
  if (to === from) return done(doc, [id]);
  const tracks = [...doc.tracks];
  const [t] = tracks.splice(from, 1);
  tracks.splice(to, 0, t!);
  return done({ ...doc, tracks }, [id]);
}

export type TrackPatch = { name?: string | null; muted?: boolean; hidden?: boolean; locked?: boolean; volume?: number | null };

/** A track's own switches: name, mute, hide, lock, level. These work on a locked track too (a lock guards the clips). */
export function setTrack(doc: ProjectDoc, id: string, patch: TrackPatch): Result {
  const t = findTrack(doc, id);
  if (!t) return fail(NO_TRACK);
  const next: Record<string, unknown> = { ...t };
  const flag = (key: "muted" | "hidden" | "locked") => {
    if (!(key in patch)) return;
    if (patch[key]) next[key] = true;
    else delete next[key];
  };
  flag("muted");
  flag("hidden");
  flag("locked");
  if ("name" in patch) {
    const name = patch.name?.trim().slice(0, NAME_MAX);
    if (name) next.name = name;
    else delete next.name;
  }
  if ("volume" in patch) {
    if (patch.volume == null || patch.volume === 1) delete next.volume;
    else next.volume = Math.min(2, Math.max(0, patch.volume));
  }
  return done({ ...doc, tracks: doc.tracks.map((x) => (x.id === id ? (next as Track) : x)) }, [id]);
}

export const renameTrack = (doc: ProjectDoc, id: string, name: string) => setTrack(doc, id, { name });

/* ------------------------------------------------------------------ markers */

/** Puts a marker on the ruler at a time, or takes away the one already on that frame. */
export function toggleMarker(doc: ProjectDoc, t: number): Result {
  const fps = doc.canvas.fps;
  const at = Math.min(MAX_DURATION_US, toFrame(Math.max(0, t), fps));
  const have = doc.markers ?? [];
  const gap = near(fps);
  const kept = have.filter((m) => Math.abs(m - at) > gap);
  if (kept.length < have.length) return done(kept.length ? { ...doc, markers: kept } : omit(doc, "markers"), []);
  if (have.length >= MARKERS_MAX) return fail(`A project holds at most ${MARKERS_MAX} markers. Take one away first.`);
  return done({ ...doc, markers: [...have, at].sort((a, b) => a - b) }, []);
}

/* ------------------------------------------------------------------ the whole project */

/**
 * The same project with every cut on the frame grid. Projects made before the Editor had a timeline placed a file at
 * its exact length, between two frames; this rounds each edge to the nearest frame, keeps clips that touched touching
 * and never lets two overlap. A project already on the grid comes back as the same object.
 */
export function snapDoc(doc: ProjectDoc): ProjectDoc {
  const fps = doc.canvas.fps;
  let changed = false;
  const tracks = doc.tracks.map((track) => {
    let free = 0;
    let moved = false;
    const clips = sorted(track.clips).map((c) => {
      const sf = Math.max(free, frameOf(c.start, fps));
      const ef = Math.max(frameOf(c.start + c.dur, fps), minEnd(sf, fps));
      free = ef;
      const next = place(c, sf, ef, fps);
      if (next.start === c.start && next.dur === c.dur) return c;
      moved = true;
      return next;
    });
    if (!moved) return track;
    changed = true;
    return tidyTrack({ ...track, clips });
  });
  const marks = doc.markers ? [...new Set(doc.markers.map((m) => toFrame(m, fps)))].sort((a, b) => a - b) : undefined;
  const marksMoved = !!marks && (marks.length !== doc.markers!.length || marks.some((m, i) => m !== doc.markers![i]));
  if (!changed && !marksMoved) return doc;
  const out: ProjectDoc = { ...doc, tracks, ...(marks ? { markers: marks } : {}) };
  return parseDoc(out).ok ? out : doc;
}

/**
 * Another shape or frame rate for the whole project. Clips keep their times (moved onto the new frame grid when the
 * rate changes) and their place on the canvas as a share of it, so a title in the lower third stays in the lower third.
 */
export function setCanvas(doc: ProjectDoc, aspect: Aspect, fps: Fps = doc.canvas.fps): Result {
  if (aspect === doc.canvas.aspect && fps === doc.canvas.fps) return done(doc, []);
  let out = withCanvas(doc, aspect, fps);
  const kx = out.canvas.width / doc.canvas.width;
  const ky = out.canvas.height / doc.canvas.height;
  if (kx !== 1 || ky !== 1) {
    const lim = (n: number) => Math.min(20000, Math.max(-20000, Math.round(n * 100) / 100));
    out = {
      ...out,
      tracks: out.tracks.map((t) => ({
        ...t,
        clips: t.clips.map((c) => {
          if (!c.transform && !c.keys) return c;
          const next = { ...c };
          if (c.transform) next.transform = { ...c.transform, x: lim(c.transform.x * kx), y: lim(c.transform.y * ky) };
          if (c.keys) next.keys = c.keys.map((k) => ({ ...k, ...(k.x !== undefined ? { x: lim(k.x * kx) } : {}), ...(k.y !== undefined ? { y: lim(k.y * ky) } : {}) }));
          return next;
        }),
      })),
    };
  }
  return done(snapDoc(out), []);
}

/* ------------------------------------------------------------------ snapping */

/**
 * The times a dragged edge can stick to: the start of the timeline, every clip's start and end (leaving out the
 * clips being dragged), the markers and the playhead. In time order, each once.
 */
export function snapTargets(doc: ProjectDoc, o: { skip?: ReadonlySet<string>; playhead?: number } = {}): number[] {
  const set = new Set<number>([0]);
  for (const t of doc.tracks) {
    for (const c of t.clips) {
      if (o.skip?.has(c.id)) continue;
      set.add(c.start);
      set.add(c.start + c.dur);
    }
  }
  for (const m of doc.markers ?? []) set.add(m);
  if (o.playhead !== undefined) set.add(Math.max(0, Math.round(o.playhead)));
  return [...set].sort((a, b) => a - b);
}

export type Snap = { /** The time to use. */ t: number; /** The target it stuck to, or null when it is free. */ hit: number | null };

/** A time, pulled onto the nearest target when one is within the threshold. */
export function snapTime(t: number, targets: readonly number[], thresholdUs: number): Snap {
  let hit: number | null = null;
  let gap = thresholdUs;
  for (const x of targets) {
    const d = Math.abs(x - t);
    if (d <= gap && (hit === null || d < gap)) {
      hit = x;
      gap = d;
    }
  }
  return hit === null ? { t, hit: null } : { t: hit, hit };
}

/** A whole clip being dragged: whichever of its two edges is nearer to a target sticks, and the start comes back. */
export function snapSpan(start: number, dur: number, targets: readonly number[], thresholdUs: number): Snap {
  const a = snapTime(start, targets, thresholdUs);
  const b = snapTime(start + dur, targets, thresholdUs);
  const da = a.hit === null ? Infinity : Math.abs(a.t - start);
  const db = b.hit === null ? Infinity : Math.abs(b.t - (start + dur));
  if (da === Infinity && db === Infinity) return { t: start, hit: null };
  return da <= db ? { t: a.t, hit: a.hit } : { t: Math.max(0, b.t - dur), hit: b.hit };
}
