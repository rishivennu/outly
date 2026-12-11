/**
 * R1456: the pure maths behind the stacks charts (components/ui/stacks). Layouts, shares and the last-visit rule,
 * kept free of React and the DOM so each one is tested on its own (tests/round-1456-stacks-charts.test.ts).
 *
 * The five charts follow the behaviour documented for the UI Stacks components of the same names (props, keyboard,
 * screen readers, reduced motion). The code is Outlly's own; none of theirs is copied.
 */

/* ---------------------------------- shared --------------------------------- */

/** A share as a short percentage: "42%", "6.8%", "<1%" for a sliver, "0%" for nothing. */
export function pctText(part: number, whole: number): string {
  if (!(whole > 0) || !(part > 0)) return "0%";
  const v = (part / whole) * 100;
  if (v < 1) return "<1%";
  if (v >= 10 || Number.isInteger(Math.round(v * 10) / 10)) return `${Math.round(v)}%`;
  return `${(Math.round(v * 10) / 10).toFixed(1)}%`;
}

/** "+1,240" / "−98" / "0" with a real minus sign, the number part from `format`. */
export function signed(v: number, format: (n: number) => string): string {
  if (v > 0) return `+${format(v)}`;
  if (v < 0) return `\u2212${format(-v)}`;
  return format(0);
}

export const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* --------------------------------- treemap --------------------------------- */

export type Rect = { x: number; y: number; w: number; h: number };
export type TreeDatum = { label: string; value: number; children?: TreeDatum[] };

function worst(areas: number[], side: number) {
  let s = 0;
  let max = 0;
  let min = Infinity;
  for (const a of areas) {
    s += a;
    if (a > max) max = a;
    if (a < min) min = a;
  }
  if (!s || !side) return Infinity;
  const s2 = s * s;
  const w2 = side * side;
  return Math.max((w2 * max) / s2, s2 / (w2 * min));
}

/**
 * Squarified treemap (Bruls, Huizing, van Wijk): rectangles for `values` inside `rect`, as close to square as the
 * order allows. Values are placed biggest first; the result is in the input order. Zero or negative values get an
 * empty rectangle at the corner, so callers can skip them.
 */
export function squarify(values: number[], rect: Rect): Rect[] {
  const out: Rect[] = values.map(() => ({ x: rect.x, y: rect.y, w: 0, h: 0 }));
  const order = values.map((v, i) => ({ v: v > 0 && Number.isFinite(v) ? v : 0, i })).filter((o) => o.v > 0).sort((a, b) => b.v - a.v || a.i - b.i);
  const total = order.reduce((t, o) => t + o.v, 0);
  if (!total || rect.w <= 0 || rect.h <= 0) return out;
  const scale = (rect.w * rect.h) / total;
  const r = { ...rect };
  let row: { a: number; i: number }[] = [];
  const place = () => {
    const s = row.reduce((t, o) => t + o.a, 0);
    if (!s) return;
    if (r.w >= r.h) {
      const cw = s / r.h;
      let y = r.y;
      for (const o of row) {
        const h = o.a / cw;
        out[o.i] = { x: r.x, y, w: cw, h };
        y += h;
      }
      r.x += cw;
      r.w = Math.max(0, r.w - cw);
    } else {
      const rh = s / r.w;
      let x = r.x;
      for (const o of row) {
        const w = o.a / rh;
        out[o.i] = { x, y: r.y, w, h: rh };
        x += w;
      }
      r.y += rh;
      r.h = Math.max(0, r.h - rh);
    }
    row = [];
  };
  for (const o of order) {
    const a = o.v * scale;
    const side = Math.min(r.w, r.h);
    if (!row.length || worst([...row.map((x) => x.a), a], side) <= worst(row.map((x) => x.a), side)) row.push({ a, i: o.i });
    else {
      place();
      row.push({ a, i: o.i });
    }
  }
  place();
  return out;
}

export type Tile = {
  key: string;
  label: string;
  value: number;
  /** The top-level item this tile belongs to (its own label for a top-level tile). */
  group: string;
  parent: string | null;
  /** Rank of the top-level item by value, 0 = biggest. Children share their parent's rank. */
  rank: number;
  /** Position among its siblings by value, 0 = biggest. */
  sub: number;
  rect: Rect;
  leaf: boolean;
};

/**
 * Tiles for a one- or two-level tree. Gaps of `gap` px sit between tiles and never at the outer edge. A top-level
 * item with children becomes a frame with a `header` strip (its name and total) and its children inside; when the
 * frame is too small for that, it is drawn as one plain tile.
 */
