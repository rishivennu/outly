/**
 * R1633: the page's side of the speech worker (lib/client/on-device-asr.ts) with a stand-in worker and a hand-driven clock.
 * The rule under test: it answers with words or with null (use Whisper), it never hangs and never fails a run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createDeviceAsr, PACK_PATIENCE_MS, type DeviceDeps, type DeviceNews } from "../lib/client/on-device-asr";
import { ASR_FILES, ASR_VERSION, type DeviceHint } from "../lib/captions/asr-pack";
import { postChunk, type AudioChunk } from "../lib/client/captions";

const urls = Object.fromEntries(ASR_FILES.map((f) => [f.name, `https://files.test/${f.name}`]));
const TE: DeviceHint = { v: ASR_VERSION, lang: "te", urls };
const HI: DeviceHint = { v: ASR_VERSION, lang: "hi", urls };
const part = (offset = 0, duration = 60) => ({ blob: new Blob([new Uint8Array(64)]), offset, duration });
const wordsFor = (d = 60) => Array.from({ length: Math.floor(d) }, (_, i) => ({ w: `మాట${i}`, s: i, e: i + 0.6 }));
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
};

function rig(o: { able?: DeviceDeps["able"]; saved?: Map<string, string> } = {}) {
  const workers: { sent: any[]; dead: boolean; say: (m: unknown) => void; crash: (m: string) => void }[] = [];
  let now = 1_000_000;
  const ticks = new Set<() => void>();
  const timers = new Set<{ at: number; cb: () => void }>();
  const tracked: Record<string, unknown>[] = [];
  const saved = o.saved ?? new Map<string, string>();
  const asr = createDeviceAsr({
    spawn: () => {
      const w = { onmessage: null as any, onerror: null as any, postMessage: (m: unknown) => void rec.sent.push(m), terminate: () => void (rec.dead = true) };
      const rec = { sent: [] as any[], dead: false, say: (m: unknown) => w.onmessage?.({ data: m }), crash: (message: string) => w.onerror?.({ message }) };
      workers.push(rec);
      return w;
    },
    able: o.able ?? (() => ({ fast: true })),
    now: () => now,
    everySecond: (cb) => {
      ticks.add(cb);
      return () => ticks.delete(cb);
    },
    later: (cb, ms) => {
      const t = { at: now + ms, cb };
      timers.add(t);
      return () => timers.delete(t);
    },
    store: () => ({ getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) }),
    track: ((_: string, p: Record<string, unknown>) => void tracked.push(p)) as DeviceDeps["track"],
  });
  const pass = async (s: number) => {
    for (let i = 0; i < s; i++) {
      now += 1000;
      for (const t of [...ticks]) t();
      for (const t of [...timers]) if (t.at <= now) (timers.delete(t), t.cb());
    }
    await settle();
  };
  return { asr, workers, tracked, saved, pass, ticking: () => ticks.size, timers: () => timers.size };
}
const live = () => new AbortController().signal;

describe("one part", () => {
  test("downloads, hears and answers on the video's clock; the second part needs no new worker", async () => {
    const r = rig();
    const news: DeviceNews[] = [];
    const p = r.asr.hear(part(60), TE, live(), { onNews: (n) => news.push(n) });
    await settle();
    const [w] = r.workers;
    expect(w.sent[0].t).toBe("open");
    expect(w.sent[0].pack.url).toBe("https://files.test/ta-te-kn-ml.tzf.gz");
    expect(w.sent[0].engine.url).toContain("relaxed");
    w.say({ t: "pack", got: 10, total: 40 });
    w.say({ t: "ready" });
    await settle();
    expect(w.sent[1]).toMatchObject({ t: "hear", lang: "te" });
    w.say({ t: "step", id: w.sent[1].id, done: 30, total: 60 });
    w.say({ t: "words", id: w.sent[1].id, words: wordsFor() });
    const out = (await p)!;
    expect(out[0]).toEqual({ w: "మాట0", s: 60, e: 60.6 });
    expect(out).toHaveLength(60);
    expect(news).toEqual([{ lang: "te", pack: 0.25 }, { lang: "te", part: 0 }, { lang: "te", part: 0.5 }]);
    expect(r.tracked.at(-1)).toMatchObject({ outcome: "device", language: "te", audio_s: 60 });
    const q = r.asr.hear(part(0), TE, live());
    await settle();
    expect(r.workers).toHaveLength(1);
    w.say({ t: "words", id: w.sent[2].id, words: wordsFor() });
    expect(await q).toHaveLength(60);
    expect(r.ticking()).toBe(0);
  });
  test("parts asked together are heard one after the other", async () => {
    const r = rig();
    const a = r.asr.hear(part(0), TE, live());
    const b = r.asr.hear(part(60), TE, live());
    await settle();
    const [w] = r.workers;
    w.say({ t: "ready" });
    await settle();
    expect(w.sent.filter((m) => m.t === "hear")).toHaveLength(1);
    w.say({ t: "words", id: w.sent[1].id, words: wordsFor() });
    expect((await a)![0].s).toBe(0);
    await settle();
    w.say({ t: "words", id: w.sent[2].id, words: wordsFor() });
    expect((await b)![0].s).toBe(60);
  });
  test("another language closes the first worker and opens its own", async () => {
    const r = rig();
    const a = r.asr.hear(part(), TE, live());
    await settle();
    r.workers[0].say({ t: "ready" });
    await settle();
    r.workers[0].say({ t: "words", id: r.workers[0].sent[1].id, words: wordsFor() });
    await a;
    const b = r.asr.hear(part(), HI, live());
    await settle();
    expect(r.workers[0].dead).toBe(true);
    expect(r.workers[1].sent[0].pack.url).toContain("hi-mr-ur");
    r.workers[1].say({ t: "ready" });
    await settle();
    r.workers[1].say({ t: "words", id: r.workers[1].sent[1].id, words: wordsFor() });
    expect(await b).toHaveLength(60);
  });
});

describe("Whisper instead", () => {
  test("a device that can't run it never starts a worker", async () => {
    const r = rig({ able: () => null });
    expect(r.asr.able()).toBe(false);
    expect(await r.asr.hear(part(), TE, live())).toBeNull();
    expect(r.workers).toHaveLength(0);
  });
  test("a slow download is waited for 45 s, then goes on for next time", async () => {
    const r = rig();
    const p = r.asr.hear(part(), TE, live());
    await settle();
    await r.pass(PACK_PATIENCE_MS / 1000 - 1);
    expect(r.tracked).toHaveLength(0);
    await r.pass(1);
    expect(await p).toBeNull();
    expect(r.tracked.at(-1)).toMatchObject({ outcome: "whisper", why: "late" });
    expect(r.workers[0].dead).toBe(false);
    r.workers[0].say({ t: "ready" });
    const q = r.asr.hear(part(), TE, live());
    await settle();
    r.workers[0].say({ t: "words", id: r.workers[0].sent[1].id, words: wordsFor() });
    expect(await q).toHaveLength(60);
  });
  test("a failed download or a worker that won't start rests for ten minutes, then may try again", async () => {
    for (const how of ["say", "crash"] as const) {
      const r = rig();
      const p = r.asr.hear(part(), TE, live());
      await settle();
      if (how === "say") r.workers[0].say({ t: "fail", why: "download 403" });
      else r.workers[0].crash("blocked");
      expect(await p).toBeNull();
      expect(r.workers[0].dead).toBe(true);
      expect(r.asr.able()).toBe(false);
      await r.pass(601);
      expect(r.asr.able()).toBe(true);
    }
  });
  test("too slow: the worker goes, every waiting part gets Whisper, and the device is left alone for a day", async () => {
    const r = rig();
    const a = r.asr.hear(part(0), TE, live());
    const b = r.asr.hear(part(60), TE, live());
    await settle();
    const [w] = r.workers;
    w.say({ t: "ready" });
    await settle();
    await r.pass(20);
    w.say({ t: "step", id: w.sent[1].id, done: 20, total: 60 }); // 1 s a second: 60 s for a part that may take 48
    expect(r.workers[0].dead).toBe(false); // near enough to be given its chance
    await r.pass(29);
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    expect(r.workers[0].dead).toBe(true);
    expect(r.asr.able()).toBe(false);
    expect(rig({ saved: r.saved }).asr.able()).toBe(false); // the next page too
    await r.pass(24 * 3600);
    expect(r.asr.able()).toBe(true);
  });
  test("hopelessly slow is known a third of the way in", async () => {
    const r = rig();
    const p = r.asr.hear(part(), TE, live());
    await settle();
    r.workers[0].say({ t: "ready" });
    await settle();
    await r.pass(25);
    r.workers[0].say({ t: "step", id: r.workers[0].sent[1].id, done: 20, total: 60 });
    expect(await p).toBeNull();
    expect(r.tracked.at(-1)).toMatchObject({ outcome: "whisper", why: "too slow", took_s: 25 });
  });
  test("one part that fails, hears nobody or comes back with broken times falls back alone", async () => {
    const r = rig();
    for (const answer of [(id: number) => ({ t: "fail", id, why: "memory" }), (id: number) => ({ t: "words", id, words: [] }), (id: number) => ({ t: "words", id, words: Array.from({ length: 40 }, () => ({ w: "x", s: 0, e: 0 })) })]) {
      const p = r.asr.hear(part(), TE, live());
      await settle();
      const [w] = r.workers;
      if (w.sent.length === 1) (w.say({ t: "ready" }), await settle());
      w.say(answer(w.sent.at(-1).id));
      expect(await p).toBeNull();
    }
    expect(r.workers).toHaveLength(1);
    expect(r.asr.able()).toBe(true);
  });
});

describe("a long video", () => {
  test("is heard here only by a quick device; a short one still is", async () => {
    const r = rig();
    const take = async (s: number, maxPace?: number) => {
      const p = r.asr.hear(part(), TE, live(), { maxPace });
      await settle();
      const w = r.workers[0];
      if (w.sent.length === 1) (w.say({ t: "ready" }), await settle());
      await r.pass(s);
      w.say({ t: "words", id: w.sent.at(-1).id, words: wordsFor() });
      return p;
    };
    expect(await take(12, 0.25)).toHaveLength(60); // 0.2 of its length
    expect(await take(20, 0.25)).toHaveLength(60); // the part that shows it got slow still counts
    expect(await r.asr.hear(part(), TE, live(), { maxPace: 0.25 })).toBeNull();
    expect(await take(20)).toHaveLength(60);
    expect(r.asr.able()).toBe(true);
  });
});

describe("Stop and idle", () => {
  test("Stop answers at once, in the middle of a part and during the download", async () => {
    const r = rig();
    const c = new AbortController();
    const p = r.asr.hear(part(), TE, c.signal).catch((e) => e.name);
    await settle();
    r.workers[0].say({ t: "ready" });
    await settle();
    c.abort();
    expect(await p).toBe("AbortError");
    expect(r.workers[0].sent.at(-1)).toEqual({ t: "stop", id: r.workers[0].sent[1].id });
    expect(r.workers[0].dead).toBe(false);
    r.workers[0].say({ t: "fail", id: r.workers[0].sent[1].id, why: "stopped" });
    await settle();
    expect(r.ticking()).toBe(0);

    const s = rig();
    const d = new AbortController();
    const q = s.asr.hear(part(), TE, d.signal).catch((e) => e.name);
    await settle();
    d.abort();
    expect(await q).toBe("AbortError");
    expect(s.workers[0].dead).toBe(true); // nobody waits for the download any more
    expect(s.asr.able()).toBe(true);
  });
  test("an idle minute frees the memory; using it again within the minute keeps it", async () => {
    const r = rig();
    const once = async () => {
      const p = r.asr.hear(part(), TE, live());
      await settle();
      const w = r.workers.at(-1)!;
      if (w.sent.length === 1) (w.say({ t: "ready" }), await settle());
      w.say({ t: "words", id: w.sent.at(-1).id, words: wordsFor() });
      await p;
      await settle();
    };
    await once();
    await r.pass(40);
    await once();
    await r.pass(40);
    expect(r.workers[0].dead).toBe(false);
    await r.pass(25);
    expect(r.workers[0].dead).toBe(true);
    await once();
    expect(r.workers).toHaveLength(2);
  });
});

describe("a run: who hears which part", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => void (globalThis.fetch = realFetch));
  const chunk = (index: number): AudioChunk => ({ index, offset: index * 60, duration: 60, from: index * 60, to: index * 60 + 60, blob: new Blob([new Uint8Array(64)]) });
  const LINES = { maxChars: 20 };
  let run = 0;
  /** `hears`: what the device answers, part by part (null = not this one). */
  function flow(hears: (string | null)[], o: { able?: boolean; hint?: unknown } = {}) {
    const asked: URLSearchParams[] = [];
    const untils: (number | undefined)[] = [];
    globalThis.fetch = (async (u: string) => {
      const q = new URL(String(u), "http://x.test").searchParams;
      asked.push(q);
      return Response.json({ words: [{ w: "whisper", s: 0, e: 1 }], language: "te", lines: LINES, ...(q.get("device") ? { device: o.hint === undefined ? TE : o.hint } : {}) });
    }) as unknown as typeof fetch;
    const ears = {
      able: () => o.able ?? true,
      hear: async (_c: unknown, _h: unknown, _s: unknown, opt: { until?: number } = {}) => {
        untils.push(opt.until);
        const x = hears.shift();
        return x ? [{ w: x, s: 0, e: 1 }] : null;
      },
    };
    const id = `run-flow-${++run}`;
    const send = async (i: number) => postChunk(chunk(i), { ref: "v", run: id }, live(), undefined, ears);
    return { send, asked, untils };
  }
  test("the first part is always charged and heard by Whisper, then the device's words win; the others never leave it", async () => {
    const f = flow(["device0", "device1"]);
    expect(await f.send(0)).toEqual({ words: [{ w: "device0", s: 0, e: 1 }], language: "te", lines: LINES } as never);
    expect(await f.send(1)).toEqual({ words: [{ w: "device1", s: 0, e: 1 }], language: "te", lines: LINES } as never);
    expect(f.asked).toHaveLength(1);
    expect(f.asked[0].get("device")).toBe("1");
    expect(f.untils[0]).toBe(f.untils[1]); // one wait for the download per run, not one per part
  });
  test("three words where Whisper heard ten: Whisper's are kept", async () => {
    globalThis.fetch = (async () => Response.json({ words: Array.from({ length: 10 }, (_, i) => ({ w: "whisper", s: i, e: i + 0.5 })), language: "te", lines: LINES, device: TE })) as unknown as typeof fetch;
    const few = { able: () => true, hear: async () => [0, 1, 2].map((s) => ({ w: "device", s, e: s + 0.5 })) };
    expect((await postChunk(chunk(0), { ref: "v", run: "run-few" }, live(), undefined, few)).words).toHaveLength(10);
  });
  test("a part the device can't do gets Whisper's words, the same call as before", async () => {
    const f = flow([null, null, "device2"]);
    for (const [i, want] of [[0, "whisper"], [1, "whisper"], [2, "device2"]] as const) expect((await f.send(i)).words[0].w).toBe(want);
    expect(f.asked.map((q) => [q.get("chunk"), q.get("device")])).toEqual([["0", "1"], ["1", null]]);
  });
  test("a device that can't run it asks for nothing new; no links or an unknown language keeps Whisper", async () => {
    const no = flow(["never"], { able: false });
    expect((await no.send(0)).words[0].w).toBe("whisper");
    expect(no.asked[0].has("device")).toBe(false);
    const none = flow(["never"], { hint: null });
    expect((await none.send(0)).words[0].w).toBe("whisper");
    expect((await none.send(1)).words[0].w).toBe("whisper");
    expect(none.asked).toHaveLength(2);
  });
});
