import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Face } from "../auto-reframe-core";
import { type Classifier, clusterDetections, runCascade, unpackCascade } from "./pico";

let cascade: Classifier | null = null;

/** The pico face cascade, read from the repo once per process (the Docker image copies the whole tree to /app). */
export function faceCascade(): Classifier {
  if (!cascade) cascade = unpackCascade(new Uint8Array(readFileSync(join(process.cwd(), "lib", "clipper", "face", "facefinder"))));
  return cascade;
}

/** Faces in one grayscale frame (w x h, one byte a pixel), smallest face a sixteenth of the long side. */
export function detectFaces(px: Uint8Array, w: number, h: number): Face[] {
  const short = Math.min(w, h);
  const raw = runCascade({ pixels: px, nrows: h, ncols: w, ldim: w }, faceCascade(), {
    shiftfactor: 0.1,
    minsize: Math.max(16, Math.round(Math.max(w, h) / 16)),
    maxsize: short,
    scalefactor: 1.1,
  });
  return clusterDetections(raw, 0.2).map(([r, c, s, q]) => ({ x: c / w, y: r / h, s: s / h, q }));
}
