import { countClause, isCredentialPlatform, PLATFORM_META, PLATFORMS, platformLength, type Platform } from "../domain";
import { addDaysKey, dayKey, fromTzParts, partsInTz } from "../client/tz";
import { BULK_MAX, titleFromFilename } from "./bulk";

/** R1422: CSV import for the bulk planner. Pure and client-safe; booking still goes through /api/posts/bulk. */

export const CSV_MAX_BYTES = 256 * 1024;
export const CSV_COLUMNS = ["file", "title", "caption", "hashtags", "date", "time", "platforms"] as const;
type Column = (typeof CSV_COLUMNS)[number];

export interface CsvRecord {
  /** The line in the file the record starts on (the header is line 1). */
  line: number;
  cells: string[];
}

export type Delimiter = "," | ";" | "\t";

/**
 * The separator the header line uses, outside quotes. Excel writes semicolons where the decimal mark is a comma, and
 * tabs for "Unicode Text". A header with none of them (a single column) reads as commas.
 */
export function sniffDelimiter(text: string): Delimiter {
  const count = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && c in count) count[c as Delimiter]++;
  }
  return (["\t", ";", ","] as const).reduce<Delimiter>((best, d) => (count[d] > count[best] ? d : best), ",");
}

/**
 * The file's bytes as text. A UTF-16 file (Excel's "Unicode Text") is found by its byte order mark, or by the zero
 * bytes ASCII leaves in it when there is none; everything else reads as UTF-8. Bytes that aren't UTF-8 (an older
 * "CSV" save from Excel) show as U+FFFD, and importCsv says how to save the file instead.
 */
export function decodeCsv(bytes: Uint8Array): string {
  const le = (b: Uint8Array) => new TextDecoder("utf-16le").decode(b);
  const swap = (b: Uint8Array) => {
    const out = new Uint8Array(b.length - (b.length % 2));
    for (let i = 0; i + 1 < b.length; i += 2) {
      out[i] = b[i + 1]!;
      out[i + 1] = b[i]!;
    }
    return out;
  };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return le(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return le(swap(bytes.subarray(2)));
  if (bytes.length >= 4 && bytes[0] !== 0 && bytes[1] === 0 && bytes[2] !== 0 && bytes[3] === 0) return le(bytes);
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] !== 0 && bytes[2] === 0 && bytes[3] !== 0) return le(swap(bytes));
  return new TextDecoder("utf-8").decode(bytes);
}

/** RFC 4180: quoted fields hold the separator, line breaks and "" for a quote. CRLF or LF, a BOM is dropped. */
export function parseCsv(text: string, delimiter?: Delimiter): { records: CsvRecord[]; error: string | null } {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const sep = delimiter ?? sniffDelimiter(s);
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  let quoteLine = 0;
  let touched = false;
  const endRecord = () => {
    cells.push(cell);
    if (touched || cells.length > 1 || cell !== "") records.push({ line: start, cells });
    cells = [];
    cell = "";
    touched = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n") line++;
        cell += c;
      }
      continue;
    }
    if (c === '"' && cell === "") {
      quoted = true;
      touched = true;
      quoteLine = line;
    } else if (c === sep) {
      cells.push(cell);
      cell = "";
      touched = true;
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      endRecord();
      line++;
      start = line;
    } else cell += c;
  }
  if (quoted) return { records: [], error: `A quote that opens on line ${quoteLine} is never closed. Check that line in the file.` };
  if (cell !== "" || cells.length || touched) endRecord();
  return { records, error: null };
}

const ALIASES: Record<string, Column> = {
  file: "file", filename: "file", file_name: "file", video: "file", video_file: "file",
  title: "title",
  caption: "caption", text: "caption", description: "caption",
  hashtags: "hashtags", tags: "hashtags",
  date: "date", day: "date",
  time: "time",
  platforms: "platforms", platform: "platforms",
};

const PLATFORM_ALIASES: Record<string, Platform> = { ig: "instagram", insta: "instagram", yt: "youtube", twitter: "x", tt: "tiktok", fb: "facebook", li: "linkedin", bsky: "bluesky", tg: "telegram" };

export interface CsvRow {
  line: number;
  file: string;
  title: string;
  caption: string;
  hashtags: string;
  /** null = no date or time in the file, so the planner suggests one. */
  at: string | null;
  /** null = the file names none, so the row goes where the planner is set to send the batch. */
  platforms: Platform[] | null;
  errors: string[];
}

