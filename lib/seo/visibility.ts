import { z } from "zod";

/** R1370: the AI visibility log. Pure parts, shared by the API, the admin tab and the tests. */
export const ENGINES = [
  { id: "chatgpt", label: "ChatGPT" },
  { id: "gemini", label: "Gemini / Google AI Mode" },
  { id: "perplexity", label: "Perplexity" },
  { id: "copilot", label: "Copilot" },
  { id: "claude", label: "Claude" },
  { id: "brave", label: "Brave" },
] as const;
export type EngineId = (typeof ENGINES)[number]["id"];
export const ACCURACY = [
  { id: "accurate", label: "Accurate" },
  { id: "partly", label: "Partly accurate" },
  { id: "wrong", label: "Wrong" },
] as const;
export const engineLabel = (id: string) => ENGINES.find((e) => e.id === id)?.label ?? id;
export const accuracyLabel = (id: string) => ACCURACY.find((a) => a.id === id)?.label ?? "";

const url = z.string().trim().max(500).url().refine((u) => /^https?:\/\//i.test(u), "Sources must be http or https links.");
export const RunBody = z
  .object({
    question: z.string().trim().min(3).max(300),
    engine: z.enum(ENGINES.map((e) => e.id) as [EngineId, ...EngineId[]]),
    testedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-04."),
    mentioned: z.boolean(),
    accuracy: z.enum(["", "accurate", "partly", "wrong"]),
    features: z.array(z.string().trim().min(1).max(80)).max(30),
    sources: z.array(url).max(30),
    missing: z.string().trim().max(2000),
    note: z.string().trim().max(2000),
  })
  .strict()
  .refine((b) => b.mentioned || b.accuracy === "", { message: "Accuracy only applies when Outlly was mentioned.", path: ["accuracy"] })
  .refine((b) => !b.mentioned || b.accuracy !== "", { message: "Pick how accurate the answer was.", path: ["accuracy"] });
export type RunInput = z.infer<typeof RunBody>;

export type RunView = { id: string; question: string; engine: string; testedAt: string; mentioned: boolean; accuracy: string; features: string[]; sources: string[]; missing: string; note: string; recordedBy: string };

const list = (s: string): string[] => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
export const toView = (r: { id: string; question: string; engine: string; testedAt: Date; mentioned: boolean; accuracy: string; features: string; sources: string; missing: string; note: string; recordedBy: string }): RunView => ({
  ...r,
  testedAt: r.testedAt.toISOString().slice(0, 10),
  features: list(r.features),
  sources: list(r.sources),
});

/** Newest run per question and engine (ties: the later id wins, which is the later entry for cuid). */
export function latestGrid(runs: RunView[]): Map<string, RunView> {
  const m = new Map<string, RunView>();
  for (const r of runs) {
    const k = `${r.question}\u0000${r.engine}`;
    const cur = m.get(k);
    if (!cur || r.testedAt > cur.testedAt || (r.testedAt === cur.testedAt && r.id > cur.id)) m.set(k, r);
  }
  return m;
}
export const gridKey = (question: string, engine: string) => `${question}\u0000${engine}`;

/** Share of runs that mentioned Outlly, per calendar month, oldest first. */
export function mentionRate(runs: RunView[]): { month: string; runs: number; mentioned: number; pct: number }[] {
  const m = new Map<string, { runs: number; mentioned: number }>();
  for (const r of runs) {
    const k = r.testedAt.slice(0, 7);
    const c = m.get(k) ?? { runs: 0, mentioned: 0 };
    c.runs++;
    if (r.mentioned) c.mentioned++;
    m.set(k, c);
  }
  return [...m].sort(([a], [b]) => a.localeCompare(b)).map(([month, c]) => ({ month, ...c, pct: Math.round((c.mentioned / c.runs) * 100) }));
}

const cell = (v: string) => {
  // A leading = + - @ would run as a formula in a spreadsheet.
  const s = /^[=+\-@]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function runsCsv(runs: RunView[]): string {
  const head = ["Date", "Question", "Engine", "Mentioned", "Accuracy", "Features named", "Sources cited", "Missing or wrong", "Note", "Recorded by"];
  const rows = runs.map((r) => [r.testedAt, r.question, engineLabel(r.engine), r.mentioned ? "yes" : "no", accuracyLabel(r.accuracy), r.features.join("; "), r.sources.join(" "), r.missing, r.note, r.recordedBy]);
  return [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
