import { FORMAT_LABEL, type PostFormat } from "@/lib/formats";
import { dayKey } from "@/lib/client/tz";

/**
 * 1135: the words the sending screen uses for a post, by what it is made of. The screen was written for videos,
 * so a carousel said "Your video" and "Reel". Pure and client-safe so tests can read it directly.
 */
export function postWords(format: PostFormat | null | undefined, slides = 0) {
  const f: PostFormat = format ?? "video";
  // R1425: "Your text" reads as a message; a post of words only is "a text post".
  const noun = f === "text" ? "text post" : f;
  return {
    format: f,
    noun,
    your: `Your ${noun}`,
    sending: `Sending your ${noun}.`,
    where: `Where your ${noun} is going`,
    /** "7 slides" under a carousel (slides can mix photos and clips). */
    count: f === "carousel" && slides > 1 ? `${slides} slides` : null,
  };
}

/** What the post is on the platform: a video on Instagram is a Reel; a photo, carousel or story is just that. */
export const platformFormatLabel = (platformFormat: string, format: PostFormat | null | undefined) =>
  format && format !== "video" ? FORMAT_LABEL[format] : platformFormat;

/** "Live on Instagram", "Live in all 3 places", "Live in 2 of 3". Never "all 1 places". */
export function liveSummary(live: number, total: number, onlyName?: string) {
  if (total === 1) return live === 1 ? `Live on ${onlyName ?? "1 place"}` : `Not live on ${onlyName ?? "1 place"} yet`;
  return live === total ? `Live in all ${total} places` : `Live in ${live} of ${total}`;
}

/** P4: the calendar opened on the day a booked post goes out, with that post open. Day is in the creator's time zone. */
export function calendarHref(postId: string, at: string | null | undefined, tz: string) {
  const q = new URLSearchParams({ post: postId });
  const d = at ? new Date(at) : null;
  if (d && !Number.isNaN(+d)) q.set("day", dayKey(d, tz));
  return `/calendar?${q.toString()}`;
}

type Sent = { status: string; practice?: boolean | null };

/**
 * P4: what the sending screen may claim, from the statuses the server returned and nothing else.
 * Practice accounts never post for real, so a practice "published" is a rehearsal, never "You're live".
 * allDone: every destination finished; allLive: and all of them for real; allPractice: and none for real.
 */
export function sendOutcome(targets: Sent[], active: boolean) {
  const real = targets.filter((t) => t.status === "published" && !t.practice).length;
  const rehearsed = targets.filter((t) => t.status === "published" && t.practice).length;
  const allDone = !active && targets.length > 0 && real + rehearsed === targets.length;
  return { real, rehearsed, allDone, allLive: allDone && rehearsed === 0, allPractice: allDone && real === 0 };
}