export interface CsvContext {
  tz: string;
  now: number;
  /** Platforms with a connected account this person may post to. */
  connected: readonly Platform[];
  /** Where the planner sends the batch; used for a row that names no platforms. */
  defaults: readonly Platform[];
  /** The plan's name when it has no X (Free), else null. */
  noX: string | null;
}

export interface CsvImport {
  rows: CsvRow[];
  /** Things about the whole file worth saying: rows left out, columns not used. */
  notes: string[];
  /** The file can't be used at all. */
  error: string | null;
}

const normHeader = (h: string) => h.trim().toLowerCase().replace(/[\s-]+/g, "_");
const n = (x: number) => x.toLocaleString("en-US");
export const joinAnd = (xs: readonly (string | number)[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const pad = (x: number) => String(x).padStart(2, "0");

export function readPlatforms(cell: string): { platforms: Platform[]; unknown: string[] } {
  const platforms: Platform[] = [];
  const unknown: string[] = [];
  for (const raw of cell.split(/[;,|/\s]+/)) {
    const w = raw.trim().toLowerCase();
    if (!w) continue;
    const p = (PLATFORMS as readonly string[]).includes(w) ? (w as Platform) : PLATFORM_ALIASES[w];
    if (!p) unknown.push(raw.trim());
    else if (!platforms.includes(p)) platforms.push(p);
  }
  return { platforms: PLATFORMS.filter((p) => platforms.includes(p)), unknown };
}

/** YYYY-MM-DD and HH:MM (24 hour, seconds allowed) in `tz` to an instant. DST-correct; a time the clocks skip is an error. */
export function readWhen(date: string, time: string, tz: string): { at: Date | null; error: string | null } {
  const d = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date);
  if (!d) return { at: null, error: `"${date}" isn't a date we can read. Write it as YYYY-MM-DD, like 2027-01-31: a date like 01/02/2027 can mean two different days.` };
  const [y, m, day] = [+d[1], +d[2], +d[3]];
  const real = new Date(Date.UTC(y, m - 1, day));
  if (m < 1 || m > 12 || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== day) return { at: null, error: `${date} isn't a real date.` };
  const clock = readClock(time);
  if (!clock) return { at: null, error: `"${time}" isn't a time we can read. Use HH:MM on a 24-hour clock, like 18:30, or add AM or PM, like 6:30 PM.` };
  const { h, min } = clock;
  const at = fromTzParts(y, m, day, h, min, tz);
  const p = partsInTz(at, tz);
  if (p.y !== y || p.m !== m || p.d !== day || p.h !== h || p.min !== min)
    return { at: null, error: `${pad(h)}:${pad(min)} on ${y}-${pad(m)}-${pad(day)} doesn't happen in ${tz}, because the clocks go forward then. Pick another time.` };
  return { at, error: null };
}

/** "18:30", "18:30:00", "6:30 PM", "6pm", "12:15 a.m." to hours and minutes on a 24-hour clock. */
export function readClock(time: string): { h: number; min: number } | null {
  const s = time.trim();
  const t24 = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (t24) return +t24[1]! > 23 || +t24[2]! > 59 || (t24[3] !== undefined && +t24[3] > 59) ? null : { h: +t24[1]!, min: +t24[2]! };
  const t12 = /^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap])\.?\s*m\.?$/i.exec(s);
  if (!t12) return null;
  const h = +t12[1]!;
  const min = t12[2] === undefined ? 0 : +t12[2];
  if (h < 1 || h > 12 || min > 59 || (t12[3] !== undefined && +t12[3] > 59)) return null;
  return { h: (h % 12) + (t12[4]!.toLowerCase() === "p" ? 12 : 0), min };
}

const PHOTO = /\.(jpe?g|png|webp|gif|heic|heif|avif)$/i;

