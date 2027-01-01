/**
 * R1633: captions heard on the creator's own device (TinyASR, Apache 2.0, public/asr/LICENSES.txt) for Telugu, Hindi and
 * Tamil, where Whisper gets most words wrong (2027-01-01, same clips, words wrong: Telugu 77% against 17%, Tamil 79%
 * against 24%, Hindi 31% against 11%). Every other language, and any device that can't run it, keeps Whisper.
 * What the browser downloads once, and the small clean-ups its text needs. Pure: shared by the server, the browser and tests.
 */
import type { Word } from "./subtitle-engine";

export const ASR_VERSION = 1;
/** Only the languages that were measured. The packs also hold Kannada, Malayalam, Marathi and Urdu. */
export const ASR_LANGS = ["te", "hi", "ta"] as const;
export type AsrLang = (typeof ASR_LANGS)[number];

/** `sha` and `bytes` are of the file as stored (gzipped), so a cut-off or swapped download is never used. */
export type AsrFile = { name: string; sha: string; bytes: number };
const PACKS = {
  south: { name: "ta-te-kn-ml.tzf.gz", sha: "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853", bytes: 38_749_394 },
  north: { name: "hi-mr-ur.tzf.gz", sha: "5f537351717b1770462a9d5b5c073e02a8f861b7610afcf517f7b7127cff3840", bytes: 31_845_599 },
} satisfies Record<string, AsrFile>;
/** Tells speech from silence. */
const VAD: AsrFile = { name: "silero_vad.onnx.gz", sha: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13", bytes: 1_936_861 };
/** The engine: `fast` needs relaxed SIMD (Chrome, Edge); `plain` runs everywhere else and gives the same words, slower. */
const ENGINE = {
  fast: { name: "tinyasr-relaxed.wasm.gz", sha: "937ccf027bb1c76e7d0c51328066f698d2308108f4173ae81dd0f03ef40a98e8", bytes: 296_978 },
  plain: { name: "tinyasr.wasm.gz", sha: "e29865c7936e25463e80f27bcbd7343c8196e056097b67b6fd511f6e18c54bd8", bytes: 299_728 },
} satisfies Record<string, AsrFile>;

export const ASR_FILES: AsrFile[] = [PACKS.south, PACKS.north, VAD, ENGINE.fast, ENGINE.plain];
/** Where the files sit in the private bucket; the browser only ever gets signed links. */
export const asrKey = (f: AsrFile) => `asr/${ASR_VERSION}/${f.name}`;

/** A spoken language code ("te", "hi-IN") -> the one to hear on the device, or "". Telugu typed in English letters is not one. */
export function asrLang(code: unknown): AsrLang | "" {
  const [base, sub] = String(code ?? "").toLowerCase().split("-");
  return sub !== "latn" && (ASR_LANGS as readonly string[]).includes(base) ? (base as AsrLang) : "";
}

/** The three files one language needs: engine, voice detector, language pack. */
export const asrFiles = (lang: AsrLang, fast: boolean): { engine: AsrFile; vad: AsrFile; pack: AsrFile } => ({
  engine: fast ? ENGINE.fast : ENGINE.plain,
  vad: VAD,
  pack: lang === "hi" ? PACKS.north : PACKS.south,
});

/** What /api/ai/transcribe adds to an answer when this creator's device may hear the words itself. */
export type DeviceHint = { v: number; lang: AsrLang; urls: Record<string, string> };

export function readDeviceHint(x: unknown): DeviceHint | null {
  const o = (x ?? {}) as Partial<DeviceHint>;
  const lang = asrLang(o.lang);
  if (o.v !== ASR_VERSION || !lang || !o.urls || typeof o.urls !== "object") return null;
  const { engine, vad, pack } = asrFiles(lang, false);
  return [vad, pack, engine].every((f) => typeof o.urls![f.name] === "string") ? { v: o.v, lang, urls: o.urls } : null;
}

/** "Outlly" as the engine spells it: outly, Outlee, అవుట్లీ, ఔట్లీ, आउटली, அவுட்லி. What follows the name stays ("అవుట్లీలో" -> "Outllyలో"). */
const BRAND = /^(["'(]?)(?:outl(?:ly|y|lee|ee|ey)(?![a-z])|(?:అవుట్|ఔట్)\u200c?లీ|(?:आउट|आऊट)\u200c?ली|அவுட்\u200c?(?:லி(?!ஸ்)|லீ))/iu;
/** The engine closes many sentences with a quote nobody opened: "ఉన్నాయి.'" or "ఉంది.'." */
const STRAY = /([.!?।])['’"”]+\.?$/u;
const OPENS = /^['‘"“]/u;

/** The engine's words as people would write them: no quote nobody opened, and our own name spelled right. */
export function tidyWords(words: Word[]): Word[] {
  let open = 0;
  return words.map((x) => {
    if (OPENS.test(x.w)) open++;
    let w = x.w;
    if (STRAY.test(w)) {
      if (open) open = 0;
      else w = w.replace(STRAY, "$1");
    }
    w = w.replace(BRAND, "$1Outlly");
    return w === x.w ? x : { ...x, w };
  });
}
