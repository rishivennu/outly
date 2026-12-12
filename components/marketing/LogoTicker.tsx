import { PLATFORM_META, type Platform } from "@/lib/domain";
import { liveNow } from "@/lib/social/registry";
import { INTEGRATIONS, platformAvailability, publicLive } from "@/lib/marketing/product";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";

/**
 * "Publishes to" logo ticker under the hero (10-16): every platform's own logo (R1210) and its name in one quiet
 * grey, drifting left. Supported destinations come first, followed by access-limited and pending destinations.
 * Screen readers get one plain list; the moving copies are aria-hidden. Hover pauses it, and with
 * reduced motion it stops and wraps as a centred row (globals.css .lt-*).
 */
export async function LogoTicker({ configured }: { configured?: readonly Platform[] } = {}) {
  const keyed = configured ?? await liveNow();
  const live = publicLive(keyed);
  const list = INTEGRATIONS.map(({ platform }) => platform).sort((a, b) => Number(live.includes(b)) - Number(live.includes(a)));
  const labels = new Map(list.filter((p) => !live.includes(p)).map((p) => [p, platformAvailability(p, keyed).label]));
  const Item = ({ p }: { p: Platform }) => (
    <li className="lt-item">
      <PlatformGlyph platform={p} className="h-[22px] w-[22px] shrink-0" />
      <span className="text-[17px] font-semibold tracking-tight">{PLATFORM_META[p].name}</span>
      {labels.has(p) && <span className="lt-soon">{labels.get(p)}</span>}
    </li>
  );
  // Enough copies that one half is always wider than a large screen; the track moves by exactly one half.
  const half = [...list, ...list];
  return (
    <section aria-labelledby="lt-h" className="lt mx-auto w-full max-w-[1180px] px-5 pb-2 pt-16 sm:pt-20">
      <h2 id="lt-h" className="text-center text-[12px] font-semibold text-muted-foreground">
        Publishing destinations
      </h2>
      <ul className="sr-only">
        {list.map((p) => (
          <li key={p}>{PLATFORM_META[p].name}{labels.has(p) ? ` (${labels.get(p)})` : ""}</li>
        ))}
      </ul>
      <div className="lt-viewport mt-4" aria-hidden="true">
        <div className="lt-track">
          {[0, 1].map((k) => (
            <ul key={k} className="lt-half">
              {half.map((p, i) => <Item key={`${k}-${i}`} p={p} />)}
            </ul>
          ))}
        </div>
      </div>
    </section>
  );
}
