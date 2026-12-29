/**
 * Model router core (1053): pure, so it is unit tested. Which model to ask first (the fastest that is
 * working), how to read each provider's stream, and how to pull finished items out of half-written JSON.
 */

export type Provider = "gemini" | "kimi" | "nvidia" | "groq";
export type ModelId = { provider: Provider; model: string };

/** Rolling speed and health of one model, kept in memory per server instance. */
export type ModelStat = { ewmaMs: number; fails: number; benchedUntil: number; samples: number };

/**
 * R1540: what a check says about a finished answer. null: fine. A string: the model failed (not JSON, cut off, no
 * caption) and counts against its health. { why, soft }: the answer is fine as text but not for this input (a rewrite
 * that strayed from the post), so the model's health is untouched and only one more model is asked.
 * R1541: { why, soft, keep }: a usable answer that could be better (a cliche, nothing specific to the post). The next
 * model is still asked, but when none does better the first such answer is used rather than none.
 */
export type Verdict = string | { why: string; soft: true; keep?: boolean } | null;
export const verdictOf = (v: Verdict): { why: string; soft: boolean; keep: boolean } | null =>
  v === null ? null : typeof v === "string" ? { why: v, soft: false, keep: false } : { why: v.why, soft: true, keep: !!v.keep };

export const HEDGE_MS = 2_500; // no text from the first model by now: start the next one alongside it
export const BENCH_MS = 10 * 60_000; // a model out of credit or broken sits out this long
export const SLOW_BENCH_MS = 90_000; // a timeout or 5xx sits out less: usually a passing blip

/** Default speed guesses before anything is measured (from the 10-30 benchmark). */
const PRIOR_MS: Record<string, number> = {
  "gemini-flash-lite-latest": 1_700,
  "gemini-3.5-flash-lite": 2_000,
  "kimi-k2.6": 3_000,
  "gemini-3.6-flash": 3_500,
  // R1177: NVIDIA NIM with thinking off, measured 11-16 on a short JSON answer.
  "nvidia/nemotron-3-ultra-550b-a55b": 1_900,
  "nvidia/nemotron-3.5-lightning-30b-a3b": 500,
  "nvidia/nemotron-3.5-super-vl-120b-a12b": 600,
  // R1540, measured 12-21: Qwen 4 on NIM 1.4 s (text and vision); Groq answers in 0.3-1 s but its free tier allows
  // about one 3-frame vision call a minute, so its prior keeps it behind Gemini's light models until they are slow or
  // failing, and ahead of Kimi, which spends OpenRouter credit.
  "qwen/qwen4-35b-a3b": 1_500,
  "openai/gpt-oss-120b": 2_900,
  "qwen/qwen3.8-27b": 2_900,
};

export const keyOf = (m: ModelId) => `${m.provider}:${m.model}`;

export function freshStat(m: ModelId): ModelStat {
  return { ewmaMs: PRIOR_MS[m.model] ?? 4_000, fails: 0, benchedUntil: 0, samples: 0 };
}

/** A good answer: fold its time into the average (recent calls count most) and clear the failures. */
export function recordOk(s: ModelStat, ms: number): ModelStat {
  const a = s.samples < 3 ? 0.5 : 0.3;
  return { ewmaMs: Math.round(s.ewmaMs * (1 - a) + ms * a), fails: 0, benchedUntil: 0, samples: s.samples + 1 };
}

/** A failure. `hard` (no credit, bad key, model gone) benches it for long; a blip benches it briefly after two in a row. */
export function recordFail(s: ModelStat, now: number, hard: boolean): ModelStat {
  const fails = s.fails + 1;
  const benchedUntil = hard ? now + BENCH_MS : fails >= 2 ? now + SLOW_BENCH_MS : s.benchedUntil;
  return { ...s, fails, benchedUntil, ewmaMs: s.ewmaMs + 1_000 };
}

