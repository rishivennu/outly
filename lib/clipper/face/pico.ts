/*
 * TypeScript port of pico.js by Nenad Markus (https://github.com/nenadmarkus/picojs), MIT licence, see ./LICENSE.
 * Method: Markus et al., "Object Detection with Pixel Intensity Comparisons Organized in Decision Trees".
 * Changes from the original: typed arrays, no globals, a detection joins one cluster only, the detection memory
 * helper is left out.
 */

export interface GrayImage {
  pixels: Uint8Array;
  nrows: number;
  ncols: number;
  ldim: number;
}

export interface CascadeParams {
  shiftfactor: number;
  minsize: number;
  maxsize: number;
  scalefactor: number;
}

/** [row, col, size, score] of one detection, in pixels of the scanned image. */
export type Detection = [number, number, number, number];

export type Classifier = (r: number, c: number, s: number, pixels: Uint8Array, ldim: number) => number;

export function unpackCascade(bytes: Uint8Array): Classifier {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The first 8 bytes are the cascade version and training data.
  let p = 8;
  const tdepth = view.getInt32(p, true);
  p += 4;
  const ntrees = view.getInt32(p, true);
  p += 4;
  const leaves = 2 ** tdepth;
  if (tdepth < 1 || tdepth > 12 || ntrees < 1 || p + ntrees * (4 * leaves - 4 + 4 * leaves + 4) > bytes.byteLength) {
    throw new Error("Not a pico cascade file.");
  }
  const tcodes = new Int8Array(ntrees * 4 * leaves);
  const tpreds = new Float32Array(ntrees * leaves);
  const thresh = new Float32Array(ntrees);
  for (let t = 0; t < ntrees; t++) {
    // Node 0 is unused: the tree is stored from index 1, four signed bytes per binary test.
    const codes = 4 * leaves - 4;
    for (let k = 0; k < codes; k++) tcodes[t * 4 * leaves + 4 + k] = (bytes[p + k] << 24) >> 24;
    p += codes;
    for (let i = 0; i < leaves; i++) {
      tpreds[t * leaves + i] = view.getFloat32(p, true);
      p += 4;
    }
    thresh[t] = view.getFloat32(p, true);
    p += 4;
  }

  return function classifyRegion(r, c, s, pixels, ldim) {
    r = 256 * r;
    c = 256 * c;
    let root = 0;
    let o = 0;
    for (let i = 0; i < ntrees; i++) {
      let idx = 1;
      for (let j = 0; j < tdepth; j++) {
        const q = root + 4 * idx;
        const a = pixels[((r + tcodes[q] * s) >> 8) * ldim + ((c + tcodes[q + 1] * s) >> 8)];
        const b = pixels[((r + tcodes[q + 2] * s) >> 8) * ldim + ((c + tcodes[q + 3] * s) >> 8)];
        idx = 2 * idx + (a <= b ? 1 : 0);
      }
      o += tpreds[leaves * i + idx - leaves];
      if (o <= thresh[i]) return -1;
      root += 4 * leaves;
    }
    return o - thresh[ntrees - 1];
  };
}

export function runCascade(image: GrayImage, classify: Classifier, params: CascadeParams): Detection[] {
  const { pixels, nrows, ncols, ldim } = image;
  const detections: Detection[] = [];
  let scale = params.minsize;
  while (scale <= params.maxsize) {
    const step = Math.max(params.shiftfactor * scale, 1) >> 0;
    const offset = (scale / 2 + 1) >> 0;
    for (let r = offset; r <= nrows - offset; r += step) {
      for (let c = offset; c <= ncols - offset; c += step) {
        const q = classify(r, c, scale, pixels, ldim);
        if (q > 0) detections.push([r, c, scale, q]);
      }
    }
    scale *= params.scalefactor;
  }
  return detections;
}

function iou(a: Detection, b: Detection) {
  const overr = Math.max(0, Math.min(a[0] + a[2] / 2, b[0] + b[2] / 2) - Math.max(a[0] - a[2] / 2, b[0] - b[2] / 2));
  const overc = Math.max(0, Math.min(a[1] + a[2] / 2, b[1] + b[2] / 2) - Math.max(a[1] - a[2] / 2, b[1] - b[2] / 2));
  return (overr * overc) / (a[2] * a[2] + b[2] * b[2] - overr * overc);
}

/** Non-maximum suppression: overlapping raw detections become one, with the summed score. */
export function clusterDetections(input: Detection[], iouThreshold: number): Detection[] {
  const dets = [...input].sort((a, b) => b[3] - a[3]);
  const taken = new Uint8Array(dets.length);
  const clusters: Detection[] = [];
  for (let i = 0; i < dets.length; i++) {
    if (taken[i]) continue;
    let r = 0;
    let c = 0;
    let s = 0;
    let q = 0;
    let n = 0;
    for (let j = i; j < dets.length; j++) {
      if (!taken[j] && iou(dets[i], dets[j]) > iouThreshold) {
        taken[j] = 1;
        r += dets[j][0];
        c += dets[j][1];
        s += dets[j][2];
        q += dets[j][3];
        n++;
      }
    }
    clusters.push([r / n, c / n, s / n, q]);
  }
  return clusters;
}
