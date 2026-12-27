import type { Platform } from "../contract";
import type { DiagnoseAsk } from "../diagnose-core";
import { platformsIn } from "../intent-core";

/**
 * R1595 (spec 13, REVIEW2 S2): what a performance question asks for. "Which of my posts are underperforming?" is a
 * ranking of the weakest by their numbers, never a list of every post. Pure.
 */
export type AnalyticsAsk = DiagnoseAsk & { platforms: Platform[] | null };

const WORST = /\bunder-?perform\w*|\bweak(?:est)?\b|\bworst\b|\bflop\w*|\blowest\b|\bleast[- ](?:viewed|watched|liked|popular)\b|\b(?:low|fewest|fewer|few|less) (?:views|reach|engagement|likes)\b|\bnot (?:doing|performing) (?:well|good)\b|\bdoing (?:badly|bad|poorly)\b/;
const WHY = /\bwhy\b|\bwhat'?s wrong\b|\bwhat is wrong\b|\bexplain\b|\bdiagnos\w*/;
const MORE = /\bhow (?:can|do|could|should) (?:i|we)\b[^.?!]{0,40}\b(?:get|gain|grow|increase|boost|improve|raise)\b/;
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

export function analyticsAskOf(text: string, o: { platforms?: Platform[] | null } = {}): AnalyticsAsk {
  const s = text.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const focus: DiagnoseAsk["focus"] = WHY.test(s) ? "why" : WORST.test(s) ? "worst" : MORE.test(s) ? "more" : "worst";
  const m = s.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b(?= [a-z]*\s*(?:posts?|videos?|reels?|shorts|weakest|worst|lowest))/);
  const n = m ? (/^\d+$/.test(m[1]!) ? Number(m[1]) : NUM[m[1]!]!) : null;
  const video = /\b(?:videos?|reels?|shorts)\b/.test(s) && !/\bposts?\b/.test(s);
  return { focus, limit: focus === "worst" && n && n >= 1 ? Math.min(n, 10) : null, platforms: o.platforms?.length ? o.platforms : platformsIn(text).length ? platformsIn(text) : null, format: video ? "video" : null };
}