/**
 * HTTP statuses that mean "this model won't work for a while": quota/credit, auth, gone. R1540 adds what the 12-21
 * outage showed: OpenRouter's 402 (out of credit), NIM's 400 "DEGRADED function cannot be invoked", and NIM's 503
 * "content safety screening is temporarily unavailable", which refuses every picture on every NIM model at once.
 * A benched model is still tried last when nothing else answers, so a long bench never costs an answer.
 */
export const isHardFailure = (status: number, body = "") =>
  status === 401 ||
  status === 402 ||
  status === 403 ||
  status === 404 ||
  // R1560: Groq's free tier answers a busy minute with 429 "on tokens per minute (TPM) ... settings/billing". That
  // clears in seconds, so it is a blip (benched briefly after two in a row), not ten minutes out. Its daily cap stays hard.
  (status === 429 && /balance|suspend|quota|billing|exceed/i.test(body) && !/\bper minute\b/i.test(body)) ||
  (status === 400 && /degraded|cannot be invoked/i.test(body)) ||
  (status === 503 && /content safety screening/i.test(body));

/**
 * The order to try models in: working ones fastest first, benched ones last (still tried if nothing
 * else answers). A model that already exists in `stats` keeps its measured speed. `prefer` (R1177: the
 * owner made NVIDIA the default) puts that provider's working models ahead of a faster-measured Gemini;
 * once benched they fall back into the normal order, so the preference never costs a dead model's wait.
 * Among themselves the preferred models keep the order they were listed in: NVIDIA_MODEL is the writer the
 * owner chose and NVIDIA_FAST_MODEL its hedge, so a 0.5 s prior on the small model must not jump the queue.
 * R1560: `prefer` can also be a test, so a model of another provider (Groq's writer) joins the preferred ones at the
 * place it was listed.
 */
export function rank(models: ModelId[], stats: Map<string, ModelStat>, now: number, prefer?: Provider | ((m: ModelId) => boolean)): ModelId[] {
  const s = (m: ModelId) => stats.get(keyOf(m)) ?? freshStat(m);
  const benched = (m: ModelId) => (s(m).benchedUntil > now ? 1 : 0);
  const preferred = typeof prefer === "function" ? prefer : (m: ModelId) => !!prefer && m.provider === prefer;
  const first = (m: ModelId) => (preferred(m) && !benched(m) ? 0 : 1);
  return [...models].sort((a, b) => first(a) - first(b) || (first(a) === 0 ? 0 : benched(a) - benched(b) || s(a).ewmaMs - s(b).ewmaMs));
}

/**
 * R1622: OpenRouter's 402 says what the balance still pays for ("You requested up to 4096 tokens, but can only afford
 * 1885"). A caption needs far less than 4096, so the call is worth one more try at that size; under `min` it is not.
 */
export function affordable(status: number, body: string, min = 700): number | null {
  if (status !== 402) return null;
  const n = Number(/can only afford (\d+)/i.exec(body)?.[1] ?? 0);
  return n >= min ? Math.floor(n * 0.95) : null;
}

/** Splits an SSE body into its `data:` payloads (both providers stream SSE). Returns the payloads and the unfinished tail. */
export function sseEvents(buf: string): { events: string[]; rest: string } {
  const parts = buf.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? "";
  const events = parts.flatMap((p) => p.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim())).filter((d) => d && d !== "[DONE]");
  return { events, rest };
}

/** The text delta inside one streamed event, whichever provider sent it. */
export function deltaText(provider: Provider, data: string): string {
  try {
    const j = JSON.parse(data);
    if (provider === "gemini") return (j.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string; thought?: boolean }) => (p.thought ? "" : p.text ?? "")).join("");
    // OpenAI shape (Kimi, NVIDIA). Nemotron can still stream reasoning_content with thinking off (R1177): never shown.
    return j.choices?.[0]?.delta?.content ?? "";
  } catch {
    return "";
  }
}

