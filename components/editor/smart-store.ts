"use client";
import { useEffect, useSyncExternalStore } from "react";
import { api } from "@/lib/client/api";
import type { BrandView } from "@/lib/editor/brand";
import type { Clip, Track } from "@/lib/editor/doc-core";
import type { Range } from "@/lib/editor/media-assist-core";

/**
 * R1567: what the smart tools are doing, kept outside their panels. A caption run goes on while another tab of the
 * left panel is open (the panel is unmounted then) and shows its progress again when the tab comes back; the quiet
 * parts a scan found are drawn on the timeline as well as listed in the panel.
 */

/** The quiet parts found in one clip, each kept or left out by its tick. `at` is where the clip was when it was scanned. */
export type Cuts = { projectId: string; clipId: string; at: { start: number; dur: number }; ranges: (Range & { on: boolean })[] };
/** A caption run in flight. */
export type CaptionRun = { projectId: string; done: number; total: number; stop: () => void };

/** The studio's brand kit: undefined until it was asked for, null when it couldn't be loaded. */
type State = { cuts: Cuts | null; run: CaptionRun | null; brand: BrandView | null | undefined };
let state: State = { cuts: null, run: null, brand: undefined };
const EMPTY: State = { cuts: null, run: null, brand: undefined };
const subs = new Set<() => void>();
/** Asked for the brand kit already; and which visit to the Editor this is (an answer for an earlier visit is dropped). */
let asked = false;
let epoch = 0;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

export const smart = {
  get: () => state,
  setCuts: (cuts: Cuts | null) => set({ cuts }),
  setRun: (run: CaptionRun | null) => set({ run }),
  setBrand: (brand: BrandView | null) => set({ brand }),
  /** Counts the visits to the Editor: what a panel keeps between tabs is kept for one visit only. */
  epoch: () => epoch,
  /**
   * Leaving the Editor: ends what is in flight for the project, forgets what was found in it, and forgets the brand
   * kit, so the next visit (maybe in another studio) reads its own.
   */
  reset(projectId: string) {
    if (state.run?.projectId === projectId) state.run.stop();
    asked = false;
    epoch++;
    set({ run: state.run?.projectId === projectId ? null : state.run, cuts: state.cuts?.projectId === projectId ? null : state.cuts, brand: undefined });
  },
};

export function useCuts(projectId: string): Cuts | null {
  const cuts = useSyncExternalStore(subscribe, () => state.cuts, () => EMPTY.cuts);
  return cuts?.projectId === projectId ? cuts : null;
}

export function useCaptionRun(projectId: string): CaptionRun | null {
  const run = useSyncExternalStore(subscribe, () => state.run, () => EMPTY.run);
  return run?.projectId === projectId ? run : null;
}

/** True while the clip is still where it was scanned: a moved, trimmed or cut clip makes the found parts stale. */
export const cutsFit = (cuts: Cuts | null, clip: Pick<Clip, "id" | "start" | "dur"> | null | undefined): cuts is Cuts => !!cuts && !!clip && cuts.clipId === clip.id && cuts.at.start === clip.start && cuts.at.dur === clip.dur;

/**
 * For the timeline: the ticked quiet parts to draw on a track (none when its clip moved since the scan). The
 * timeline lives exactly as long as the Editor screen, so leaving the screen also ends that project's runs here.
 */
export function useCutMarks(projectId: string): (track: Track) => Range[] {
  const cuts = useCuts(projectId);
  useEffect(() => () => smart.reset(projectId), [projectId]);
  return (track) => (cuts && cutsFit(cuts, track.clips.find((c) => c.id === cuts.clipId)) ? cuts.ranges.filter((r) => r.on) : []);
}

/** The studio's brand kit, loaded once per visit to the Editor and kept in step with what the brand panel saves. */
export function useBrand(): BrandView | null | undefined {
  const brand = useSyncExternalStore(subscribe, () => state.brand, () => EMPTY.brand);
  useEffect(() => {
    if (brand !== undefined || asked) return;
    asked = true;
    const visit = epoch;
    api<{ brand: BrandView }>("/api/editor/brand").then(
      (r) => visit === epoch && smart.setBrand(r.brand),
      () => {
        if (visit !== epoch) return;
        asked = false;
        smart.setBrand(null);
      },
    );
  }, [brand]);
  return brand;
}
