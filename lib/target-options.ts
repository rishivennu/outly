import { z } from "zod";
import { parsePatch } from "./patch-body";

/*
 * R1438: the choices a platform itself asks for at upload, per destination (PostTarget.options).
 * Stored as compact JSON holding only what differs from the platform's default; null when nothing does, so a
 * destination nobody touched sends exactly the request it always has. Pure: safe in the client and the server.
 */

export const YT_VISIBILITY = ["public", "unlisted", "private"] as const;
export type YtVisibility = (typeof YT_VISIBILITY)[number];

/** Threads topic_tag: 1 to 50 characters, no periods or ampersands (developers.facebook.com/docs/threads/posts). */
export const TOPIC_MAX = 50;
const TOPIC_BANNED = /[.&]/u;

export type YouTubeOptions = { visibility: YtVisibility; madeForKids: boolean; notifySubscribers: boolean };
export type ThreadsOptions = { topicTag: string | null; linkAttachment: string | null };
type OptionsOf = { youtube: YouTubeOptions; threads: ThreadsOptions };
export type OptionPlatform = keyof OptionsOf;

export const OPTION_DEFAULTS: { [P in OptionPlatform]: Readonly<OptionsOf[P]> } = {
  youtube: { visibility: "public", madeForKids: false, notifySubscribers: true },
  threads: { topicTag: null, linkAttachment: null },
};

export const hasOptions = (p: string): p is OptionPlatform => Object.prototype.hasOwnProperty.call(OPTION_DEFAULTS, p);

/** What the creator typed, as Threads takes it: trimmed, a leading # (or several) dropped. Empty = no topic. */
export const cleanTopic = (raw: string) => raw.trim().replace(/^#+/u, "").trim();
export const topicLength = (topic: string) => Array.from(topic).length;

/** The plain reason a topic can't be used, or null when it can (an empty one is simply no topic). */
export function topicProblem(raw: string): string | null {
  const t = cleanTopic(raw);
  if (!t) return null;
  const bad = t.match(TOPIC_BANNED)?.[0];
  if (bad) return bad === "." ? "A topic can't have a period in it." : "A topic can't have an & in it.";
  if (topicLength(t) > TOPIC_MAX) return `Keep the topic to ${TOPIC_MAX} characters.`;
  return null;
}

const httpsUrl = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
};

const topicField = z
  .string()
  .max(400)
  .nullish()
  .transform((v) => (v == null ? v : cleanTopic(v) || null))
  .superRefine((v, ctx) => {
    const why = v ? topicProblem(v) : null;
    if (why) ctx.addIssue({ code: "custom", message: why });
  });

const linkField = z
  .string()
  .trim()
  .max(2000)
  .nullish()
  .transform((v) => (v == null ? v : v || null))
  .refine((v) => !v || httpsUrl(v), "Use a full link that starts with https://");

/** No .default() anywhere: a key that is missing stays missing (Zod 4 .partial() would fill defaults in). Unknown keys are dropped. */
const SCHEMAS = {
  youtube: z.object({ visibility: z.enum(YT_VISIBILITY).optional(), madeForKids: z.boolean().optional(), notifySubscribers: z.boolean().optional() }),
  threads: z.object({ topicTag: topicField, linkAttachment: linkField }),
};

export const optionsSchema = (p: string) => (hasOptions(p) ? SCHEMAS[p] : null);

/** Every key the input sets, checked; throws a ZodError for a bad value. Null for a platform without options. */
export function parseOptions(platform: string, input: unknown): Partial<Record<string, unknown>> | null {
  const s = optionsSchema(platform);
  return s ? (parsePatch(s, input ?? {}) as Partial<Record<string, unknown>>) : null;
}

/** The full set with defaults; anything bad, unknown or unreadable in `raw` gives that key's default. Never throws. */
export function readOptions<P extends OptionPlatform>(platform: P, raw: unknown): OptionsOf[P] {
  const out: Record<string, unknown> = { ...OPTION_DEFAULTS[platform] };
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out as OptionsOf[P];
  const shape = SCHEMAS[platform].shape as Record<string, z.ZodType>;
  for (const [k, field] of Object.entries(shape)) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    const r = field.safeParse((obj as Record<string, unknown>)[k]);
    if (r.success && r.data != null) out[k] = r.data;
  }
  return out as OptionsOf[P];
}

