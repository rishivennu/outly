import { Fragment, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { COLLAGE_LETTERS, COLLAGE_PAD, COLLAGE_STICKERS, stickerSizes, stickerSrcSet, type CollageSticker } from "@/lib/welcome-collage";

/** Phones set the word on two rows, WEL / COME: the break goes before this letter. */
const BREAK_AT = 3;
const vars = (v: Record<string, string | number>) => v as CSSProperties;

function Sticker({ s, j }: { s: CollageSticker; j: number }) {
  const [x, y, w, r] = s.desk;
  const p = s.phone;
  const spot = { "--x": `${x}%`, "--y": `${y}%`, "--sw": w, "--r": `${r}deg`, "--j": j };
  const phone: Record<string, string | number> = p ? { "--mx": `${p[0]}%`, "--my": `${p[1]}%`, "--msw": p[2], "--mr": `${p[3]}deg` } : {};
  return (
    // eslint-disable-next-line @next/next/no-img-element -- fixed-size local art, no optimiser round trip on launch
    <img
      className={cn("wc-s", !p && "wc-desk", s.under && "wc-under")}
      style={vars({ ...spot, ...phone })}
      src={`/brand/welcome/stk-${s.name}-240.webp`}
      srcSet={stickerSrcSet(s.name)}
      sizes={stickerSizes(s)}
      width={s.w}
      height={s.h}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
    />
  );
}

/**
 * The welcome screen's art (R1389, replacing the R1180 characters): a torn strip of ruled paper taped down, WELCOME in
 * cut-paper chips and Volume One stickers around it (data in lib/welcome-collage.ts, layout and motion in globals.css
 * .wc-*). Pure decoration, hidden from screen readers: the greeting under it says the words.
 *
 * The stickers are lazy on purpose: the welcome is in every studio page's HTML but shows once per entry, and a lazy
 * image under display: none is never fetched (an eager one is, and React preloads it in <head> too). When the head
 * script decides to show the welcome it preloads them itself (lib/pwa-welcome.ts), so they still arrive first.
 */
export function WelcomeCollage() {
  const under = COLLAGE_STICKERS.flatMap((s, j) => (s.under ? [<Sticker key={s.name} s={s} j={j} />] : []));
  const over = COLLAGE_STICKERS.flatMap((s, j) => (s.under ? [] : [<Sticker key={s.name} s={s} j={j} />]));
  return (
    <div className="wc-stage" aria-hidden="true">
      <div className="wc-band">
        <i className="wc-tape wc-tape-1" />
        <i className="wc-tape wc-tape-2" />
      </div>
      {under}
      <div className="wc-word">
        {COLLAGE_LETTERS.map((g, i) => {
          const box = { w: g.w + 2 * COLLAGE_PAD, h: g.h + 2 * COLLAGE_PAD };
          const look = { "--w": box.w, "--r": `${g.rot}deg`, "--dy": g.dy, "--i": i, "--f": `var(--c-${g.fill})`, "--o": `var(--c-${g.line})`, "--k": `var(--c-${g.card})` };
          return (
            <Fragment key={i}>
              {i === BREAK_AT && <i className="wc-br" />}
              <span className="wc-l" style={vars(look)}>
                <svg viewBox={`${-COLLAGE_PAD} ${-COLLAGE_PAD} ${box.w} ${box.h}`} width={box.w} height={box.h} focusable="false">
                  <path className="wc-chip" d={g.chip} />
                  <path className="wc-g" d={g.d} />
                </svg>
              </span>
            </Fragment>
          );
        })}
      </div>
      {over}
    </div>
  );
}
