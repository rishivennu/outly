"use client";
import { fontFaceCss } from "@/lib/editor/text-core";

/**
 * R1563: the Editor's font files for the preview. A text clip is drawn from an SVG used as an image, and an image
 * can't reach the page's fonts, so each file a clip needs is fetched once and put inside the SVG as a data: URL.
 * These are the same files the export installs (lib/editor/fonts and lib/clipper/fonts), so both draw the same shapes.
 *
 * The bundler turns each `new URL(file, import.meta.url)` into a hashed static file; nothing is fetched until a text
 * clip uses that font. When a file can't be had the text is still drawn, in the device's own font, and the line
 * breaks stay the same (they come from the widths table, not from the font file).
 */
const SOURCES: Record<string, () => URL> = {
  "Poppins-Regular.ttf": () => new URL("../../lib/editor/fonts/Poppins-Regular.ttf", import.meta.url),
  "Poppins-Medium.ttf": () => new URL("../../lib/editor/fonts/Poppins-Medium.ttf", import.meta.url),
  "Poppins-Bold.ttf": () => new URL("../../lib/clipper/fonts/Poppins-Bold.ttf", import.meta.url),
  "Poppins-Black.ttf": () => new URL("../../lib/editor/fonts/Poppins-Black.ttf", import.meta.url),
  "BebasNeue-Regular.ttf": () => new URL("../../lib/editor/fonts/BebasNeue-Regular.ttf", import.meta.url),
  "NotoSansTelugu-Bold.ttf": () => new URL("../../lib/clipper/fonts/NotoSansTelugu-Bold.ttf", import.meta.url),
};

const data = new Map<string, string>();
const failed = new Set<string>();
const pending = new Map<string, Promise<void>>();

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function fetchFont(file: string): Promise<void> {
  const src = SOURCES[file];
  if (!src) return void failed.add(file);
  try {
    const res = await fetch(src().toString(), { cache: "force-cache" });
    if (!res.ok) throw new Error(String(res.status));
    data.set(file, `data:font/ttf;base64,${toBase64(await res.arrayBuffer())}`);
  } catch {
    failed.add(file);
  }
}

/** True when every file is in hand (or known to be missing), so a picture made now will not change later. */
export const fontsReady = (files: readonly string[]) => files.every((f) => data.has(f) || failed.has(f));

/** Fetches the files that are not in hand yet. Resolves when all of them are settled. */
export function loadFonts(files: readonly string[]): Promise<void> {
  return Promise.all(
    files
      .filter((f) => !data.has(f) && !failed.has(f))
      .map((f) => {
        let p = pending.get(f);
        if (!p) {
          p = fetchFont(f).finally(() => pending.delete(f));
          pending.set(f, p);
        }
        return p;
      }),
  ).then(() => undefined);
}

/** The @font-face rules to put inside a text clip's SVG. */
export const fontCssFor = (files: readonly string[]) => fontFaceCss(files, (f) => data.get(f));
