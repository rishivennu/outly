import { TAGLINE } from "./product";
import { cardFontSize, cardNote } from "./og-card";

/*
 * R1367: the brand card every share picture is drawn on (app/og/[name]/route.tsx for the listed pages,
 * app/og/blog/[slug]/route.tsx for blog articles). One drawing, so the two cannot look different.
 * Plain inline styles only: next/og draws from a small subset of CSS, and every box with more than one child
 * needs display flex.
 */

const INK = "#0c0c0e";
const PAPER = "#f7f4ec";
const MUTED = "#a8a39a";
const LIME = "#c6f432";

/** A week at the edge, a day in the browser: a picture changes only when the page's own headline does. */
export const CARD_CACHE = "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800";

export function brandCard({ title, note, tag }: { title: string; note: string; tag: string }) {
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: INK, color: PAPER, padding: "64px 80px", fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div style={{ width: 52, height: 52, borderRadius: 16, background: LIME, display: "flex" }} />
          <div style={{ fontSize: 40, fontWeight: 600, letterSpacing: "-0.04em" }}>outlly</div>
        </div>
        <div style={{ display: "flex", border: "1px solid #2a2a30", borderRadius: 999, padding: "10px 24px", fontSize: 24, color: MUTED }}>{tag}</div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div style={{ fontSize: cardFontSize(title), fontWeight: 700, letterSpacing: "-0.045em", lineHeight: 1.04, maxWidth: 1020 }}>{title}</div>
        <div style={{ fontSize: 30, color: MUTED, maxWidth: 940, lineHeight: 1.35 }}>{cardNote(note)}</div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 26 }}>
        <div style={{ display: "flex", color: MUTED }}>outlly.com</div>
        <div style={{ display: "flex", background: LIME, color: INK, borderRadius: 999, padding: "10px 24px", fontWeight: 600 }}>{TAGLINE}</div>
      </div>
    </div>
  );
}