/** R1315: token usage reported inside one streamed event (Gemini usageMetadata, OpenAI-shaped `usage`), or null. Gemini repeats cumulative totals in each chunk; the last one is the bill. */
export type TokenUsage = { input: number; output: number; thoughts: number };
export function usageOf(provider: Provider, data: string): TokenUsage | null {
  try {
    const j = JSON.parse(data);
    if (provider === "gemini") {
      const u = j.usageMetadata;
      if (!u) return null;
      return { input: Number(u.promptTokenCount ?? 0), output: Number(u.candidatesTokenCount ?? 0), thoughts: Number(u.thoughtsTokenCount ?? 0) };
    }
    const u = j.usage ?? j.x_groq?.usage; // Groq puts the bill under x_groq on some models
    if (!u) return null;
    return { input: Number(u.prompt_tokens ?? 0), output: Number(u.completion_tokens ?? 0), thoughts: Number(u.completion_tokens_details?.reasoning_tokens ?? 0) };
  } catch {
    return null;
  }
}

/**
 * R1540: why the model stopped, from one streamed event ("" when this event does not say). Gemini: STOP, MAX_TOKENS,
 * SAFETY, RECITATION, OTHER...; OpenAI shape: stop, length, content_filter. Logged with a turned-down answer, so a cut
 * short reply shows up as one instead of as nothing (12-21: a 43-token Gemini answer left no trace at all).
 */
export function finishOf(provider: Provider, data: string): string {
  try {
    const j = JSON.parse(data);
    return String((provider === "gemini" ? j.candidates?.[0]?.finishReason : j.choices?.[0]?.finish_reason) ?? "");
  } catch {
    return "";
  }
}

/** R1540: at most `n` pictures spread over the whole set (first and last kept), for a model that takes fewer. */
export function spread<T>(items: readonly T[], n: number): T[] {
  if (items.length <= n) return [...items];
  if (n <= 1) return items.slice(0, Math.max(0, n));
  return Array.from({ length: n }, (_, i) => items[Math.round((i * (items.length - 1)) / (n - 1))]);
}

/** The text of a whole, non-streamed answer (a proxy or a mock that ignores ?alt=sse / stream:true). */
export function wholeText(provider: Provider, body: string): string {
  try {
    const j = JSON.parse(body);
    const items = Array.isArray(j) ? j : [j]; // Gemini without alt=sse answers with an array of chunks
    if (provider === "gemini") return items.map((x) => deltaText(provider, JSON.stringify(x))).join("");
    return items.map((x) => x?.choices?.[0]?.message?.content ?? x?.choices?.[0]?.delta?.content ?? "").join("");
  } catch {
    return "";
  }
}

/**
 * Finished objects inside the array `key` of a JSON document that is still being written, e.g. the
 * hooks that are complete while the third one streams. Strings and escapes are respected, so a brace
 * inside a caption never confuses it.
 */
export function partialArray<T = Record<string, unknown>>(text: string, key: string): T[] {
  // Models sometimes drop the wrapper and send the bare array: read that the same way.
  const m = new RegExp(`"${key}"\\s*:\\s*\\[`).exec(text) ?? /^\s*\[/.exec(text);
  if (!m) return [];
  const out: T[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = m.index + m[0].length; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        try {
          out.push(JSON.parse(text.slice(start, i + 1)) as T);
        } catch {
          /* skip a malformed item */
        }
        start = -1;
      }
    } else if (c === "]" && depth === 0) break;
  }
  return out;
}

/** A finished top-level string field (e.g. "understood") from JSON still being written, or null. */
export function partialString(text: string, key: string): string | null {
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return null;
  }
}

/** Models sometimes wrap JSON in ``` fences or add a sentence first: keep the outermost object. */
export function cleanJson(text: string): string {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const arr = t.startsWith("[");
  const a = t.indexOf(arr ? "[" : "{");
  const b = t.lastIndexOf(arr ? "]" : "}");
  return a >= 0 && b > a ? t.slice(a, b + 1) : t;
}
