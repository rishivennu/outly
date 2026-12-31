import "server-only";
import { createHash } from "node:crypto";
import { env } from "../env";
import { HEDGE_MS, affordable, cleanJson, deltaText, finishOf, wholeText, freshStat, isHardFailure, keyOf, rank, recordFail, recordOk, spread, sseEvents, usageOf, verdictOf, type ModelId, type ModelStat, type Provider, type TokenUsage, type Verdict } from "./llm-core";

/**
 * Every text model call goes through here (1053). Before, one fixed order was tried one after another, and
 * the fallback (gemini-flash-latest) hung until its 15 s timeout, so any blip on the first model cost 15 s+.
 * Now: the fastest working model goes first (measured, per instance); if it shows no text within HEDGE_MS the
 * next starts alongside it and whichever writes first wins, the other is cancelled. Kimi (Moonshot) joins
 * when KIMI_API_KEY is set. A model out of credit, unauthorised or gone sits out for a while.
 *
 * R1177: NVIDIA NIM is the default (owner's choice, 11-16) and is tried first whenever NVIDIA_API_KEY is set,
 * even when a Gemini model has measured faster: Gemini is on the throttled free tier and Kimi needs OpenRouter
 * credit, so both now stand behind it. Measured 11-16 with thinking off: Nemotron 3 Ultra 1.9 s on a short JSON
 * answer, Nemotron 3.5 Lightning 0.5 s, Nemotron 3.5 Super VL 0.5 s (vision). DeepSeek V4.1 Flash timed out at
 * 90 s three times. The hedge and bench rules below still cover a slow or down NIM. Model ids come from env
 * (NVIDIA_MODEL, NVIDIA_FAST_MODEL, NVIDIA_VISION_MODEL) so a swap needs no code change.
 *
 * R1540 (12-21 outage: "the caption was not generating"): NIM's picture screening was down, so every NIM vision
 * model refused, and Gemini 3.5 Flash Lite answered with a 43-token reply that was not a caption. That reply won the
 * race, was cached for ten minutes before anyone read it, and every retry replayed it without asking a model.
 * Now: a caller can pass `check`, and an answer that fails it counts as that model failing (the next one is asked,
 * nothing is cached); a model stopped because another one started writing gets its turn back if that one fails;
 * every failure is logged, network errors and cut-off answers included, with one summary line when nothing answered;
 * health is kept apart for pictures and for text (a picture outage no longer benches a model for text); Groq and a
 * second NIM model joined both line-ups, so four separate providers stand behind every answer.
 *
 * R1622 (12-29, "the captions don't come"): Nemotron 3 Ultra is gone for our account (404) and Qwen 4 on NIM never
 * answers, so Nemotron 3.5 Super (120B) is the main writer, with only the fast NIM model behind it by default.
 * Gemini's stream also stopped after about 50 characters in 3 of 12 calls, with no finish reason, while whole answers
 * came through: a cut-off stream is asked for again once, whole.
 */

const GEMINI_DEFAULT = ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.6-flash"];
// gemini-flash-latest stopped answering (30 s timeouts, 10-30 benchmark); callers that ask for it get 3.6 Flash.
const ALIAS: Record<string, string> = { "gemini-flash-latest": "gemini-3.6-flash" };
const KIMI_MODEL = "kimi-k2.6";
const KIMI_URL = "https://api.moonshot.ai/v1/chat/completions";
/**
 * 1174: KIMI_API_KEY may be an OpenRouter key (sk-or-...), which reaches the same Kimi K2.6 through
 * openrouter.ai with the same OpenAI-shaped request and stream. Measured 11-16: with reasoning left on, K2.6
 * there spent ~600 thinking tokens and 8 s on a one-line caption; off, 61 tokens and 2 s. So reasoning is off
 * unless a caller asks for it, and max_tokens is always sent (OpenRouter refuses an unbounded request when the
 * balance is low).
 */
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_MODEL = "moonshotai/kimi-k2.6";
export const isOpenRouterKey = (key: string) => key.startsWith("sk-or-");
export function kimiRequest(key: string, body: Record<string, unknown>, opts: Pick<LlmOpts, "maxTokens" | "reasoning" | "web">): { url: string; headers: Record<string, string>; body: unknown } {
  if (!isOpenRouterKey(key)) return { url: KIMI_URL, headers: { authorization: `Bearer ${key}` }, body };
  return {
    url: OPENROUTER_URL,
    headers: { authorization: `Bearer ${key}`, "HTTP-Referer": "https://outlly.com", "X-Title": "Outlly" },
    // ":online" is OpenRouter's web plugin (R1175 blog research): the model sees live search results and the
    // reply carries url_citation annotations, so recorded sources are pages that were actually found.
    body: { ...body, model: opts.web ? `${OPENROUTER_MODEL}:online` : OPENROUTER_MODEL, max_tokens: opts.maxTokens ?? 4096, reasoning: { enabled: opts.reasoning === true } },
  };
}

