import { Shell, SectionHead } from "./bits";
import { Reveal } from "./Reveal";
import { FactsFeed, FactsHere, FactsStage } from "./FactsLiveFx";
import { Dot } from "@/components/shared/LiveCount";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { ACCESS_LIMITED_LINE, LIMITED_EXTRA } from "@/lib/marketing/product";
import { FACT_TILES, feedRows, landDots } from "@/lib/marketing/facts-live";
import { MAP_COLS, MAP_ROWS } from "@/lib/marketing/facts-map";
import s from "./facts-live.module.css";

/** A number on wheels: each digit rolls to its place on its own reel once the panel is in view (FactsStage). */
function Wheels({ value, className }: { value: number; className?: string }) {
  const digits = String(value).split("");
  return (
    <span className={`${s.wheels} ${className ?? ""}`}>
      <span className="sr-only">{value}</span>
      <span className={s.wheelRow} aria-hidden="true">
        {digits.map((d, i) => (
          <span key={i} className={s.wheel}>
            <span className={s.reel} style={{ ["--d" as string]: Number(d), ["--i" as string]: i }}>
              {Array.from({ length: 10 }, (_, k) => (
                <span key={k}>{k}</span>
              ))}
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}

const names = (xs: readonly Platform[]) => {
  const n = xs.map((p) => PLATFORM_META[p].name);
  return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};

/**
 * R1472: "Product facts", Charcoal UI's Stats Live look (dark panel, dotted world map, a live dot, numbers that roll
 * into place, a feed column) with facts in place of activity. `live` is publicLive() and `keyed` is liveNow(), the same
 * reads the hero ticker makes, so the platform count and list always match the rest of the page. The only moving
 * "live" thing is the visitor's own clock. No usage counts, no simulated events.
 */
export function FactsLive({ live, keyed }: { live: readonly Platform[]; keyed: readonly Platform[] }) {
  const rows = feedRows(live, keyed);
  const dots = landDots();
  const limitedShown = LIMITED_EXTRA.some((p) => !live.includes(p));
  const xPaid = live.includes("x");
  return (
    <section id="facts" className="scroll-mt-24 py-16 sm:py-20" aria-labelledby="facts-title">
      <Shell>
        <SectionHead
          id="facts-title"
          eyebrow="By the numbers"
          title="One upload, made for every platform."
          body="Every number here is read from the product itself, so it changes when Outlly does."
        />
        <Reveal className="mt-10">
          <FactsStage className={s.panel}>
            <div className={s.mapArea}>
              <div className={s.lead}>
                <p className={s.live}>
                  <Dot />
                  Live today
                </p>
                <p className={s.big}>
                  <Wheels value={live.length} className={`display ${s.bigNum}`} />
                  <span className={s.bigLabel}>{live.length === 1 ? "platform" : "platforms"} from one upload</span>
                </p>
                <p className="sr-only">Publishing today: {names(live)}.</p>
                <ul className={s.glyphs} aria-hidden="true">
                  {live.map((p) => (
                    <li key={p} title={PLATFORM_META[p].name}>
                      <PlatformGlyph platform={p} surface="dark" className={s.glyph} />
                    </li>
                  ))}
                </ul>
              </div>
              <div className={s.map}>
                <svg viewBox={`-0.5 -0.5 ${MAP_COLS} ${MAP_ROWS}`} className={s.mapSvg} aria-hidden="true" focusable="false">
                  <path className={s.runs} d={dots.runs} />
                  <path d={dots.singles} />
                </svg>
                <FactsHere line="Your calendar and queue run on your own time zone." />
              </div>
            </div>
            <FactsFeed rows={rows} title="What each platform gets" />
            <ul className={s.tiles}>
              {FACT_TILES.map((t) => (
                <li key={t.label} className={s.tile}>
                  <p className={s.tileNum}>
                    <Wheels value={t.value} className="display" />
                    {t.unit && <span className={s.tileUnit}>{t.unit}</span>}
                  </p>
                  <p className={s.tileLabel}>{t.label}</p>
                </li>
              ))}
            </ul>
            <p className={s.foot}>
              {xPaid && <>X publishing is on paid plans. </>}
              {limitedShown && ACCESS_LIMITED_LINE}
            </p>
          </FactsStage>
        </Reveal>
      </Shell>
    </section>
  );
}
