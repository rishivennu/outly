/**
 * R1547: caption quality, added up from CaptionSignal rows for the admin page. "Kept as written" is the number that
 * matters most: the share of Outlly captions that went out without the creator changing a word. Pure: tested in
 * tests/round-1546-caption-quality.test.ts.
 */
import { GOLDEN } from "./golden-captions";
import { copyProblem } from "./caption-guard-core";
import { scoreCaption } from "./eval-core";

export interface SignalRow {
  kind: string;
  model: string | null;
  aiKey: string | null;
  reason: string | null;
  editRatio: number | null;
  cliches: number;
  surface: string;
}

export interface ModelQuality {
  model: string;
  generated: number;
  launched: number;
  /** Percentages, null when there is nothing to divide by (never a made-up 0). */
  kept: number | null;
  edited: number | null;
  replaced: number | null;
  redo: number | null;
  cliche: number | null;
  /** Average share of words changed in the launches that were edited or replaced. */
  avgEdit: number | null;
}

export interface QualitySummary extends Omit<ModelQuality, "model"> {
  regenerated: number;
  reasons: { reason: string; n: number }[];
  byModel: ModelQuality[];
  bySurface: { surface: string; n: number }[];
}

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : null);

function rollup(rows: readonly SignalRow[]): Omit<ModelQuality, "model"> & { regenerated: number } {
  const gen = rows.filter((r) => r.kind === "generated");
  const redo = rows.filter((r) => r.kind === "regenerated");
  const launches = rows.filter((r) => r.kind === "published" || r.kind === "edited" || r.kind === "replaced");
  const changed = launches.filter((r) => r.kind !== "published" && typeof r.editRatio === "number");
  return {
    generated: gen.length,
    regenerated: redo.length,
    launched: launches.length,
    kept: pct(launches.filter((r) => r.kind === "published").length, launches.length),
    edited: pct(launches.filter((r) => r.kind === "edited").length, launches.length),
    replaced: pct(launches.filter((r) => r.kind === "replaced").length, launches.length),
    redo: pct(redo.length, gen.length),
    cliche: pct(gen.filter((r) => r.cliches > 0).length, gen.length),
    avgEdit: changed.length ? Math.round((changed.reduce((s, r) => s + (r.editRatio ?? 0), 0) / changed.length) * 100) : null,
  };
}

export function summarize(rows: readonly SignalRow[]): QualitySummary {
  // A launch or a redo has no model of its own: it is the model that wrote that caption (matched by its key).
  const modelOf = new Map<string, string>();
  for (const r of rows) if (r.kind === "generated" && r.aiKey && r.model && !modelOf.has(r.aiKey)) modelOf.set(r.aiKey, r.model);
  const withModel = rows.map((r) => ({ ...r, model: r.model ?? (r.aiKey ? modelOf.get(r.aiKey) ?? null : null) }));
  const models = [...new Set(withModel.map((r) => r.model ?? "unknown"))];
  const byModel = models
    .map((m) => ({ model: m, ...rollup(withModel.filter((r) => (r.model ?? "unknown") === m)) }))
    .filter((m) => m.generated + m.launched > 0)
    .sort((a, b) => b.generated + b.launched - (a.generated + a.launched))
    .map(({ regenerated: _r, ...m }) => m);
  const reasons = new Map<string, number>();
  for (const r of rows) if (r.kind === "regenerated") reasons.set(r.reason ?? "none", (reasons.get(r.reason ?? "none") ?? 0) + 1);
  const surfaces = new Map<string, number>();
  for (const r of rows) if (r.kind === "generated") surfaces.set(r.surface, (surfaces.get(r.surface) ?? 0) + 1);
  return {
    ...rollup(rows),
    reasons: [...reasons.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n),
    byModel,
    bySurface: [...surfaces.entries()].map(([surface, n]) => ({ surface, n })).sort((a, b) => b.n - a.n),
  };
}

/** R1546: the golden set against today's guard and scorer. */
export function goldenReport() {
  let caught = 0;
  let generic = 0;
  let passed = 0;
  let ranked = 0;
  const misses: string[] = [];
  for (const c of GOLDEN) {
    const ctx = { sources: [c.source] };
    const good = scoreCaption(c.good, ctx).score;
    if (!copyProblem([c.good], ctx)) passed++;
    else misses.push(`${c.id}: good caption turned down`);
    for (const g of c.generic) {
      generic++;
      if (copyProblem([g], ctx)) caught++;
      else misses.push(`${c.id}: generic caption let through`);
      if (scoreCaption(g, ctx).score < good) ranked++;
    }
  }
  return { cases: GOLDEN.length, good: GOLDEN.length, passed, generic, caught, ranked, misses };
}