export function treemapLayout(data: TreeDatum[], width: number, height: number, opts: { gap?: number; header?: number; pad?: number; minInner?: number } = {}): { tiles: Tile[]; total: number } {
  const gap = opts.gap ?? 3;
  const header = opts.header ?? 26;
  const pad = opts.pad ?? 3;
  const minInner = opts.minInner ?? 28;
  const top = data.map((d) => ({ ...d, total: d.children?.length ? d.children.reduce((t, c) => t + Math.max(0, c.value || 0), 0) : Math.max(0, d.value || 0) }));
  const total = top.reduce((t, d) => t + d.total, 0);
  const tiles: Tile[] = [];
  if (!total || width <= 0 || height <= 0) return { tiles, total };
  const ranks = new Map(top.map((d, i) => ({ d, i })).sort((a, b) => b.d.total - a.d.total || a.i - b.i).map((o, r) => [o.i, r]));
  // Laying out in a box one gap bigger, then trimming every tile by a gap, leaves gaps only between tiles.
  const shrink = (r: Rect): Rect => ({ x: r.x, y: r.y, w: Math.max(0, r.w - gap), h: Math.max(0, r.h - gap) });
  const rects = squarify(top.map((d) => d.total), { x: 0, y: 0, w: width + gap, h: height + gap }).map(shrink);
  top.forEach((d, i) => {
    const rect = rects[i];
    if (!(d.total > 0) || rect.w <= 0 || rect.h <= 0) return;
    const rank = ranks.get(i) ?? i;
    const kids = (d.children ?? []).filter((c) => c.value > 0);
    const inner: Rect = { x: rect.x + pad, y: rect.y + header, w: rect.w - pad * 2, h: rect.h - header - pad };
    const nest = kids.length > 0 && inner.w >= minInner && inner.h >= minInner;
    tiles.push({ key: `t${i}`, label: d.label, value: d.total, group: d.label, parent: null, rank, sub: 0, rect, leaf: !nest });
    if (!nest) return;
    const order = new Map(kids.map((c, j) => ({ c, j })).sort((a, b) => b.c.value - a.c.value || a.j - b.j).map((o, s) => [o.j, s]));
    const kr = squarify(kids.map((c) => c.value), { x: inner.x, y: inner.y, w: inner.w + gap, h: inner.h + gap }).map(shrink);
    kids.forEach((c, j) => {
      if (kr[j].w <= 0 || kr[j].h <= 0) return;
      tiles.push({ key: `t${i}_${j}`, label: c.label, value: c.value, group: d.label, parent: d.label, rank, sub: order.get(j) ?? j, rect: kr[j], leaf: true });
    });
  });
  return { tiles, total };
}

/* ---------------------------------- sankey --------------------------------- */

export type SankeyNode = { id: string; label: string };
export type SankeyLink = { source: string; target: string; value: number };
export type LaidNode = SankeyNode & { col: number; value: number; inValue: number; outValue: number; x: number; y: number; h: number };
export type LaidLink = SankeyLink & { sy: number; ty: number; th: number; path: string };
export type SankeyItem = { type: "node"; id: string } | { type: "link"; source: string; target: string };

/**
 * Columns, bars and ribbons for a flow chart. A node with no incoming flow is in column 0; any other node sits one
 * column right of its furthest source. A node's value is the larger of what flows in and out. Ribbons leave a bar in
 * the order of the nodes they go to and enter one in the order of the nodes they come from, so none cross inside a
 * bar. One scale serves every column, set by the fullest.
 */
