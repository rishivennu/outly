import { charactersOver, countNote, platformLength, PLATFORM_META, type Platform } from "./domain";

/**
 * R1446: a Threads thread. The post itself is part 1 and its first reply (PostTarget.firstComment, R1434) part 2;
 * PostTarget.thread holds the parts after that (a JSON list of texts), up to 10 parts in all. Once the post is live
 * each part goes up as a reply to the part before it, a few seconds apart. What went out is PostTargetPart, one row
 * per reply with its own id and status; PostTarget.threadLive / threadError keep the lists cheap. Client safe.
 */

export const THREAD_PARTS_MAX = 10; // the post and up to 9 replies
/** Room for parts after the first reply: 9 replies in all, one of them the first reply when there is one. */
export const threadRoom = (firstReply: string | null | undefined) => THREAD_PARTS_MAX - 1 - ((firstReply ?? "").trim() ? 1 : 0);
export const THREAD_EXTRA_MAX = THREAD_PARTS_MAX - 1;
export const THREAD_PART_LIMIT = 500;
/** R1446 review: the line while thread posting is switched off in Outlly (not a failure: nothing was refused). */
export const THREAD_PAUSED = "Threads threads are paused in Outlly right now. Try the rest again later.";
export const THREAD_PLATFORMS = ["threads"] as const;
export const supportsThread = (p: string) => (THREAD_PLATFORMS as readonly string[]).includes(p);
/** Formats that take a thread: anything but a Story (a Story has no replies). */
export const formatTakesThread = (format: string | null | undefined) => format !== "story";

/** The texts as sent: strings only, NFC, trimmed, empty ones dropped, at most 9 (or `max`). */
export function cleanThread(v: unknown, max = THREAD_EXTRA_MAX): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.normalize("NFC").trim())
    .filter(Boolean)
    .slice(0, Math.max(0, max));
}

/** The column value: null when there is no thread. */
export const storeThread = (v: unknown, firstReply?: string | null) => {
  const c = cleanThread(v, threadRoom(firstReply));
  return c.length ? JSON.stringify(c) : null;
};

/** The column as texts ([] for none or junk). */
export function parseThread(v: string | null | undefined): string[] {
  if (!v) return [];
  try {
    return cleanThread(JSON.parse(v));
  } catch {
    return [];
  }
}

/** "Part 3 of the thread is 12 characters over Threads' 500 character limit." for each part over. `first` = the part number of texts[0] (3 after a first reply, else 2). */
export function threadIssues(platform: Platform, texts: string[], first = 2): { index: number; message: string }[] {
  const out: { index: number; message: string }[] = [];
  const name = PLATFORM_META[platform].name;
  const owner = name.endsWith("s") ? `${name}'` : `${name}'s`;
  texts.forEach((t, i) => {
    const n = platformLength(platform, t);
    if (n > THREAD_PART_LIMIT) out.push({ index: i, message: `Part ${i + first} of the thread is ${charactersOver(n - THREAD_PART_LIMIT)} ${owner} ${THREAD_PART_LIMIT} character limit.${countNote(platform, t)}` });
  });
  // R1446 review: a first reply typed after the thread was full leaves one part too many; say which, don't drop it quietly.
  const room = THREAD_PARTS_MAX - first + 1;
  if (texts.length > room) out.push({ index: room, message: `A thread takes up to ${THREAD_PARTS_MAX} parts${first > 2 ? ", the post and the first reply included" : " with the post"}. Take out part ${room + first}${texts.length > room + 1 ? " and the ones after it" : ""}.` });
  return out;
}

export type ThreadState = { total: number; live: number; failed: string | null; waiting: boolean };

/** The parts after the first reply, from the column (JSON text) or as a client holds them (a list). */
export const threadRest = (v: string | string[] | null | undefined) => (Array.isArray(v) ? cleanThread(v) : parseThread(v));

/** The replies that go out as the thread: the first reply, then the parts after it (none without a part after it: a lone first reply stays a first reply). */
export const threadTexts = (t: { thread?: string | string[] | null; firstComment?: string | null }) => {
  const rest = threadRest(t.thread);
  if (!rest.length) return [];
  const fc = (t.firstComment ?? "").trim();
  // R1446 review: a first reply added after a full thread was saved never makes it more than 9 replies.
  return (fc ? [fc, ...rest] : rest).slice(0, THREAD_EXTRA_MAX);
};

/** For a destination: parts in the whole thread (the post included), how many are live, and why one stopped. */
export function threadState(t: { thread?: string | string[] | null; firstComment?: string | null; threadLive?: number | null; threadError?: string | null; platformStatus?: string | null; status?: string | null }): ThreadState | null {
  const extra = threadTexts(t).length;
  if (!extra) return null;
  const status = t.platformStatus ?? t.status ?? "";
  const live = status === "published" ? 1 + Math.min(extra, Math.max(0, t.threadLive ?? 0)) : 0;
  return { total: extra + 1, live, failed: status === "published" ? (t.threadError ?? null) : null, waiting: status === "published" && live < extra + 1 && !t.threadError };
}

/** One line for the post sheet and the sending view. */
export function threadLine(s: ThreadState | null): { text: string; tone: "ok" | "wait" | "bad"; paused?: true } | null {
  if (!s) return null;
  // R1446 review: switched off when the post went live: nothing failed, the rest waits (the first reply went on its own).
  if (s.failed === THREAD_PAUSED) return { text: `The rest of the thread is waiting. ${THREAD_PAUSED}`, tone: "wait", paused: true };
  if (s.live === 0) return { text: `Thread of ${s.total}`, tone: "wait" };
  if (s.live >= s.total) return { text: `Thread of ${s.total}, all live`, tone: "ok" };
  if (s.failed) return { text: `Part ${s.live + 1} didn't go up. The first ${s.live} ${s.live === 1 ? "part is" : "parts are"} live. ${s.failed}`, tone: "bad" };
  return { text: `Thread, ${s.live} of ${s.total} live`, tone: "wait" };
}
