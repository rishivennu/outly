import type { Platform } from "../domain";
import type { RewriteAnswer } from "../captions/rewrite-post";
import { languageName } from "../captions/languages";
import { quickFields, type QuickRow } from "../posts/quick-edit";
import { PLATFORM_META } from "../domain";

/** R1628: the rewrite's answer onto an open form (Quick Edit): which rows change, and what to say about the rest. */
export function intoForm(rows: readonly QuickRow[], a: RewriteAnswer): { rows: QuickRow[]; changed: number; say: string | null } {
  if (a.status === "no_words") return { rows: [...rows], changed: 0, say: "There is no caption to rewrite yet. Write a few words first, or use Regenerate." };
  const by = new Map(a.rows.map((r) => [r.platform, r]));
  let changed = 0;
  const next = rows.map((r) => {
    const x = by.get(r.platform);
    if (!x || x.status !== "write") return r;
    changed++;
    return { ...r, body: x.after, ...(x.hashtags && quickFields(r.platform).hashtags ? { hashtags: x.hashtags } : {}) };
  });
  const names = (s: string) => a.rows.filter((r) => r.status === s).map((r) => PLATFORM_META[r.platform as Platform].name);
  const lost = names("failed");
  const same = names("same");
  const to = languageName(a.language);
  const say = lost.length ? `${lost.join(", ")} didn't come out right, so ${lost.length === 1 ? "it keeps its" : "they keep their"} words. Try Rewrite again.` : !changed && same.length ? `${same.length === 1 ? "This caption is" : "These captions are"} already in ${to}.` : null;
  return { rows: next, changed, say };
}
