/**
 * R1545: why the creator turned a caption down. Regenerate caption asks "what should change?" and the answer goes
 * into the next prompt (and into the caption signals the learner and the admin quality page read). Pure and safe to
 * import in the browser: the composer shows the labels.
 */

export const REDO_REASONS = [
  { id: "generic", label: "Too generic", rule: "It was too generic: it could go on anyone's video. Open with something only THIS video has: a moment, a line that is said, a thing that is shown." },
  { id: "wrong", label: "Not what my video is about", rule: "It missed the point. Work out again what a viewer leaves this video with (the joke, the lesson, the feeling) and write about that." },
  { id: "long", label: "Too long", rule: "It was too long. Write half as much: the hook line and one more short line at most." },
  { id: "salesy", label: "Too salesy", rule: "It sounded like an ad. No hype words, no selling, no promises: say it the way a person tells a friend." },
  { id: "tone", label: "Not my tone", rule: "It did not sound like the creator. If their own captions are above, match them more closely (length, casing, punctuation, emoji, favourite words); if not, write plainer and more personal: first person, everyday words, the way they would text a friend." },
] as const;

export type RedoReason = (typeof REDO_REASONS)[number]["id"];

export const REDO_IDS: readonly RedoReason[] = REDO_REASONS.map((r) => r.id);

export const isRedoReason = (v: unknown): v is RedoReason => typeof v === "string" && (REDO_IDS as readonly string[]).includes(v);

/** A caption turned down: the words that were there, and why (no reason: "just another one"). */
export interface Redo {
  previous: string;
  reason?: RedoReason | null;
}

/** The longest turned-down caption sent back to the model. */
export const REDO_MAX = 1500;

/** The prompt lines for a redo ("" when there is nothing to redo). */
export function redoPrompt(redo: Redo | null | undefined): string {
  const prev = redo?.previous?.trim();
  if (!prev) return "";
  const why = redo?.reason ? REDO_REASONS.find((r) => r.id === redo.reason)?.rule : null;
  return `\nThe creator turned this caption down:\n"""${prev.slice(0, REDO_MAX).replace(/"""/g, "'")}"""\n${why ?? "They want a different one."} Write a clearly different caption: a new first line and a new angle, never a reword of that one.`;
}
