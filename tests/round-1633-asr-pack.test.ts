/**
 * R1633: captions heard on the creator's own device (Telugu, Hindi, Tamil). The pure half: which languages, which files,
 * the clean-ups, who is allowed, the links the server hands out, and what the screen says. Nothing is downloaded here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ASR_FILES, ASR_LANGS, ASR_VERSION, asrFiles, asrKey, asrLang, readDeviceHint, tidyWords } from "../lib/captions/asr-pack";
import { deviceHint, onDeviceFor } from "../lib/ai/on-device";
import { createCaptionStore, runLine, runPill, transcribeCard, type Deps } from "../components/create/captions/run-store";
import type { AudioChunk, ChunkAnswer } from "../lib/client/captions";
import type { DeviceNews } from "../lib/client/on-device-asr";

const read = (f: string) => readFileSync(f, "utf8");
const w = (list: string) => list.split(" ").map((x, i) => ({ w: x, s: i, e: i + 0.5 }));
const said = (list: string) => tidyWords(w(list)).map((x) => x.w).join(" ");

describe("languages and files", () => {
  test("only Telugu, Hindi and Tamil, with or without a region, never Telugu in English letters", () => {
    expect([...ASR_LANGS]).toEqual(["te", "hi", "ta"]);
    expect(["te", "te-IN", "HI", "ta-LK"].map(asrLang)).toEqual(["te", "te", "hi", "ta"]);
    for (const no of ["en", "en-IN", "te-Latn", "hi-latn", "kn", "mr", "auto", "", null, undefined, 5, "tel"]) expect(asrLang(no)).toBe("");
  });
  test("each language needs an engine, the voice detector and its pack; every file is checked by size and hash", () => {
    expect(asrFiles("te", true).pack.name).toBe(asrFiles("ta", true).pack.name);
    expect(asrFiles("hi", true).pack.name).not.toBe(asrFiles("te", true).pack.name);
    expect(asrFiles("te", true).engine.name).not.toBe(asrFiles("te", false).engine.name);
    expect(new Set(ASR_FILES.map((f) => f.sha)).size).toBe(ASR_FILES.length);
    for (const f of ASR_FILES) {
      expect(f.sha).toMatch(/^[0-9a-f]{64}$/);
      expect(f.bytes).toBeGreaterThan(100_000);
      expect(asrKey(f)).toBe(`asr/${ASR_VERSION}/${f.name}`);
    }
  });
  test("a hint without every link, of another version or another language is not used", () => {
    const urls = Object.fromEntries(ASR_FILES.map((f) => [f.name, `https://files.test/${f.name}`]));
    expect(readDeviceHint({ v: ASR_VERSION, lang: "te", urls })).toEqual({ v: ASR_VERSION, lang: "te", urls });
    for (const bad of [null, undefined, "x", {}, { v: ASR_VERSION + 1, lang: "te", urls }, { v: ASR_VERSION, lang: "en", urls }, { v: ASR_VERSION, lang: "te" }, { v: ASR_VERSION, lang: "te", urls: {} }]) expect(readDeviceHint(bad)).toBeNull();
  });
});

describe("the engine's words, as people write them", () => {
  test("our own name is spelled right in every script, and what follows it stays", () => {
    expect(said("outly Outlee, outley. (outly)")).toBe("Outlly Outlly, Outlly. (Outlly)");
    expect(said("అవుట్లీ అవుట్లీలో ఔట్లీతో")).toBe("Outlly Outllyలో Outllyతో");
    expect(said("आउटली आउटली,")).toBe("Outlly Outlly,");
    expect(said("அவுட்லி அவுட்லியில்")).toBe("Outlly Outllyயில்");
  });
  test("other words that only look like it are left alone", () => {
    for (const same of ["outlet outline outlying outlier", "அவுட்லிஸ்ட்", "అవుట్ లైన్"]) expect(said(same)).toBe(same);
  });
  test("a closing quote nobody opened goes; a real quote stays", () => {
    expect(said("ఉన్నాయి.' ఉంది.'.")).toBe("ఉన్నాయి. ఉంది.");
    expect(said("'నేను వస్తాను.' అన్నాడు.")).toBe("'నేను వస్తాను.' అన్నాడు.");
  });
  test("times are never touched", () => {
    const list = w("ఇది outly లో.'");
    expect(tidyWords(list).map(({ s, e }) => [s, e])).toEqual(list.map(({ s, e }) => [s, e]));
  });
});

describe("who gets it", () => {
  test("nobody by default, then named people, then everyone", () => {
    const me = { email: "Me@Test.dev" };
    expect(onDeviceFor(me, "")).toBe(false);
    expect(onDeviceFor(me, " , ")).toBe(false);
    expect(onDeviceFor(me, "other@test.dev, me@test.dev")).toBe(true);
    expect(onDeviceFor({ email: "x@test.dev" }, "me@test.dev")).toBe(false);
    expect(onDeviceFor({ email: null }, "me@test.dev")).toBe(false);
    expect(onDeviceFor({ email: "x@test.dev" }, "all")).toBe(true);
  });
  test("in a team workspace the person signed in counts, not the owner", () => {
    const u = { email: "owner@test.dev", actor: { email: "member@test.dev" } };
    expect(onDeviceFor(u, "owner@test.dev")).toBe(false);
    expect(onDeviceFor(u, "member@test.dev")).toBe(true);
  });
  test("links only for a measured language, and only when it is sure", async () => {
    const te = (await deviceHint("", { language: "te", logprob: -0.2 }))!;
    expect(te.lang).toBe("te");
    expect(Object.keys(te.urls)).toHaveLength(4); // both engines, the voice detector, one pack
    expect(readDeviceHint(te)).not.toBeNull();
    expect((await deviceHint("hi", { language: "ur", logprob: -3 }))?.lang).toBe("hi"); // the creator picked it
    expect(await deviceHint("", { language: "te", logprob: -3 })).toBeNull();
    expect(await deviceHint("", { language: "en" })).toBeNull();
    expect(await deviceHint("en", { language: "te" })).toBeNull();
    expect(await deviceHint("te-Latn", { language: "te" })).toBeNull();
  });
});

describe("what the screen says", () => {
  test("the one-time download under its own name, then the parts", () => {
    expect(transcribeCard({ kind: "transcribe", done: 0, total: 0 })).toEqual({ title: "Extracting audio", percent: null });
    expect(transcribeCard({ kind: "transcribe", done: 1, total: 4 })).toEqual({ title: "Transcribing", percent: 25, detail: "1 of 4 parts" });
    expect(transcribeCard({ kind: "transcribe", done: 1, total: 4, part: 0.5 }).percent).toBe(37.5);
    expect(transcribeCard({ kind: "transcribe", done: 0, total: 1, pack: { lang: "te", share: 0.4 } })).toEqual({ title: "Getting Telugu ready", percent: 40, detail: "First time only" });
    const busy = { kind: "transcribe", done: 0, total: 1, pack: { lang: "hi", share: 0.404 } } as const;
    expect(runPill({ busy, outcome: null })).toBe("Getting Hindi ready 40%");
    expect(runLine({ busy })).toContain("Getting Hindi ready 40%. They keep going on every step");
  });
  test("the run shows the download and the part it is in, and news after Stop is dropped", async () => {
    const chunk = (index: number): AudioChunk => ({ index, offset: index * 5, duration: 5, from: index * 5, to: index * 5 + 5, blob: new Blob([]) });
    const seen: string[] = [];
    let late: ((n: DeviceNews) => void) | undefined;
    const store = createCaptionStore({
      audioChunks: async () => [chunk(0), chunk(1)],
      postChunk: (async (c, _q, signal, onNews) => {
        onNews?.({ lang: "te", pack: 0.5 });
        onNews?.({ lang: "te", part: 0.5 });
        late = onNews;
        if (c.index === 1) await new Promise((_, rej) => signal.addEventListener("abort", () => rej(new DOMException("x", "AbortError"))));
        return { words: [{ w: "ఒకటి", s: c.from, e: c.from + 1 }], language: "te" } satisfies ChunkAnswer;
      }) as Deps["postChunk"],
      api: (async () => ({})) as Deps["api"],
      offerUpgrade: () => {},
      runId: () => "run-1",
    });
    store.attach({ key: "m", src: "blob:x", filename: "a.mp4", duration: 10 });
    store.setHandlers({ onTrackChange: () => {}, onBurned: () => {}, onError: () => {} });
    store.subscribe(() => {
      const b = store.getState().busy;
      if (b?.kind === "transcribe") seen.push(`${runPill(store.getState())} | ${transcribeCard(b).percent}`);
    });
    store.set({ on: true });
    const p = store.transcribe();
    for (let i = 0; i < 50 && !seen.some((s) => s.endsWith("| 75")); i++) await new Promise((r) => setTimeout(r, 1));
    expect(seen).toContain("Getting Telugu ready 50% | 50");
    expect(seen).toContain("Transcribing, 0 of 2 parts | 25");
    expect(seen).toContain("Transcribing, 1 of 2 parts | 75");
    store.stop();
    await p;
    late?.({ lang: "te", pack: 0.9 });
    expect(store.getState().busy).toBeNull();
  });
});

describe("the rest of the site", () => {
  test("an update of the offline helper keeps the downloaded language", () => {
    const name = read("public/asr/worker.js").match(/const KEPT = "([^"]+)"/)![1];
    const sw = read("public/sw.js");
    expect(sw).toContain(`const ASR = "${name}"`);
    expect(sw.match(/const CURRENT = \[([^\]]+)\]/)![1]).toContain("ASR");
  });
  test("pages still may not compile WebAssembly; the worker is a plain same-origin file", () => {
    expect(read("lib/csp.ts")).not.toContain("wasm-unsafe-eval");
    expect(read("public/asr/worker.js")).not.toMatch(/importScripts|\beval\(|new Function/);
  });
  test("the licences ship with it, and the switch is off unless someone sets it", () => {
    const l = read("public/asr/LICENSES.txt");
    expect(l).toContain("Apache License");
    expect(l).toContain("Silero");
    expect(read("lib/env.ts")).toContain('ON_DEVICE_CAPTIONS: z.string().optional().default("")');
  });
});