const NVIDIA_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
/**
 * R1177: NIM takes the OpenAI shape. Thinking is switched per model family through chat_template_kwargs (the
 * `reasoning` field is OpenRouter's and NIM does not read it); off by default, since a thinking Nemotron spends
 * its whole token budget before the first word of a caption.
 */
export function nvidiaRequest(key: string, body: Record<string, unknown>, opts: Pick<LlmOpts, "maxTokens" | "reasoning" | "temperature" | "json">): { url: string; headers: Record<string, string>; body: unknown } {
  const model = String(body.model ?? "");
  const think = opts.reasoning === true;
  const kwargs = /^(nvidia|qwen)\//.test(model) ? { chat_template_kwargs: { enable_thinking: think } } : model.startsWith("deepseek-ai/") ? { chat_template_kwargs: { thinking: think } } : {};
  return {
    url: NVIDIA_URL,
    headers: { authorization: `Bearer ${key}` },
    body: { ...body, ...(opts.json !== false ? { response_format: { type: "json_object" } } : {}), max_tokens: opts.maxTokens ?? 4096, temperature: opts.temperature ?? 0.6, ...kwargs },
  };
}

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
/** Groq's Qwen 3.8 refuses more than three pictures in one request (measured 12-21). */
export const GROQ_MAX_IMAGES = 3;
/**
 * R1540: Groq takes the OpenAI shape too, and streams reasoning apart from the answer. gpt-oss thinks a little by
 * default; "low" keeps a caption under a second.
 */
export function groqRequest(key: string, body: Record<string, unknown>, opts: Pick<LlmOpts, "maxTokens" | "reasoning" | "temperature" | "json">): { url: string; headers: Record<string, string>; body: unknown } {
  const model = String(body.model ?? "");
  return {
    url: GROQ_URL,
    headers: { authorization: `Bearer ${key}` },
    body: {
      ...body,
      ...(opts.json !== false ? { response_format: { type: "json_object" } } : {}),
      max_tokens: opts.maxTokens ?? 4096,
      temperature: opts.temperature ?? 0.7,
      ...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: opts.reasoning ? "medium" : "low" } : {}),
    },
  };
}

/** Speed and health per model: text calls and picture calls apart, since a provider can fail one and not the other. */
const stats = new Map<string, ModelStat>();
const vstats = new Map<string, ModelStat>();
export const modelStats = () => Object.fromEntries([...stats, ...[...vstats].map(([k, v]) => [`${k} (vision)`, v] as const)]);
/** Tests only: forget every model's speed and bench, so one test file's mocked failures never reorder the next. */
export const resetModelStats = () => (stats.clear(), vstats.clear(), told.clear());

