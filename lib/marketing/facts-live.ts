import { PLATFORM_META, type Platform } from "@/lib/domain";
import { MAX_SLIDES } from "@/lib/formats";
import { CANDIDATES_MAX } from "@/lib/clipper/settings-core";
import { LOOKAHEAD_DAYS, MAX_SLOTS } from "@/lib/slots";
import { LIMITED_EXTRA } from "@/lib/marketing/product";
import { isLand } from "@/components/waitlist/globe/land";
import { MAP_COLS, MAP_ROWS, MAP_STEP, MAP_TOP } from "./facts-map";

/**
 * R1472: the "Product facts" section (Charcoal UI's Stats Live look, built on facts instead of activity). Every number
 * is read from the constant the product itself enforces, so a changed limit changes the page with it. Nothing here is
 * a usage count, and nothing is simulated: Outlly has no public activity worth showing yet (tests/round-1472 keeps
 * usage words and fake feeds out).
 */

const n = (v: number) => v.toLocaleString("en-US");

export type FactTile = { value: number; unit?: string; label: string };

export const FACT_TILES: readonly FactTile[] = [
  { value: CANDIDATES_MAX, label: "moments the AI Shorts Clipper can find in one long video" },
  { value: MAX_SLIDES, label: "slides in one Instagram carousel" },
  { value: MAX_SLOTS, label: "weekly posting times in your queue" },
  { value: LOOKAHEAD_DAYS / 7, unit: "weeks", label: "ahead the queue can book" },
];

export type FeedRow = { platform: Platform; name: string; format: string; fact: string; note?: string };

const LIMITED_NOTE = "Access may be limited";

/** What each destination gets from one upload, in the order the ticker lists them. Numbers from lib/domain.ts. */
function rowFor(p: Platform): Omit<FeedRow, "note"> | null {
  const m = PLATFORM_META[p];
  switch (p) {
    case "instagram":
      return { platform: p, name: m.name, format: "Reel, photo, carousel or Story", fact: `Captions up to ${n(m.captionLimit)} characters` };
    case "youtube":
      return { platform: p, name: m.name, format: "Short", fact: `Up to ${m.maxDurationSec / 60} minutes, a title up to ${m.titleLimit ?? 100} characters` };
    case "x":
      return { platform: p, name: m.name, format: "Post, on paid plans", fact: `${n(m.captionLimit)} characters, video up to ${m.maxDurationSec} seconds` };
    case "linkedin":
    case "threads":
    case "facebook":
      return { platform: p, name: m.name, format: "Post", fact: `Up to ${n(m.captionLimit)} characters` };
    default:
      return null;
  }
}

/**
 * The feed: every platform a visitor can use today (`live`, lib/marketing/product.ts publicLive), then any LIMITED_EXTRA
 * platform still in review, with that said on the row, when the admin has saved its keys (`keyed`, liveNow()).
 * R1599: LIMITED_EXTRA is empty since Meta approved Threads and Facebook, so no row carries the note today.
 */
export function feedRows(live: readonly Platform[], keyed: readonly Platform[]): FeedRow[] {
  const limited = LIMITED_EXTRA.filter((p) => keyed.includes(p) && !live.includes(p));
  const rows: FeedRow[] = [];
  for (const p of live) {
    const r = rowFor(p);
    if (r) rows.push(r);
  }
  for (const p of limited) {
    const r = rowFor(p);
    if (r) rows.push({ ...r, note: LIMITED_NOTE });
  }
  return rows;
}

let paths: { runs: string; singles: string; dots: number } | null = null;
/**
 * The land dots as two short SVG paths, built once. Cell (c, r) is drawn at integer (c, r) (the map's viewBox starts at
 * -0.5). Neighbouring dots in a row are one segment that the stylesheet dashes into round dots one unit apart
 * (`stroke-dasharray: 0 1`), so the whole map is about 3 KB; a lone dot is a zero-length segment with round caps.
 */
export function landDots() {
  if (paths) return paths;
  const runs: string[] = [];
  const singles: string[] = [];
  let dots = 0;
  for (let r = 0; r < MAP_ROWS; r++) {
    const lat = MAP_TOP - (r + 0.5) * MAP_STEP;
    let start = -1;
    for (let c = 0; c <= MAP_COLS; c++) {
      const land = c < MAP_COLS && isLand(lat, -180 + (c + 0.5) * MAP_STEP);
      if (land) {
        dots++;
        if (start < 0) start = c;
        continue;
      }
      if (start < 0) continue;
      const len = c - 1 - start;
      (len ? runs : singles).push(`M${start} ${r}h${len}`);
      start = -1;
    }
  }
  return (paths = { runs: runs.join(""), singles: singles.join(""), dots });
}
