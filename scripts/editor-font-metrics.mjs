// R1563: the Editor's font metrics. Reads the advance width of every character in the fonts the Editor ships and
// writes lib/editor/font-metrics.json, the table lib/editor/text-core.ts breaks lines with. The browser preview and
// the server export both read that table (no font parsing at run time), so a line breaks at the same word in both.
//
// Run after adding or replacing a font file:  bun scripts/editor-font-metrics.mjs
// Then add the file to FONT_FILES in lib/editor/text-core.ts (and its family to FONTS in lib/editor/doc-core.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import fontkit from "@pdf-lib/fontkit";

const root = resolve(import.meta.dirname, "..");
/** file -> the folder it lives in. The two Clipper fonts stay where the Clipper reads them. */
const FILES = {
  "Poppins-Regular.ttf": "lib/editor/fonts",
  "Poppins-Medium.ttf": "lib/editor/fonts",
  "Poppins-Bold.ttf": "lib/clipper/fonts",
  "Poppins-Black.ttf": "lib/editor/fonts",
  "BebasNeue-Regular.ttf": "lib/editor/fonts",
  "NotoSansTelugu-Bold.ttf": "lib/clipper/fonts",
};

const out = {};
for (const [file, dir] of Object.entries(FILES)) {
  const font = fontkit.create(readFileSync(resolve(root, dir, file)));
  const cps = [...new Set(font.characterSet)].filter((cp) => cp >= 32 && cp !== 0xfeff).sort((a, b) => a - b);
  // Runs of consecutive code points: [first, width, width, ...]. Widths are in font units (upem to the em).
  const runs = [];
  let run = null;
  let last = -2;
  for (const cp of cps) {
    const g = font.glyphForCodePoint(cp);
    if (!g || g.id === 0) continue;
    const w = Math.round(g.advanceWidth);
    if (cp !== last + 1) runs.push((run = [cp]));
    run.push(w);
    last = cp;
  }
  const space = font.glyphForCodePoint(32);
  out[file] = {
    upem: font.unitsPerEm,
    ascent: Math.round(font.ascent),
    descent: Math.round(font.descent),
    lineGap: Math.round(font.lineGap ?? 0),
    capHeight: Math.round(font.capHeight || font.ascent * 0.7),
    /** A character the font has no glyph for (an emoji, another script) is counted this wide. */
    missing: Math.round(font.unitsPerEm * 0.6),
    space: Math.round(space?.advanceWidth ?? font.unitsPerEm * 0.25),
    runs,
  };
  console.log(`${file}: ${cps.length} characters, ${runs.length} runs, upem ${font.unitsPerEm}, ascent ${out[file].ascent}, descent ${out[file].descent}`);
}
writeFileSync(resolve(root, "lib/editor/font-metrics.json"), JSON.stringify(out) + "\n");
console.log("wrote lib/editor/font-metrics.json");