export type LlmOpts = {
  temperature?: number;
  timeoutMs?: number;
  /** Gemini models to use, best first. NVIDIA goes ahead of them and Kimi last, each when it has a key. */
  models?: string[];
  json?: boolean;
  /** The whole text so far from the model currently writing (it can restart shorter if that model fails). */
  onText?: (text: string) => void;
  /** Reuse an identical answer for a few minutes (pass something unique to the caller, e.g. the user id). */
  cacheKey?: string;
  /** The caller went away (closed the tab, asked again): stop every model at once. */
  signal?: AbortSignal;
  /** 1133: pictures the model looks at before the prompt (base64, JPEG). Gemini takes them inline; Kimi (K2.6 reads
   * images) as OpenAI content parts, so a throttled Gemini no longer leaves a video unwatched (1174). */
  images?: { mime: string; data: string }[];
  /** Longest answer wanted, in tokens (sent to OpenRouter; default 4096, enough for a 2,500-word article). */
  maxTokens?: number;
  /** Let a thinking model think (slower, dearer). No caller asks for it since R1627: the blog writer thought its whole token budget away. */
  reasoning?: boolean;
  /** Web search alongside the prompt (OpenRouter keys only; ignored elsewhere). */
  web?: boolean;
  /** Only these providers may answer (R1175 blog: Kimi only; R1177: NVIDIA then Kimi, never Gemini; R1627: Groq between them). Default: all with a key. */
  providers?: Provider[];
  /** R1622: Gemini's light models lead this call (Indian-language captions), everyone else stays behind them in the usual order. */
  geminiFirst?: boolean;
  /** R1622: leave the small fast NIM model out (Indian-language captions: it wrote made-up words and wrong facts). */
  skipFast?: boolean;
  /** R1315: who and what this call is for, so its tokens land in the cost ledger under that feature and person. Omitted = feature "ai". */
  meter?: { feature: string; userId?: string | null };
  /**
   * R1371: only the light writers (NVIDIA_FAST_MODEL for NIM, plus the Gemini models in `models`), for a caller on a
   * short clock. The public Try it box measured 12-04: NVIDIA_MODEL (Nemotron 3 Ultra) leads every race, since it
   * writes its first words within a second, then needs 5-6 s for three captions, so the 6 s cut-off threw the answer
   * away and visitors got template text. Lightning wrote the same answer in 2.5-3 s.
   */
  fast?: boolean;
  /**
   * R1540: reads a finished answer before it can win; returns why it is unusable ("not JSON", "no caption"), or
   * null when it is fine. A turned-down answer counts as that model failing: the next model is asked and nothing is
   * cached. Without it any text wins, as before.
   */
  check?: (text: string) => Verdict;
  /**
   * R1540: the model whose words were streaming was turned down or failed, and another one starts over. A caller
   * that streams pieces as they finish (and skips ones it already sent) forgets them here, so the new model's
   * pieces replace the old ones on screen.
   */
  onRestart?: () => void;
};

/**
 * R1560 (12-21): with Nemotron 3 Ultra DEGRADED at NVIDIA, Lightning wrote nearly every caption and made up facts the
 * story never had (a founding year, debts). Groq's gpt-oss-120b answered the same prompts in 0.4-1.6 s and kept to the
 * story, yet stood seventh in line and never wrote once. So for writing (text, not fast) Groq stands right behind the
 * main writer. Pictures keep it behind Gemini (its free tier takes about one 3-frame call a minute), and fast calls
 * (the public try page) keep the speed order, so visitors never use up its 100 requests a day.
 */
const groqLeads = (opts: LlmOpts) => !opts.images?.length && !opts.fast;

const isLightGemini = (m: ModelId) => m.provider === "gemini" && m.model.includes("flash-lite");

function candidates(opts: LlmOpts): ModelId[] {
  const g = (opts.models?.length ? opts.models : GEMINI_DEFAULT).map((m) => ALIAS[m] ?? m);
  const vision = !!opts.images?.length;
  // R1540: the backup model, when one is set, stands right behind the main writer. R1622: none is set by default
  // (Qwen 4 on NIM stopped answering).
  // R1560: Groq's writer now goes in between (see groqLeads).
  const nv = vision ? [env.NVIDIA_VISION_MODEL, env.NVIDIA_VISION_BACKUP_MODEL] : opts.fast ? [env.NVIDIA_FAST_MODEL] : [env.NVIDIA_MODEL, env.NVIDIA_BACKUP_MODEL, opts.skipFast ? "" : env.NVIDIA_FAST_MODEL];
  const list: ModelId[] = env.NVIDIA_API_KEY ? [...new Set(nv.filter(Boolean))].map((model) => ({ provider: "nvidia" as const, model })) : [];
  if (env.GEMINI_API_KEY) list.push(...[...new Set(g)].map((model) => ({ provider: "gemini" as const, model })));
  // R1540: Groq is its own provider (own servers, own key), so an NVIDIA, Google or OpenRouter outage never reaches it.
  const groq = vision ? env.GROQ_VISION_MODEL : env.GROQ_TEXT_MODEL;
  if (env.GROQ_API_KEY && groq) {
    const m: ModelId = { provider: "groq", model: groq };
    if (groqLeads(opts) && list[0]?.provider === "nvidia") list.splice(1, 0, m);
    else list.push(m);
  }
  if (env.KIMI_API_KEY) list.push({ provider: "kimi", model: KIMI_MODEL });
  // R1622: stable sort, so the rest keep their places.
  if (opts.geminiFirst) list.sort((a, b) => Number(isLightGemini(b)) - Number(isLightGemini(a)));
  return opts.providers ? list.filter((m) => opts.providers!.includes(m.provider)) : list;
}

