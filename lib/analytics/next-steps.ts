import type { Trend } from "./trend";

/**
 * R1514 "What to do next" on the Analytics overview. Pure and rule based: every step is worked out from the
 * numbers already on the page (the same trend(), lead platform, best weekday and standout the cards show) and
 * names the figure behind it, so nothing reads as a guess. With no pattern in the numbers there are no steps;
 * the card says so rather than inventing advice.
 */
export interface NextStep {
  id: string;
  title: string;
  /** The real numbers behind the step. */
  why: string;
  action: { label: string; href: string };
}

export interface NextFacts {
  viewsTrend: Trend;
  /** Engagement change in points (pointsTrend), or a reason there is none. */
  engagementTrend: Trend;
  rangePhrase: string;
  lead: { platform: string; name: string; share: number } | null;
  bestDay: string | null;
  bestDayLift: number | null;
  top: { postId: string; title: string; views: number; name: string; vsAverage: number | null } | null;
  /** Connected platforms Outlly reads per-post views on, with none from posts published through Outlly in this range. */
  quiet: { platform: string; name: string }[];
  posts: number;
}

const pct = (n: number) => `${Math.round(Math.abs(n))}%`;
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));
const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function nextSteps(f: NextFacts, max = 3): NextStep[] {
  const out: NextStep[] = [];
  const v = f.viewsTrend.kind === "change" ? f.viewsTrend.pct : null;
  const e = f.engagementTrend.kind === "change" ? f.engagementTrend.pct : null;

  if (v !== null && v <= -10) {
    out.push({ id: "views-down", title: `Views are down ${pct(v)}`, why: `${pct(v)} fewer views ${f.rangePhrase} than in the period before.`, action: { label: "See your best times", href: "/analytics?view=best-time" } });
  }
  if (f.bestDay && f.bestDayLift !== null && f.bestDayLift >= 1.2) {
    out.push({ id: "best-day", title: `Post on ${f.bestDay}s`, why: `${f.bestDay}s brought ${f.bestDayLift.toFixed(1)} times the views of a usual day ${f.rangePhrase}.`, action: { label: "Plan a post", href: "/create" } });
  }
  if (f.top && f.top.vsAverage !== null && f.top.vsAverage >= 25) {
    out.push({ id: "repeat-top", title: `Make more like "${clip(f.top.title)}"`, why: `${pct(f.top.vsAverage)} above your average, on ${f.top.name}.`, action: { label: "Open the post", href: `/content?open=${encodeURIComponent(f.top.postId)}` } });
  }
  if (e !== null && e <= -1) {
    out.push({ id: "eng-down", title: "Engagement slipped", why: `${Math.abs(e) >= 10 ? Math.round(Math.abs(e)) : Math.abs(e).toFixed(1)} points lower than the period before.`, action: { label: "See what worked", href: "/analytics?view=content" } });
  }
  if (f.lead) {
    out.push({ id: "lead", title: `${f.lead.name} carries your reach`, why: `${f.lead.share}% of your views ${f.rangePhrase} came from ${f.lead.name}.`, action: { label: `Open ${f.lead.name}`, href: `/analytics/${f.lead.platform}` } });
  }
  if (f.quiet.length) {
    const names = list(f.quiet.map((q) => q.name));
    out.push({ id: "quiet", title: `Nothing landed on ${names} yet`, why: `Connected, but no views from posts published through Outlly ${f.rangePhrase}.`, action: { label: "Create a post", href: "/create" } });
  }
  if (v !== null && v >= 10) {
    out.push({ id: "views-up", title: `Views are up ${pct(v)}`, why: `${pct(v)} more views than the period before, from ${f.posts} ${f.posts === 1 ? "post" : "posts"}.`, action: { label: "See what worked", href: "/analytics?view=content" } });
  }
  return out.slice(0, max);
}
