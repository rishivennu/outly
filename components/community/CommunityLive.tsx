import { Dot as LiveDot } from "@/components/shared/LiveCount";
import { landDots } from "@/lib/marketing/facts-live";
import { MAP_COLS, MAP_ROWS } from "@/lib/marketing/facts-map";
import type { CommunityView, Figure } from "@/lib/community/core";
import f from "@/components/marketing/facts-live.module.css";
import c from "./community.module.css";
import { CommunityRefresh } from "./CommunityRefresh";

function Fig({ fig, label }: { fig: Figure; label: string }) {
  return (
    <li className={c.figure}>
      <p className={`display ${c.figNum}`} data-soft={fig.value === null ? "" : undefined}>
        {fig.text}
      </p>
      <p className={c.figLabel}>{label}</p>
    </li>
  );
}

/**
 * R1479: the studio's Live tab. Real people only (lib/community/core.ts): online now, active today and this week, and
 * a dot per country where someone was active this week. No names, no cities, no invented activity. `view` is null
 * when the numbers couldn't be read; the page then says so and tries again with the next refresh.
 */
export function CommunityLive({ view }: { view: CommunityView | null }) {
  const land = landDots();
  return (
    <div className="page-frame pb-16">
      <header className="mt-8 lg:mt-12">
        <h1 className="display st-title">Live</h1>
        <p className="mt-2 text-[14px] text-muted-foreground">Creators using Outlly right now, around the world. Real accounts only.</p>
      </header>
      <section aria-labelledby="live-headline" className={`mt-6 ${f.panel} ${c.solo}`}>
        <div className={f.mapArea}>
          <div className={`${f.lead} ${c.lead}`}>
            <p className={f.live}>
              <LiveDot />
              Live now
            </p>
            <h2 id="live-headline" className={`display ${c.headline}`} aria-live="polite">
              {view ? view.headline : "Couldn't load the numbers"}
            </h2>
            <p className={c.sub}>{view ? (view.places ?? "Active this week, by country.") : "They'll appear with the next refresh, in about a minute."}</p>
          </div>
          <div className={c.mapBox}>
            <svg viewBox={`-0.5 -0.5 ${MAP_COLS} ${MAP_ROWS}`} className={f.mapSvg} aria-hidden="true" focusable="false">
              <path className={f.runs} d={land.runs} />
              <path d={land.singles} />
            </svg>
            {view?.dots.map((d, i) => (
              <span key={d.cc} className={c.place} data-size={d.size} style={{ left: `${d.x}%`, top: `${d.y}%`, ["--delay" as string]: `${(i % 6) * 0.5}s` }} aria-hidden="true">
                <em />
                <i />
              </span>
            ))}
          </div>
        </div>
        {view && (
          <ul className={c.figures} aria-label="Creators on Outlly">
            <Fig fig={view.online} label="Online now" />
            <Fig fig={view.today} label="Active today" />
            <Fig fig={view.week} label="Active this week" />
          </ul>
        )}
        <p className={c.note}>
          Counts real accounts, updated every minute. Online means active in the last 5 minutes. Under 5 shows as “A few”. Countries come from each person's approximate network location; no names or cities are shown.
        </p>
      </section>
      <CommunityRefresh />
    </div>
  );
}