/** Kimi's user turn: plain text, or the pictures first (as data URLs) and the prompt last, like Gemini's parts. */
export function kimiUser(prompt: string, images: LlmOpts["images"] = []) {
  if (!images.length) return prompt;
  return [...images.map((i) => ({ type: "image_url" as const, image_url: { url: `data:${i.mime};base64,${i.data}` } })), { type: "text" as const, text: prompt }];
}

class CallError extends Error {
  constructor(public status: number, public body: string) {
    super(`HTTP ${status}`);
  }
}

async function call(m: ModelId, system: string, prompt: string, opts: LlmOpts, signal: AbortSignal, onDelta: (full: string) => void, onUsage: (u: TokenUsage) => void = () => {}): Promise<{ text: string; stop: string }> {
  const req: { url: string; headers: Record<string, string>; body: unknown } =
    m.provider === "gemini"
      ? {
          url: `https://generativelanguage.googleapis.com/v1beta/models/${m.model}:streamGenerateContent?alt=sse`,
          headers: { "x-goog-api-key": env.GEMINI_API_KEY },
          body: {
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [...(opts.images ?? []).map((i) => ({ inline_data: { mime_type: i.mime, data: i.data } })), { text: prompt }] }],
            generationConfig: { ...(opts.json !== false ? { responseMimeType: "application/json" } : {}), temperature: opts.temperature ?? 0.9 },
          },
        }
      : m.provider === "nvidia"
      ? nvidiaRequest(
          env.NVIDIA_API_KEY,
          { model: m.model, stream: true, stream_options: { include_usage: true }, messages: [{ role: "system", content: system }, { role: "user", content: kimiUser(prompt, opts.images) }] },
          opts,
        )
      : m.provider === "groq"
      ? groqRequest(
          env.GROQ_API_KEY,
          { model: m.model, stream: true, stream_options: { include_usage: true }, messages: [{ role: "system", content: system }, { role: "user", content: kimiUser(prompt, spread(opts.images ?? [], GROQ_MAX_IMAGES)) }] },
          opts,
        )
      : kimiRequest(
          env.KIMI_API_KEY,
          {
            model: m.model,
            stream: true,
            stream_options: { include_usage: true }, // R1315: the last chunk carries token usage for the cost ledger
            ...(opts.json !== false ? { response_format: { type: "json_object" } } : {}),
            messages: [{ role: "system", content: system }, { role: "user", content: kimiUser(prompt, opts.images) }],
          },
          opts,
        );
  const send = (body: unknown) => fetch(req.url, { method: "POST", headers: { "content-type": "application/json", ...req.headers }, body: JSON.stringify(body), signal });
  let r = await send(req.body);
  if (!r.ok && m.provider === "kimi") {
    // R1622: a low OpenRouter balance refuses 4096 tokens but still pays for a caption: asked once more at that size.
    const said = (await r.text().catch(() => "")).slice(0, 400);
    const most = affordable(r.status, said);
    if (!most) throw new CallError(r.status, said);
    r = await send({ ...(req.body as object), max_tokens: most });
  }
  if (!r.ok || !r.body) throw new CallError(r.status, (await r.text().catch(() => "")).slice(0, 400));
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let text = "";
  let stop = ""; // why the model stopped, when it says (R1540)
  let raw = ""; // kept only while nothing has streamed, for an answer that arrives as one plain JSON body
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = dec.decode(value, { stream: true });
    buf += chunk;
    if (!text && raw.length < 2_000_000) raw += chunk;
    const { events, rest } = sseEvents(buf);
    buf = rest;
    let grew = false;
    for (const e of events) {
      const d = deltaText(m.provider, e);
      if (d) (text += d), (grew = true);
      const u = usageOf(m.provider, e);
      if (u) onUsage(u);
      stop = finishOf(m.provider, e) || stop;
    }
    if (grew) onDelta(text);
  }
  for (const e of sseEvents(buf + "\n\n").events) {
    text += deltaText(m.provider, e);
    const u = usageOf(m.provider, e);
    if (u) onUsage(u);
    stop = finishOf(m.provider, e) || stop;
  }
  if (!text.trim() && raw.trimStart().match(/^[[{]/)) {
    text = wholeText(m.provider, raw);
    if (text.trim()) onDelta(text); // so the race sees this model wrote, like a streamed answer
  }
  if (m.provider === "gemini" && !stop && !opts.onText && opts.json !== false && /^\s*[[{`]/.test(text) && !isJson(text)) {
    const w = await fetch(req.url.replace(":streamGenerateContent?alt=sse", ":generateContent"), { method: "POST", headers: { "content-type": "application/json", ...req.headers }, body: JSON.stringify(req.body), signal });
    const body = w.ok ? await w.text() : (await w.body?.cancel().catch(() => {}), "");
    const whole = wholeText(m.provider, body);
    if (whole.trim()) {
      const u = usageOf(m.provider, body);
      if (u) onUsage(u);
      onDelta(whole);
      return { text: whole, stop: finishOf(m.provider, body) };
    }
  }
  if (!text.trim()) throw new CallError(204, stop ? `empty, finish ${stop}` : "empty");
  return { text, stop };
}

const isJson = (t: string) => {
  try {
    JSON.parse(cleanJson(t));
    return true;
  } catch {
    return false;
  }
};

/** Gemini reports thinking tokens beside the answer's and bills both at the output rate; OpenAI-shaped APIs already count reasoning inside completion_tokens. */
export const billableOutput = (provider: ModelId["provider"], u: TokenUsage) => (provider === "gemini" ? u.output + u.thoughts : u.output);

/** R1315: tokens into the cost ledger (lib/costs). Fire-and-forget by design here: the ledger never slows or breaks an answer. */
function meterTokens(m: ModelId, u: TokenUsage, meter: LlmOpts["meter"]) {
  import("../costs/tokens").then((t) => t.recordTokens({ provider: m.provider, model: m.model, input: u.input, output: billableOutput(m.provider, u), feature: meter?.feature ?? "ai", userId: meter?.userId ?? null })).catch(() => {});
}

const cache = new Map<string, { at: number; text: string; model: string }>();
const CACHE_MS = 10 * 60_000;
const cacheId = (k: string, system: string, prompt: string, t: number | undefined, images: LlmOpts["images"] = []) => {
  const h = createHash("sha256").update(`${k}\u0000${t}\u0000${system}\u0000${prompt}`);
  for (const i of images) h.update(`\u0000${i.mime}\u0000`).update(i.data);
  return h.digest("base64url");
};

/** R1540: answers turned down for the input (Verdict soft) before the race gives up. */
const SOFT_MAX = 2;

/** R1540: when nothing answered, the admins hear it once per half hour per kind of call, not once per call. */
const told = new Map<string, number>();
const TELL_MS = 30 * 60_000;
function tellOutage(what: string, detail: string) {
  const now = Date.now();
  if ((told.get(what) ?? 0) > now - TELL_MS) return;
  told.set(what, now);
  import("../admin/route").then((a) => a.adminEvent("ai_outage", `No AI model answered a ${what} request`, detail.slice(0, 900), "/admin/health")).catch(() => {});
}

/** The raw text of the fastest good answer, or null when nothing answered in time. */
export async function llmText(system: string, prompt: string, opts: LlmOpts = {}): Promise<{ text: string; model: string } | null> {
  const id = opts.cacheKey ? cacheId(opts.cacheKey, system, prompt, opts.temperature, opts.images) : null;
  const hit = id ? cache.get(id) : undefined;
  // R1540: a remembered answer still has to pass this caller's check.
  if (hit && Date.now() - hit.at < CACHE_MS && !opts.check?.(hit.text)) {
    opts.onText?.(hit.text);
    return { text: hit.text, model: hit.model };
  }
  const vision = !!opts.images?.length;
  const health = vision ? vstats : stats;
  // R1560: for writing, Groq's model is preferred with NVIDIA's, so it keeps its place right behind the main writer.
  const lead = groqLeads(opts);
  const order = rank(candidates(opts), health, Date.now(), env.NVIDIA_API_KEY ? (m) => m.provider === "nvidia" || (lead && m.provider === "groq") || (!!opts.geminiFirst && isLightGemini(m)) : undefined);
  if (!order.length || opts.signal?.aborted) return null;
  const began = Date.now();
  const outcome: string[] = []; // what each model did, for the one line logged when nothing answered
  let lastResort = false; // R1541: the answer is one that was turned down softly but kept: used, never cached

  const out = await new Promise<{ text: string; model: string } | null>((resolve) => {
    const ctrls: (AbortController | undefined)[] = [];
    let next = 0;
    let running = 0;
    let leader = -1;
    let done = false;
    let hedge: ReturnType<typeof setTimeout> | undefined;
    const held = new Set<number>(); // stopped because another model started writing first
    const active = new Set<number>(); // still running: only these can be stopped (and so held)
    const again: number[] = []; // stopped for a leader that then failed: they get their turn back
    const live = new Set<string>();
    let spare: { text: string; model: string } | null = null; // a good answer that finished while another model led
    let soft = 0; // answers turned down for this input, not for the model (Verdict soft)
    let kept: { text: string; model: string; why: string } | null = null; // R1541: the first soft answer worth using if nothing beats it
    const wait = opts.timeoutMs ?? 15_000;
    const deadline = setTimeout(() => {
      if (spare) return useSpare(); // the leader is still writing, but a good answer is already in hand
      outcome.push(`timed out after ${wait} ms${live.size ? ` waiting on ${[...live].join(", ")}` : ""}`);
      finish(null);
    }, wait);
    const gone = () => finish(null);
    opts.signal?.addEventListener("abort", gone);
    function finish(v: { text: string; model: string } | null) {
      if (done) return;
      // R1541: nothing better came, so the first answer turned down for its words (not its shape) is used after all.
      if (!v && kept && !opts.signal?.aborted) {
        console.warn(`[llm] ${kept.model} used after all: ${kept.why}`);
        opts.onRestart?.();
        opts.onText?.(kept.text);
        (v = { text: kept.text, model: kept.model }), (lastResort = true);
      }
      done = true;
      clearTimeout(deadline);
      clearTimeout(hedge);
      opts.signal?.removeEventListener("abort", gone);
      ctrls.forEach((c) => c?.abort());
      resolve(v);
    }
    /** The answer comes from a model other than the one whose pieces the caller was shown: it starts over with this one. */
    function useSpare() {
      if (done || !spare) return;
      opts.onRestart?.();
      opts.onText?.(spare.text);
      finish(spare);
    }
    /** The leader failed or was turned down: the models it stopped are asked again, then the untried ones. */
    function lost(i: number) {
      if (leader !== i) return;
      leader = -1;
      if (spare) return useSpare();
      opts.onRestart?.();
      for (const j of held) again.push(j);
      held.clear();
    }
    /** A run ended without a say in the race: when nothing is left running or writing, the race moves on (or ends). */
    function idle() {
      if (!done && leader === -1 && running === 0) launch();
    }
    function launch() {
      clearTimeout(hedge);
      if (done) return;
      // Two answers already turned down for this input: a third model would most likely be turned down too.
      // Models already running still get to answer; once none is left, the race is over.
      if (soft >= SOFT_MAX) return void (leader === -1 && running === 0 && finish(null));
      const i = again.length ? again.shift()! : next < order.length ? next++ : -1;
      if (i < 0) {
        if (running === 0) finish(null);
        return;
      }
      const m = order[i];
      const k = keyOf(m);
      const c = new AbortController();
      ctrls[i] = c;
      running++;
      active.add(i);
      live.add(k);
      const t0 = Date.now();
      let wrote = false;
      let usage: TokenUsage | null = null;
      // R1315: whatever the provider reported is booked, won or cancelled: a cancelled model still billed the prompt it read.
      const book = () => usage && meterTokens(m, usage, opts.meter);
      // R1622: Gemini needs longer for its first words than NVIDIA; chosen to lead, it gets the time to.
      hedge = setTimeout(launch, opts.geminiFirst && isLightGemini(m) ? HEDGE_MS * 2 : HEDGE_MS);
      call(m, system, prompt, opts, c.signal, (full) => {
        wrote = true;
        if (leader === -1) {
          // First to write wins the race; the rest stop costing tokens (and wait in `held` in case it fails).
          leader = i;
          clearTimeout(hedge);
          ctrls.forEach((x, j) => {
            if (j === i || !x || x.signal.aborted || !active.has(j)) return; // a model that already failed is not asked again
            held.add(j);
            x.abort();
          });
        }
        if (leader === i) opts.onText?.(full);
      }, (u) => (usage = u)).then(
        ({ text, stop }) => {
          running--;
          settle();
          book();
          const bad = verdictOf(opts.check?.(text) ?? null);
          if (ctrls[i] !== c) {
            // A stopped run that answered after its model was asked again: the new run speaks for the model.
            // A good answer is still worth keeping (or taking, when no one is writing).
            if (bad?.keep && !done) kept ??= { text, model: m.model, why: bad.why };
            if (bad || done) return idle();
            if (leader !== -1) return void (spare ??= { text, model: m.model });
            spare = { text, model: m.model };
            return useSpare(); // no one is writing: it wins, streamed to the caller like any spare
          }
          held.delete(i); // finished, so never asked again
          if (bad) {
            // A reply that is not the answer asked for: never the winner, never cached. A model fault also counts
            // against its health; a soft one (fine text, wrong for this input) does not, and only one more is asked.
            if (bad.soft) soft++;
            if (bad.keep) kept ??= { text, model: m.model, why: bad.why };
            if (!bad.soft) health.set(k, recordFail(health.get(k) ?? freshStat(m), Date.now(), false));
            const why = `${bad.why}${stop ? `, finish ${stop}` : ""}`;
            console.warn(`[llm] ${k} turned down: ${bad.why} (${text.length} chars${stop ? `, finish ${stop}` : ""})`);
            outcome.push(`${k} turned down (${why})`);
            if (done) return;
            lost(i);
            if (leader === -1) launch(); // while another model is writing, nothing new starts (it may still win)
            return;
          }
          health.set(k, recordOk(health.get(k) ?? freshStat(m), Date.now() - t0));
          if (done) return;
          if (leader === -1 || leader === i) finish({ text, model: m.model });
          else spare ??= { text, model: m.model }; // finished just as another model took the lead: kept in case it fails
        },
        (e) => {
          running--;
          settle();
          book();
          if (ctrls[i] !== c) return idle(); // a stopped run whose model was asked again: the new run speaks for it
          const ours = c.signal.aborted;
          // Cancelled because another model wrote first: only a sign of slowness if this one never wrote.
          if (ours && !wrote) health.set(k, { ...(health.get(k) ?? freshStat(m)), ewmaMs: (health.get(k) ?? freshStat(m)).ewmaMs + 500 });
          if (ours || done) return idle();
          const status = e instanceof CallError ? e.status : 0;
          const body = e instanceof CallError ? e.body : "";
          health.set(k, recordFail(health.get(k) ?? freshStat(m), Date.now(), isHardFailure(status, body)));
          // R1540: network errors and resets are logged too (status 0 used to leave no line at all).
          const label = status ? String(status) : (e as Error)?.name || "network error";
          const said = body.replace(/\s+/g, " ").trim().slice(0, 140);
          console.warn(`[llm] ${k} ${label}${said ? ` ${said}` : ""}`);
          outcome.push(`${k} ${label}`);
          lost(i);
          if (leader === -1) launch();
        },
      );
      /** This run is over. A requeued run of the same model has its own controller, and stays counted as running. */
      function settle() {
        if (ctrls[i] !== c) return;
        active.delete(i);
        live.delete(k);
      }
    }
    launch();
  });
  if (out && id && !lastResort) {
    cache.set(id, { at: Date.now(), ...out });
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
  }
  if (!out && !opts.signal?.aborted) {
    const what = vision ? "vision" : "text";
    const line = `${what}, ${Date.now() - began} ms, ${order.length} model(s): ${outcome.join("; ") || "none tried"}`;
    console.warn(`[llm] no answer (${line})`);
    tellOutage(what, line);
  }
  return out;
}
