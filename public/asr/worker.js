/* R1633: hears speech on this device (tinyasr and Silero VAD, licences in LICENSES.txt). Started only by
   lib/client/on-device-asr.ts. A file of its own, not a blob: the site's policy lets no page compile WebAssembly,
   and that stays so; only this same-origin worker does.

   In:  {t:"open", engine, vad, pack, known}   each {url, sha, bytes}, known = every hash worth keeping; downloads what is not kept yet, then loads
        {t:"hear", id, lang, wav}       one 16 kHz mono 16-bit WAV
        {t:"stop", id}                  drop that part at its next step
   Out: {t:"pack", got, total}  {t:"ready"}  {t:"step", id, done, total}  {t:"words", id, words, ms}
        {t:"fail", id?, why} */
"use strict";
const KEPT = "outly-asr-v1";
const STEP = 80000; /* 5 s of sound a push */
const QUIET_MS = 30000; /* a download that brings nothing for this long has failed */
let ex = null;
let models = 0;
const stopped = new Set();

const mem = () => new Uint8Array(ex.memory.buffer);
const text = (p) => {
  if (!p) return null;
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
};
const put = (b) => {
  const p = ex.tinyasr_alloc(b.length);
  if (!p) throw new Error("memory");
  mem().set(b, p);
  return p;
};
const free = (p, n) => ex.tinyasr_dealloc(p, n);
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
/* The kept copy is keyed by the file's own hash, so a new version is a new entry. */
const at = (f) => `${self.location.origin}/asr/kept/${f.sha}`;
const store = () => (self.caches ? self.caches.open(KEPT).catch(() => null) : Promise.resolve(null));

async function kept(f, c) {
  const hit = c && (await c.match(at(f)).catch(() => null));
  const b = hit && new Uint8Array(await hit.arrayBuffer());
  return b && b.length === f.bytes ? b : null;
}
async function download(f, c, got) {
  const cut = new AbortController();
  let timer = 0;
  const alive = () => (clearTimeout(timer), (timer = setTimeout(() => cut.abort(new Error("download stalled")), QUIET_MS)));
  alive();
  try {
    return await take(f, c, got, cut.signal, alive);
  } finally {
    clearTimeout(timer);
  }
}
async function take(f, c, got, signal, alive) {
  const r = await fetch(f.url, { credentials: "omit", cache: "no-store", signal });
  if (!r.ok || !r.body) throw new Error(`download ${r.status}`);
  const out = new Uint8Array(f.bytes);
  const from = r.body.getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await from.read();
    if (done) break;
    alive();
    if (n + value.length > f.bytes) throw new Error("download size");
    out.set(value, n);
    n += value.length;
    got(value.length);
  }
  if (n !== f.bytes) throw new Error("download cut off");
  if (hex(await crypto.subtle.digest("SHA-256", out)) !== f.sha) throw new Error("download changed");
  /* No room, or a private window: it still works this time. */
  if (c) await c.put(at(f), new Response(out)).catch(() => {});
  return out;
}
const unzip = async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());

async function open(m) {
  const files = [m.engine, m.vad, m.pack];
  const c = await store();
  const have = await Promise.all(files.map((f) => kept(f, c)));
  /* Files this version no longer names (an older engine or pack) go, or they would sit on the phone for good. */
  const known = new Set(m.known.map((sha) => at({ sha })));
  if (c) for (const k of await c.keys().catch(() => [])) if (!known.has(k.url)) await c.delete(k).catch(() => {});
  /* Progress is of what has to be downloaded; with everything kept there is none to report. */
  const total = files.reduce((n, f, i) => n + (have[i] ? 0 : f.bytes), 0);
  let sum = 0;
  let said = 0;
  const got = (n) => {
    sum += n;
    const now = Date.now();
    if (now - said > 250 || sum >= total) (said = now), postMessage({ t: "pack", got: sum, total });
  };
  const [engine, vad, pack] = await Promise.all(files.map(async (f, i) => unzip(have[i] || (await download(f, c, got)))));
  const made = await WebAssembly.instantiate(engine, { env: { now: () => performance.now() / 1000 } });
  ex = made.instance.exports;
  const a = put(pack);
  const v = put(vad);
  const e = put(new Uint8Array(512));
  models = ex.tinyasr_load(a, pack.length, v, vad.length, e, 512);
  const why = text(e);
  free(a, pack.length);
  free(v, vad.length);
  free(e, 512);
  if (!models) throw new Error(why || "load");
}

