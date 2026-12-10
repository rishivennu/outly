import { FORMAT_LABEL, isPostFormat } from "../formats";

/** R1425: a format as a noun in a sentence. "a text" reads wrong, so text is "a text post". Unknown formats pass through. */
export const formatNoun = (f: string) => (f === "text" ? "text post" : (isPostFormat(f) ? FORMAT_LABEL[f] : f).toLowerCase());
export const formatPlural = (f: string) => (f === "story" ? "stories" : `${formatNoun(f)}s`);
