import { PLATFORM_META } from "../domain";

/**
 * R1493: the pure half of "Post to company page".
 *
 * Outlly posts to LinkedIn as the member. Posting as a company Page needs LinkedIn's Community Management approval
 * (R1401 built that path; it stays dormant until the keys exist). Until then a Page admin can still put any post on
 * the Page by hand: LinkedIn's own "Start a post" link for a Page is
 * /company/<numeric id>/admin/page-posts/published/?share=true, and it fills the composer from a `text` parameter.
 * Checked signed in as the Page's admin on 12-16: the composer opens as the Page, and paragraphs, #hashtags,
 * accents, emoji and & arrive as typed (a full 3,000-character post in a 4.3k link, and 3,000 accented characters in a
 * 13.5k link, both arrived whole). A vanity name in place of the number
 * does not work there ("This LinkedIn Page isn't available"), so the number is what we keep.
 */

/**
 * The longest link we hand LinkedIn with the text in it; past that the composer opens empty and the text is on the clipboard.
 * A full 3,000-character English post is about 4.5k encoded, so 8k leaves room for accents and emoji while staying well
 * under the 13.5k that LinkedIn was seen to accept.
 */
export const PAGE_LINK_MAX = 8000;

export type PageRef = { ok: true; id: string } | { ok: false; reason: "empty" | "name" | "other" };

/**
 * What a creator pastes: the number itself, or any linkedin.com/company/<number>/... address (the one in the bar once
 * they are on their own Page as its admin). A vanity name (linkedin.com/company/outlly) is told apart so the message
 * can say how to find the number.
 */
export function parsePageRef(raw: string): PageRef {
  const s = (raw ?? "").trim();
  if (!s) return { ok: false, reason: "empty" };
  if (s.length > 400) return { ok: false, reason: "other" };
  if (/^\d{3,20}$/.test(s)) return { ok: true, id: s };
  const m = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*linkedin\.com\/company\/([^/?#\s]+)/i.exec(s);
  if (!m) return { ok: false, reason: "other" };
  return /^\d{3,20}$/.test(m[1]) ? { ok: true, id: m[1] } : { ok: false, reason: "name" };
}

export function pageRefProblem(reason: "empty" | "name" | "other"): string {
  if (reason === "empty") return "Paste your Page's link first.";
  if (reason === "name") return "That link has your Page's name, not its number. Open your Page on LinkedIn as its admin and copy the address from the bar after it loads: it looks like linkedin.com/company/123456789/admin/.";
  return "That doesn't look like a LinkedIn Page link. Open your Page on LinkedIn as its admin and copy the address from the bar: it looks like linkedin.com/company/123456789/admin/.";
}

/** The words LinkedIn gets: the caption (or description) and the hashtags, as lib/social/linkedin.ts sends them, but unescaped. */
export function pageShareText(t: { caption?: string | null; description?: string | null; hashtags?: string | null }): string {
  const body = t.caption?.trim() || t.description?.trim() || "";
  return [body, t.hashtags?.trim() ?? ""].filter(Boolean).join("\n\n").replace(/\r\n?/g, "\n");
}

/** Characters over LinkedIn's limit (0 when it fits). */
export const pageTextOver = (text: string): number => Math.max(0, [...text].length - PLATFORM_META.linkedin.captionLimit);

/** The Page's composer, with the text in it when the link stays short enough to be safe. */
export function pageComposerUrl(pageId: string, text: string): { url: string; withText: boolean } {
  const base = `https://www.linkedin.com/company/${pageId}/admin/page-posts/published/?share=true`;
  if (!text) return { url: base, withText: false };
  try {
    const full = `${base}&text=${encodeURIComponent(text)}`;
    return full.length <= PAGE_LINK_MAX ? { url: full, withText: true } : { url: base, withText: false };
  } catch {
    // a lone surrogate half cannot be encoded: open the composer empty, the text is on the clipboard
    return { url: base, withText: false };
  }
}