/** Read a CSV the planner can use: one row per video, each with what's wrong with it in plain words. */
export function importCsv(text: string, ctx: CsvContext): CsvImport {
  const parsed = parseCsv(text);
  if (parsed.error) return { rows: [], notes: [], error: parsed.error };
  const [head, ...body] = parsed.records;
  if (!head) return { rows: [], notes: [], error: "That file is empty. Download the template to see how it's laid out." };
  const col: Partial<Record<Column, number>> = {};
  const ignored: string[] = [];
  let firstComment = false;
  for (const [i, raw] of head.cells.entries()) {
    const h = normHeader(raw);
    const c = ALIASES[h];
    if (!c) {
      if (h === "first_comment" || h === "comment") firstComment = true;
      else if (h) ignored.push(raw.trim());
      continue;
    }
    if (col[c] !== undefined) return { rows: [], notes: [], error: `The file has two ${c} columns. Keep one and import it again.` };
    col[c] = i;
  }
  if (!Object.keys(col).length && !firstComment)
    return { rows: [], notes: [], error: "We couldn't read the column names on the first line. If the file came from Excel, save it as CSV UTF-8 and import it again, or download the template to see how it's laid out." };
  if (col.file === undefined) return { rows: [], notes: [], error: "The first line needs a column called file, with each video's file name. Download the template to see how it's laid out." };

  const notes: string[] = [];
  if (text.includes("\uFFFD")) notes.push("Some characters in this file couldn't be read and show as \uFFFD. If it came from Excel, save it as CSV UTF-8 and import it again to keep them.");
  if (firstComment) notes.push("First comments aren't part of a batch yet, so that column isn't used. Add them per post from Create or the Calendar.");
  if (ignored.length) notes.push(`${ignored.length === 1 ? "This column isn't" : "These columns aren't"} used: ${joinAnd(ignored)}.`);
  const data = body.filter((r) => r.cells.some((c) => c.trim()));
  if (!data.length) return { rows: [], notes, error: "There are no videos in that file, only the header line." };
  if (data.length > BULK_MAX) notes.push(`The file has ${data.length} rows and a batch holds up to ${BULK_MAX}, so only the first ${BULK_MAX} are in. Import the rest as another batch.`);

  const get = (r: CsvRecord, c: Column) => (col[c] === undefined ? "" : (r.cells[col[c]!] ?? "").trim());
  const seen = new Map<string, number>();
  const rows = data.slice(0, BULK_MAX).map((r): CsvRow => {
    const errors: string[] = [];
    const file = get(r, "file");
    const caption = get(r, "caption");
    const hashtags = get(r, "hashtags");
    const title = get(r, "title") || (file ? titleFromFilename(file) : "");
    if (!file) errors.push("No file name. Put the video's file name in the file column.");
    else if (PHOTO.test(file)) errors.push(`${file} is a photo. A batch is videos; post photos from Create.`);
    else {
      const k = fileNameKey(file);
      const twin = seen.get(k);
      if (twin) errors.push(`Line ${twin} has the same file. Each video goes in a batch once.`);
      else seen.set(k, r.line);
    }

    let at: string | null = null;
    const date = get(r, "date");
    const time = get(r, "time");
    if (date && !time) errors.push("Add a time, like 18:30 or 6:30 PM, or leave date and time empty for a suggested time.");
    else if (time && !date) errors.push("Add a date as YYYY-MM-DD, or leave date and time empty for a suggested time.");
    else if (date && time) {
      const w = readWhen(date, time, ctx.tz);
      if (w.error) errors.push(w.error);
      else if (w.at!.getTime() < ctx.now + 60_000) errors.push(`${date} ${time} has already passed. Pick a time at least a minute from now.`);
      else at = w.at!.toISOString();
    }

    let platforms: Platform[] | null = null;
    const cell = get(r, "platforms");
    if (cell) {
      const read = readPlatforms(cell);
      // R1426/R1427: Bluesky and Telegram are only named to someone who has them connected (they may be switched off).
      const places = PLATFORMS.filter((p) => !isCredentialPlatform(p) || ctx.connected.includes(p));
      for (const u of read.unknown) errors.push(`"${u}" isn't a place Outlly posts to. Use one of: ${places.join(", ")}.`);
      for (const p of read.platforms) {
        if (p === "x" && ctx.noX) errors.push(`Posting to X isn't part of ${ctx.noX}. Upgrade to post to X, or take X off this row.`);
        else if (!ctx.connected.includes(p)) errors.push(`${PLATFORM_META[p].name} isn't connected. Connect it in Accounts, or take it off this row.`);
      }
      if (read.platforms.length) platforms = read.platforms;
    }

    const where = platforms ?? ctx.defaults;
    const short = where.filter((p) => platformLength(p, caption) === caption.length && caption.length > PLATFORM_META[p].captionLimit);
    if (short.length) errors.push(`The caption is ${n(caption.length)} characters. ${joinAnd(short.map((p) => `${PLATFORM_META[p].name} allows ${n(PLATFORM_META[p].captionLimit)}`))}.`);
    // R1434/R1435: Threads counts an emoji as its UTF-8 bytes and X weighs letters and links its own way, so their numbers can differ from the one above
    // (R1436: so can Bluesky's graphemes and LinkedIn's escapes, which have no clause of their own).
    for (const p of where.filter((p) => platformLength(p, caption) !== caption.length && platformLength(p, caption) > PLATFORM_META[p].captionLimit)) {
      const why = countClause(p, caption);
      errors.push(`The caption counts as ${n(platformLength(p, caption))} characters on ${PLATFORM_META[p].name}${why ? `, which ${why}` : ""}. ${PLATFORM_META[p].name} allows ${n(PLATFORM_META[p].captionLimit)}.`);
    }
    const titled = where.filter((p) => PLATFORM_META[p].titleLimit && title.length > PLATFORM_META[p].titleLimit!);
    if (titled.length) errors.push(`The title is ${n(title.length)} characters. ${joinAnd(titled.map((p) => `${PLATFORM_META[p].name} allows ${n(PLATFORM_META[p].titleLimit!)}`))}.`);
    else if (title.length > 200) errors.push(`The title is ${n(title.length)} characters. Keep it to 200.`);
    if (hashtags.length > 1000) errors.push(`The hashtags are ${n(hashtags.length)} characters. Keep them to 1,000.`);

    return { line: r.line, file, title, caption, hashtags, at, platforms, errors };
  });
  return { rows, notes, error: null };
}