/* The sound inside the WAV: a header this page wrote itself (lib/client/captions.ts wav), read by its chunks anyway. */
function samples(buf) {
  const v = new DataView(buf);
  let o = 12;
  while (o + 8 <= buf.byteLength && v.getUint32(o) !== 0x64617461) o += 8 + v.getUint32(o + 4, true);
  const n = Math.max(0, Math.min(o + 8 <= buf.byteLength ? v.getUint32(o + 4, true) : 0, buf.byteLength - o - 8)) >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = v.getInt16(o + 8 + i * 2, true) / 32768;
  return out;
}
/* A turn of the event loop, so a "stop" sent while a step ran is read before the next one. */
const turn = () =>
  new Promise((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => (ch.port1.close(), r());
    ch.port2.postMessage(0);
  });

async function hear({ id, lang, wav }) {
  const from = performance.now();
  const pcm = samples(wav);
  const l = new TextEncoder().encode(`${lang}\0`);
  const lp = put(l);
  const e = put(new Uint8Array(512));
  const f = ex.tinyasr_file_new(models, lp, 0, e, 512);
  const why = text(e);
  free(lp, l.length);
  free(e, 512);
  if (!f) throw new Error(why || "start");
  const words = [];
  const drain = () => {
    for (let r; (r = ex.tinyasr_file_next(f)); ) for (const w of JSON.parse(text(r))) words.push({ w: w.text, s: w.start, e: w.end });
  };
  try {
    for (let o = 0; o < pcm.length; o += STEP) {
      await turn();
      if (stopped.has(id)) return postMessage({ t: "fail", id, why: "stopped" });
      const part = pcm.subarray(o, o + STEP);
      const p = ex.tinyasr_alloc(part.length * 4);
      if (!p) throw new Error("memory");
      new Float32Array(ex.memory.buffer, p, part.length).set(part);
      ex.tinyasr_file_push(f, p, part.length);
      free(p, part.length * 4);
      drain();
      postMessage({ t: "step", id, done: Math.max(0, ex.tinyasr_file_position(f)), total: pcm.length / 16000 });
    }
    await turn();
    if (stopped.has(id)) return postMessage({ t: "fail", id, why: "stopped" });
    ex.tinyasr_file_finish(f);
    drain();
  } finally {
    ex.tinyasr_file_free(f);
    stopped.delete(id);
  }
  postMessage({ t: "words", id, words, ms: Math.round(performance.now() - from) });
}

/* One thing at a time, in the order asked. A crash inside the engine leaves its memory unusable: the page is told
   without an id and starts a new worker (or stays with Whisper). */
let line = Promise.resolve();
onmessage = ({ data: m }) => {
  if (m.t === "stop") return void stopped.add(m.id);
  line = line.then(async () => {
    try {
      if (m.t === "open") {
        await open(m).catch(async (err) => {
          /* A kept file that will not load must not fail every time: the next try downloads it again. */
          if (!/^download/.test(String(err && err.message)) && self.caches) await caches.delete(KEPT).catch(() => {});
          throw err;
        });
        postMessage({ t: "ready" });
      } else if (m.t === "hear") await hear(m);
    } catch (err) {
      const why = String((err && err.message) || err).slice(0, 200);
      const broken = m.t === "open" || (typeof WebAssembly.RuntimeError === "function" && err instanceof WebAssembly.RuntimeError);
      postMessage(broken ? { t: "fail", why } : { t: "fail", id: m.id, why });
    }
  });
};