export function sankeyLayout(nodes: SankeyNode[], links: SankeyLink[], width: number, height: number, opts: { bar?: number; gap?: number } = {}) {
  const bar = opts.bar ?? 4;
  const gap = opts.gap ?? 12;
  const ids = new Set(nodes.map((n) => n.id));
  const ls = links.filter((l) => l.value > 0 && ids.has(l.source) && ids.has(l.target) && l.source !== l.target);
  const col = new Map(nodes.map((n) => [n.id, 0]));
  // Longest-path columns; the pass count is capped so a cycle in bad data cannot loop forever.
  for (let pass = 0; pass < nodes.length; pass++) {
    let moved = false;
    for (const l of ls) {
      const c = (col.get(l.source) ?? 0) + 1;
      if (c > (col.get(l.target) ?? 0)) {
        col.set(l.target, c);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const sumIn = new Map<string, number>();
  const sumOut = new Map<string, number>();
  for (const l of ls) {
    sumOut.set(l.source, (sumOut.get(l.source) ?? 0) + l.value);
    sumIn.set(l.target, (sumIn.get(l.target) ?? 0) + l.value);
  }
  const laid: LaidNode[] = nodes
    .map((n) => ({ ...n, col: col.get(n.id) ?? 0, inValue: sumIn.get(n.id) ?? 0, outValue: sumOut.get(n.id) ?? 0, value: Math.max(sumIn.get(n.id) ?? 0, sumOut.get(n.id) ?? 0), x: 0, y: 0, h: 0 }))
    .filter((n) => n.value > 0);
  const columns = laid.reduce((m, n) => Math.max(m, n.col + 1), 0);
  const byCol = Array.from({ length: columns }, (_, c) => laid.filter((n) => n.col === c));
  const k = Math.min(...byCol.map((ns) => (ns.length ? Math.max(1, height - gap * (ns.length - 1)) / ns.reduce((t, n) => t + n.value, 0) : Infinity)));
  const scale = Number.isFinite(k) ? k : 0;
  const step = columns > 1 ? (width - bar) / (columns - 1) : 0;
  for (const ns of byCol) {
    const colH = ns.reduce((t, n) => t + n.value * scale, 0) + gap * Math.max(0, ns.length - 1);
    let y = Math.max(0, (height - colH) / 2);
    for (const n of ns) {
      n.x = n.col * step;
      n.y = y;
      n.h = n.value * scale;
      y += n.h + gap;
    }
  }
  const at = new Map(laid.map((n) => [n.id, n]));
  const pos = (id: string) => {
    const n = at.get(id)!;
    return n.col * 1e6 + n.y;
  };
  const outOff = new Map<string, number>();
  const inOff = new Map<string, number>();
  const placed = ls
    .filter((l) => at.has(l.source) && at.has(l.target))
    .map((l, i) => ({ l, i }));
  const sy = new Map<number, number>();
  const ty = new Map<number, number>();
  for (const o of [...placed].sort((a, b) => pos(a.l.source) - pos(b.l.source) || pos(a.l.target) - pos(b.l.target))) {
    const s = at.get(o.l.source)!;
    const off = outOff.get(s.id) ?? 0;
    sy.set(o.i, s.y + off);
    outOff.set(s.id, off + o.l.value * scale);
  }
  for (const o of [...placed].sort((a, b) => pos(a.l.target) - pos(b.l.target) || pos(a.l.source) - pos(b.l.source))) {
    const t = at.get(o.l.target)!;
    const off = inOff.get(t.id) ?? 0;
    ty.set(o.i, t.y + off);
    inOff.set(t.id, off + o.l.value * scale);
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const laidLinks: LaidLink[] = placed.map(({ l, i }) => {
    const s = at.get(l.source)!;
    const t = at.get(l.target)!;
    const th = l.value * scale;
    const x0 = s.x + bar;
    const x1 = t.x;
    const xm = (x0 + x1) / 2;
    const a = sy.get(i)!;
    const b = ty.get(i)!;
    const path = `M${r2(x0)},${r2(a)}C${r2(xm)},${r2(a)} ${r2(xm)},${r2(b)} ${r2(x1)},${r2(b)}L${r2(x1)},${r2(b + th)}C${r2(xm)},${r2(b + th)} ${r2(xm)},${r2(a + th)} ${r2(x0)},${r2(a + th)}Z`;
    return { ...l, sy: a, ty: b, th, path };
  });
  const total = laid.filter((n) => n.col === 0).reduce((t, n) => t + n.value, 0);
  return { nodes: laid, links: laidLinks, columns, total, scale };
}

/** Keyboard order follows the flow: a column's nodes top to bottom, then the ribbons leaving that column. */
export function sankeyOrder(nodes: LaidNode[], links: LaidLink[]): SankeyItem[] {
  const out: SankeyItem[] = [];
  const cols = nodes.reduce((m, n) => Math.max(m, n.col + 1), 0);
  const colOf = new Map(nodes.map((n) => [n.id, n]));
  for (let c = 0; c < cols; c++) {
    const ns = nodes.filter((n) => n.col === c).sort((a, b) => a.y - b.y);
    for (const n of ns) out.push({ type: "node", id: n.id });
    const leaving = links.filter((l) => colOf.get(l.source)?.col === c).sort((a, b) => a.sy - b.sy);
    for (const l of leaving) out.push({ type: "link", source: l.source, target: l.target });
  }
  return out;
}

export const sameItem = (a: SankeyItem | null, b: SankeyItem | null) =>
  !!a && !!b && a.type === b.type && (a.type === "node" ? a.id === (b as { id: string }).id : a.source === (b as { source: string }).source && a.target === (b as { target: string }).target);

/* --------------------------------- funnel ---------------------------------- */

export type FunnelStage = { label: string; value: number };

/** Per stage: its share of the first stage, of the stage before, and what is lost before the next one. */
export function funnelStats(stages: FunnelStage[]) {
  const first = Math.max(0, stages[0]?.value ?? 0);
  const rows = stages.map((s, i) => {
    const prev = i ? Math.max(0, stages[i - 1].value) : null;
    const next = i < stages.length - 1 ? Math.max(0, stages[i + 1].value) : null;
    const v = Math.max(0, s.value);
    return { ...s, value: v, ofFirst: first ? v / first : 0, ofPrev: prev === null ? null : prev ? v / prev : 0, lost: next === null ? null : Math.max(0, v - next), dropNext: next === null ? null : v ? 1 - next / v : 0 };
  });
  let worst = -1;
  for (let i = 0; i < rows.length - 1; i++) if (worst < 0 || (rows[i].dropNext ?? 0) > (rows[worst].dropNext ?? 0)) worst = i;
  const last = rows[rows.length - 1];
  return { rows, conversion: rows.length > 1 && first ? last.value / first : null, worst: worst >= 0 && (rows[worst].dropNext ?? 0) > 0 ? worst : null };
}

/* ----------------------------- since last visit ---------------------------- */

export type DayPoint = { date: string; value: number };
/** What the browser keeps per chart: the day of this visit, the visit day before it, and whether its changes were marked seen. */
export type VisitState = { cur: string; prev: string | null; seen: boolean };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Today's visit, given what was stored. A new day moves the stored day back to `prev` and clears "seen"; the same day
 * (or a clock that went backwards) keeps everything. Day strings compare as text (YYYY-MM-DD).
 */
export function nextVisit(stored: unknown, today: string): VisitState {
  const s = stored as Partial<VisitState> | null;
  if (!s || typeof s.cur !== "string" || !DAY.test(s.cur)) return { cur: today, prev: null, seen: false };
  const prev = typeof s.prev === "string" && DAY.test(s.prev) ? s.prev : null;
  if (s.cur >= today) return { cur: s.cur, prev, seen: !!s.seen };
  return { cur: today, prev: s.cur, seen: false };
}

/**
 * Where the last visit falls in the series: the last point on or before that day. A visit older than the first point
 * is pinned to it and marked `clamped`; no visit, or one on the newest day, gives null.
 */
export function visitIndex(data: DayPoint[], visit: string | null): { index: number; clamped: boolean } | null {
  if (!visit || data.length < 2) return null;
  const lastDate = data[data.length - 1].date.slice(0, 10);
  if (visit >= lastDate) return null;
  if (visit < data[0].date.slice(0, 10)) return { index: 0, clamped: true };
  let idx = 0;
  for (let i = 0; i < data.length; i++) if (data[i].date.slice(0, 10) <= visit) idx = i;
  return { index: idx, clamped: false };
}

/** How far the newest value moved: from the day before ("today"), or from the visit point ("since"). */
export function movement(data: DayPoint[], view: "today" | "since", index: number | null): number {
  const n = data.length;
  if (n < 2) return 0;
  const from = view === "since" && index !== null ? index : n - 2;
  return data[n - 1].value - data[from].value;
}

/** A running total of a daily series, for charts that show a level ("views so far") rather than a day's count. */
export function runningTotal(data: DayPoint[]): DayPoint[] {
  let t = 0;
  return data.map((d) => ({ date: d.date, value: (t += d.value) }));
}

/** Sum of the daily values after `index`, up to and including the newest day. */
export const sumAfter = (values: number[], index: number) => values.slice(index + 1).reduce((t, v) => t + v, 0);

/* ---------------------------------- globe ---------------------------------- */

const RAD = Math.PI / 180;

/** The turn (yaw) and tilt that bring a latitude and longitude to the centre of the globe, facing you. */
export const facing = (lat: number, lon: number) => ({ yaw: -lon * RAD, tilt: clampNum(lat * RAD, -1.2, 1.2) });

/** Unit vector for a point; the same axes as the waitlist globe kit (components/waitlist/globe/core.ts). */
export function vec(lat: number, lon: number): [number, number, number] {
  const p = lat * RAD;
  const l = lon * RAD;
  return [Math.cos(p) * Math.sin(l), Math.sin(p), Math.cos(p) * Math.cos(l)];
}

/**
 * Points along the great circle from a to b, lifted off the surface in the middle (by `lift` times the radius at the
 * top of the arc) so long routes read as arcs. Returns `steps + 1` points.
 */
export function greatArc(a: [number, number, number], b: [number, number, number], steps = 40, lift = 0.18): [number, number, number][] {
  const dot = clampNum(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1);
  const w = Math.acos(dot);
  const sw = Math.sin(w);
  const h = lift * (w / Math.PI) + 0.02;
  const out: [number, number, number][] = [];
  for (let s = 0; s <= steps; s++) {
    const f = s / steps;
    const p1 = sw > 1e-6 ? Math.sin((1 - f) * w) / sw : 1 - f;
    const p2 = sw > 1e-6 ? Math.sin(f * w) / sw : f;
    const up = 1 + h * Math.sin(Math.PI * f);
    out.push([(a[0] * p1 + b[0] * p2) * up, (a[1] * p1 + b[1] * p2) * up, (a[2] * p1 + b[2] * p2) * up]);
  }
  return out;
}