/** File names match ignoring case, and a name typed without its extension matches the file with one. */
export function fileNameKey(name: string) {
  return name.normalize("NFC").trim().toLowerCase();
}
export function sameFile(csvName: string, fileName: string) {
  const a = fileNameKey(csvName);
  const b = fileNameKey(fileName);
  if (a === b) return true;
  return !/\.[a-z0-9]{2,4}$/i.test(a) && b.replace(/\.[a-z0-9]{2,4}$/i, "") === a;
}

export type CsvMatch<L> = { row: CsvRow; to: { kind: "planner"; key: string } | { kind: "library"; file: L } | { kind: "missing" } };
export interface PlannerVideo {
  key: string;
  name: string;
  /** Set once the video is uploaded, or from the start for a library file. */
  mediaId?: string | null;
}

/**
 * Where each usable row's video comes from: a video already in the planner, a finished file in the library, or none
 * yet ("Add <name>"). One video goes in a batch once, judged by the video it lands on rather than the name typed
 * ("clip" and "clip.mp4" are the same file). Rows needing a new place in the batch get one while there is room.
 */
export function matchRows<L extends { id: string; name: string }>(rows: CsvRow[], planner: readonly PlannerVideo[], library: readonly L[]): CsvMatch<L>[] {
  const byKey = new Map<string, number>();
  // Media already in the batch: the CSV line that claimed it, or null when it was there before the import.
  const byMedia = new Map<string, number | null>(planner.filter((p) => p.mediaId).map((p) => [p.mediaId!, null]));
  const wanted: { line: number; file: string }[] = [];
  let room = BULK_MAX - planner.length;
  const fail = (row: CsvRow, e: string): CsvMatch<L> => ({ row: { ...row, errors: [...row.errors, e] }, to: { kind: "missing" } });
  const twin = (row: CsvRow, line: number | null | undefined, name: string) =>
    fail(row, line == null ? `${name} is already in this batch. Each video goes in a batch once.` : `Line ${line} uses the same video, ${name}. Each video goes in a batch once.`);
  return rows.map((row): CsvMatch<L> => {
    if (row.errors.length) return { row, to: { kind: "missing" } };
    const named = planner.filter((p) => sameFile(row.file, p.name));
    const free = named.find((p) => !byKey.has(p.key) && !(p.mediaId && byMedia.get(p.mediaId) != null));
    if (free) {
      byKey.set(free.key, row.line);
      if (free.mediaId) byMedia.set(free.mediaId, row.line);
      return { row, to: { kind: "planner", key: free.key } };
    }
    if (named.length) return twin(row, byKey.get(named[0]!.key) ?? byMedia.get(named[0]!.mediaId ?? ""), named[0]!.name);
    const hits = library.filter((l) => sameFile(row.file, l.name));
    const hit = hits.find((l) => !byMedia.has(l.id));
    if (!hit && hits.length) return twin(row, byMedia.get(hits[0]!.id), hits[0]!.name);
    if (!hit) {
      const earlier = wanted.find((w) => sameFile(w.file, row.file) || sameFile(row.file, w.file));
      if (earlier) return twin(row, earlier.line, earlier.file);
    }
    if (room <= 0) return fail(row, `The batch is full. It holds up to ${BULK_MAX} videos.`);
    room--;
    if (hit) {
      byMedia.set(hit.id, row.line);
      return { row, to: { kind: "library", file: hit } };
    }
    wanted.push({ line: row.line, file: row.file });
    return { row, to: { kind: "missing" } };
  });
}

