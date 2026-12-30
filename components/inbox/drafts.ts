/**
 * R1505: one draft per conversation. Memory first (instant), this tab's session storage so a reload keeps them.
 * R1624: shared by comments and messages, so switching account, tab or conversation never loses what was typed.
 */
const drafts = new Map<string, string>();
export const commentDraftKey = (itemKey: string) => `outlly:inbox-draft:${itemKey}`;
export const messageDraftKey = (threadId: string) => `outlly:dm-draft:${threadId}`;

export function readDraft(k: string) {
  if (drafts.has(k)) return drafts.get(k)!;
  try {
    return window.sessionStorage.getItem(k) ?? "";
  } catch {
    return "";
  }
}
export function writeDraft(k: string, t: string) {
  if (t) drafts.set(k, t);
  else drafts.delete(k);
  try {
    if (t.trim()) window.sessionStorage.setItem(k, t.slice(0, 10_000));
    else window.sessionStorage.removeItem(k);
  } catch {
    /* private mode or full: the in-memory copy still holds it for this visit */
  }
}