/** Only what differs from the defaults, keys in a fixed order. */
export function compactOptions(platform: string, full: unknown): Record<string, unknown> | null {
  if (!hasOptions(platform)) return null;
  const all = readOptions(platform, full) as Record<string, unknown>;
  const d = OPTION_DEFAULTS[platform] as Record<string, unknown>;
  const kept = Object.keys(d).filter((k) => all[k] !== d[k]);
  return kept.length ? Object.fromEntries(kept.map((k) => [k, all[k]])) : null;
}

/** The column value for a whole set the composer sent (replacing what was stored). Throws on a bad value. */
export function storeOptions(platform: string, input: unknown): string | null {
  const sent = parseOptions(platform, input);
  if (!sent || !hasOptions(platform)) return null;
  const c = compactOptions(platform, { ...OPTION_DEFAULTS[platform], ...sent });
  return c ? JSON.stringify(c) : null;
}

/** A partial change on top of the stored value: keys not sent stay as they were. Throws on a bad value. */
export function mergeOptions(platform: string, stored: string | null | undefined, patch: unknown): string | null {
  const sent = parseOptions(platform, patch);
  if (!sent || !hasOptions(platform)) return null;
  const c = compactOptions(platform, { ...readOptions(platform, stored), ...sent });
  return c ? JSON.stringify(c) : null;
}

/** R1438: what in the editor's options can't be sent as it is (a topic Threads refuses, a link that isn't https). */
export function optionProblems(platform: string, options: Record<string, unknown> | null | undefined): string[] {
  if (platform !== "threads" || !options) return [];
  const out: string[] = [];
  const topic = typeof options.topicTag === "string" ? topicProblem(options.topicTag) : null;
  if (topic) out.push(`Threads topic: ${topic}`);
  const link = typeof options.linkAttachment === "string" ? options.linkAttachment.trim() : "";
  if (link && !linkField.safeParse(link).success) out.push("Threads link card: use a full link that starts with https://");
  return out;
}

/**
 * What a save sends for one place: the whole set (defaults included, so a merge clears an undone choice), or
 * undefined (keep the stored one) while a value can't go yet, so an autosave never fails on a half typed topic.
 */
export function sendableOptions(platform: string, options: Record<string, unknown> | null | undefined) {
  if (options === undefined || !hasOptions(platform) || optionProblems(platform, options).length) return undefined;
  return readOptions(platform, options);
}

/** A Threads post refused while it carried a topic: the topic is the likely cause, said where the failure shows. */
export const TOPIC_REJECTED = "Threads didn't take this post. It may be the topic: try another one or remove it.";
export const topicRejected = (platform: string, code: string | null | undefined, stored: unknown) =>
  platform === "threads" && code === "MEDIA_REJECTED" && !!readOptions("threads", stored).topicTag;

/** For views: the stored choices that are not defaults (an empty object when none), or null for a platform without options. */
export const viewOptions = (platform: string, stored: string | null | undefined) => (hasOptions(platform) ? compactOptions(platform, stored) ?? {} : null);

const VISIBILITY_WORD: Record<YtVisibility, string> = { public: "Public", unlisted: "Unlisted", private: "Private" };

/** The non-default choices in plain words, for read-only places (the post sheet). Link only counts on a text post. */
export function optionLabels(platform: string, stored: unknown, format?: string | null): string[] {
  if (platform === "youtube") {
    const o = readOptions("youtube", stored);
    return [o.visibility !== "public" ? VISIBILITY_WORD[o.visibility] : "", o.madeForKids ? "Made for kids" : "", o.notifySubscribers ? "" : "Subscribers not told"].filter(Boolean);
  }
  if (platform === "threads") {
    const o = readOptions("threads", stored);
    const host = o.linkAttachment && format === "text" ? new URL(o.linkAttachment).hostname.replace(/^www\./, "") : "";
    return [o.topicTag ? `Topic: ${o.topicTag}` : "", host ? `Link card: ${host}` : ""].filter(Boolean);
  }
  return [];
}

export const VISIBILITY_CHOICES: { value: YtVisibility; label: string; help: string }[] = [
  { value: "public", label: "Public", help: "Anyone can find and watch it." },
  { value: "unlisted", label: "Unlisted", help: "Only people with the link." },
  { value: "private", label: "Private", help: "Only you." },
];