/** What applying the preview does: rows that fill planner videos, library files to add, files still to add. */
export function splitMatches<L>(matches: readonly CsvMatch<L>[]) {
  const planner = new Map<string, CsvRow>();
  const library: { row: CsvRow; file: L }[] = [];
  const missing: CsvRow[] = [];
  for (const { row, to } of matches) {
    if (row.errors.length) continue;
    if (to.kind === "planner") planner.set(to.key, row);
    else if (to.kind === "library") library.push({ row, file: to.file });
    else missing.push(row);
  }
  return { planner, library, missing };
}

/** Which of the waiting rows each newly added file fills, by name, one row per file. */
export function claimFiles(missing: readonly CsvRow[], names: readonly string[]): (CsvRow | null)[] {
  const took = new Set<CsvRow>();
  return names.map((name) => {
    const m = missing.find((x) => !took.has(x) && sameFile(x.file, name));
    if (m) took.add(m);
    return m ?? null;
  });
}

/** The first video whose time is under a minute away or gone, judged now rather than when the file was read. */
export function firstTooSoon(ats: readonly (string | null | undefined)[], now: number) {
  return ats.findIndex((at) => !!at && Date.parse(at) < now + 60_000);
}

/** Videos grouped by the places they go, in the order they first appear. Each group is one ordinary bulk booking. */
export function bookingGroups<R>(rows: readonly R[], placesOf: (r: R) => readonly Platform[]) {
  const groups = new Map<string, { platforms: Platform[]; indexes: number[] }>();
  rows.forEach((r, i) => {
    const platforms = PLATFORMS.filter((p) => placesOf(r).includes(p));
    const k = platforms.join(",");
    if (!groups.has(k)) groups.set(k, { platforms, indexes: [] });
    groups.get(k)!.indexes.push(i);
  });
  return [...groups.values()];
}

/**
 * The batch in plain words when rows can go to different places: one phrase per set of places, in row order.
 * A batch that all goes to the same places reads as one phrase, the way it did before a file could pick places.
 */
export function bookingSummary(groups: readonly { platforms: readonly Platform[]; indexes: readonly number[] }[], nameOf: (p: Platform) => string) {
  const parts = groups.map((g) => {
    const n = g.indexes.length;
    const places = g.platforms.map(nameOf).join(", ");
    return `${n} post${n === 1 ? "" : "s"} to ${places || "no places picked yet"}`;
  });
  return parts.length ? `${parts.join(" · ")}.` : "";
}

export type GroupAnswer<P> = { posts: P[]; failed: { index: number; postId?: string; message: string }[] } | { error: string };

/**
 * One result for the batch from each group's answer. A group the server refused is listed by video as not booked,
 * with its reason, while the other groups' posts stand. `error` is set when nothing at all was booked.
 */
export function bookingOutcome<P>(groups: readonly { indexes: number[] }[], answers: readonly GroupAnswer<P>[], titleOf: (index: number) => string) {
  const posts: P[] = [];
  const failed: { index: number; postId?: string; message: string }[] = [];
  const skipped: { title: string; message: string }[] = [];
  let error: string | null = null;
  groups.forEach((g, gi) => {
    const a = answers[gi]!;
    if ("error" in a) {
      error ??= a.error;
      skipped.push(...g.indexes.map((i) => ({ title: titleOf(i), message: a.error })));
      return;
    }
    posts.push(...a.posts);
    failed.push(...a.failed.map((f) => ({ ...f, index: g.indexes[f.index] ?? f.index })));
  });
  return { posts, failed, skipped, error: posts.length ? null : error };
}

const cellOut = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export function toCsv(rows: string[][]) {
  return `\uFEFF${rows.map((r) => r.map(cellOut).join(",")).join("\r\n")}\r\n`;
}

/** The template: the header and two example rows dated tomorrow and the day after, in the person's timezone. */
export function csvTemplate(tz: string, now = Date.now()) {
  const today = dayKey(new Date(now), tz);
  const platforms = (ps: Platform[]) => ps.join(";");
  return toCsv([
    [...CSV_COLUMNS],
    ["first-video.mp4", "My first video", "A caption can have commas, \"quotes\" and line breaks.", "#weekend #travel", addDaysKey(today, 1), "18:30", platforms(["instagram", "youtube"])],
    ["second-video.mov", "", "Leave platforms empty to use the ones picked in the planner.", "", addDaysKey(today, 2), "09:00", ""],
  ]);
}
