/**
 * R1596: every upload surface goes through the one manager (shared part budget, one job per file), a stop that
 * means "not wanted" cancels instead of leaving a paused job behind, the shared job card's wording and a11y, and
 * captions reading a long video a range at a time instead of whole.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createUploadManager, type JobView } from "../lib/client/upload-manager";
import { createUploadStore } from "../lib/client/upload-store";
import type { UploadOptions, UploadProgress, UploadedMedia } from "../lib/client/upload";
import { jobFigures, UploadJobCard } from "../components/upload/UploadJobCard";
import { chunksOf, rangedMono, type AudioReader } from "../lib/client/captions";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("every surface uploads through the manager", () => {
  const surfaces: [string, string][] = [
    ["components/create/CreateWorkspace.tsx", 'source: o?.source ?? "create"'],
    ["components/create/BulkPlanner.tsx", 'source: "bulk"'],
    ["components/editor/FilePicker.tsx", 'source: "editor"'],
    ["components/clipper/ClipperStudio.tsx", 'source: "clipper"'],
    ["lib/client/clipper.ts", 'source: "clip"'],
    ["components/editor/export/ExportModal.tsx", 'source: "export"'],
    ["components/create/FormatComposer.tsx", 'source: "format"'],
  ];
  for (const [f, source] of surfaces)
    test(f, () => {
      const s = read(f);
      expect(s).toContain(source);
      expect(s).toMatch(/from "(@\/lib\/client|\.)\/upload-manager"/);
      expect(s).not.toMatch(/import \{[^}]*\buploadVideo\b[^}]*\} from "(@\/lib\/client|\.)\/upload"/);
    });
  test("a video shared from the phone is tagged as a share", () => {
    expect(read("components/create/CreateWorkspace.tsx")).toContain('startUpload(f, URL.createObjectURL(f), undefined, { source: "share" });');
  });
  test("the editor's picker sends videos side by side, not one after another", () => {
    const s = read("components/editor/FilePicker.tsx");
    expect(s).not.toContain("pump");
  });
  test("a removed or replaced file is cancelled; leaving the page only pauses", () => {
    const fc = read("components/create/FormatComposer.tsx");
    expect(fc).toContain("if (id) void uploads().cancel(id);");
    expect(fc.match(/dropAll\(\);/g)?.length).toBe(3);
    expect(fc).toContain("for (const c of running.values()) c.abort();");
    const cs = read("components/clipper/ClipperStudio.tsx");
    expect(cs).toContain("if (u?.job.id) void uploads().cancel(u.job.id);");
    expect(cs.match(/dropUpload\(upload\.current\);/g)?.length).toBe(2);
  });
  test("saving a device export can be cancelled", () => {
    const m = read("components/editor/export/ExportModal.tsx");
    expect(m).toContain('{ source: "export", cancelOnAbort: true }');
    expect(m).toContain('aria-label="Cancel saving to Media Library" onClick={() => saveCtrl.current?.abort()}');
    expect(m).toContain("if (!ctrl.signal.aborted) setError(");
  });
});

function slowTransport() {
  return async <M>(f: File, onProgress: UploadProgress, signal?: AbortSignal, opts?: UploadOptions): Promise<UploadedMedia<M>> => {
    for (let i = 1; i <= 50; i++) {
      const release = await opts!.budget!.acquire(signal);
      try {
        await tick(5);
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        onProgress(i / 50, 1);
      } finally {
        release();
      }
    }
    return { media: { id: `m-${f.name}`, status: "ready" } as M };
  };
}

describe("the manager's call shape", () => {
  const file = (name: string) => new File([new Uint8Array(1024)], name, { type: "video/mp4", lastModified: 1 });
  const make = (beacons: string[]) =>
    createUploadManager({ locks: null, channel: null, fingerprint: async (f) => `${f.name}:${f.size}`, store: createUploadStore(null), transport: slowTransport(), beacon: (b) => beacons.push((b as { event: string }).event) });
  test("cancelOnAbort: the stop cancels the job, with no paused beacon first", async () => {
    const beacons: string[] = [];
    const m = make(beacons);
    const ctrl = new AbortController();
    let id = "";
    const p = m.upload(file("a.mp4"), () => {}, ctrl.signal, { source: "export", cancelOnAbort: true, onJob: (j) => (id = j) });
    await tick(20);
    ctrl.abort();
    await expect(p).rejects.toThrow();
    await tick(5);
    expect(m.get(id)).toBeNull();
    expect(beacons).toEqual(["aborted"]);
  });
  test("without it the stop pauses, and the same file picked again resumes the job", async () => {
    const m = make([]);
    const ctrl = new AbortController();
    let id = "";
    const p = m.upload(file("b.mp4"), () => {}, ctrl.signal, { source: "format", onJob: (j) => (id = j) });
    await tick(20);
    ctrl.abort();
    await expect(p).rejects.toThrow();
    expect(m.get(id)?.phase).toBe("paused");
    let again = "";
    const r = await m.upload(file("b.mp4"), () => {}, undefined, { source: "format", onJob: (j) => (again = j) });
    expect(again).toBe(id);
    expect((r.media as { id: string }).id).toBe("m-b.mp4");
  });
  test("a surface's own cancel then abort (FormatComposer, ClipperStudio) only cancels", async () => {
    const beacons: string[] = [];
    const m = make(beacons);
    const ctrl = new AbortController();
    let id = "";
    const p = m.upload(file("c.mp4"), () => {}, ctrl.signal, { source: "clipper", onJob: (j) => (id = j) });
    await tick(20);
    void m.cancel(id);
    ctrl.abort();
    await expect(p).rejects.toThrow();
    await tick(5);
    expect(beacons).toEqual(["aborted"]);
  });
});

const view = (o: Partial<JobView>): JobView => ({ id: "j:1", name: "trip.mp4", size: 200 * 1048576, source: "create", phase: "uploading", bytes: 50 * 1048576, left: 150 * 1048576, fraction: 0.25, speed: 5 * 1048576, eta: 30, partsDone: 2, partsTotal: 8, active: 4, needsFile: false, ...o });

describe("the job card", () => {
  test("figures while sending: bytes, what is left, percent, speed, time left, parts", () => {
    const f = jobFigures(view({}));
    expect(f).toMatchObject({ label: "Uploading", pct: 25, speed: "5 MB/s", eta: "30 s left", parts: "2 of 8 parts", busy: true });
    expect(f.bytes).toContain("of 200 MB");
    expect(f.left).toContain("to go");
  });
  test("99% until the server has the file; no speed once it stops moving", () => {
    expect(jobFigures(view({ fraction: 1, phase: "verifying" })).pct).toBe(99);
    expect(jobFigures(view({ phase: "paused" })).speed).toBeNull();
    expect(jobFigures(view({ phase: "processing", bytes: 200 * 1048576, left: 0 })).pct).toBe(100);
    expect(jobFigures(view({ phase: "paused", needsFile: true })).label).toBe("Pick the file again");
  });
  test("a progressbar with its value, labelled controls, the one line about keeping the screen open", () => {
    const html = renderToStaticMarkup(createElement(UploadJobCard, { job: view({}), onPause: () => {}, onCancel: () => {} }));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('aria-label="Pause uploading trip.mp4"');
    expect(html).toContain('aria-label="Cancel uploading trip.mp4"');
    expect(html.match(/min-h-11/g)?.length).toBe(2);
    expect(html).toContain("motion-reduce:");
    expect(html).toContain("Keep this screen open. If it closes, pick the file again and it continues.");
    const failed = renderToStaticMarkup(createElement(UploadJobCard, { job: view({ phase: "failed", error: { message: "The upload didn't go through." } }), onRetry: () => {} }));
    expect(failed).toContain("Didn&#x27;t upload");
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Try again");
  });
});

/** A stand-in for mediabunny: 48 kHz stereo in 1 s buffers, read from the blob one slice at a time. */
function reader(seconds: number, opts: { tone?: number } = {}) {
  let slices = 0;
  const open = async (blob: Blob): Promise<AudioReader> => ({
    duration: seconds,
    async *buffers() {
      const step = Math.floor(blob.size / seconds);
      for (let s = 0; s < seconds; s++) {
        await blob.slice(s * step, (s + 1) * step).arrayBuffer();
        slices++;
        const l = new Float32Array(48_000).fill(opts.tone ?? 0.5);
        const r = new Float32Array(48_000).fill(-(opts.tone ?? 0.5) / 2);
        yield { buffer: { sampleRate: 48_000, numberOfChannels: 2, length: 48_000, getChannelData: (c: number) => (c ? r : l) } as never, timestamp: s };
      }
    },
    close() {},
  });
  return { open, get slices() {
    return slices;
  } };
}

/** A 500 MB "file" whose whole-file read is refused, and whose slices are small. */
function bigFake(size = 500 * 1048576) {
  const whole = () => Promise.reject(new Error("read the whole file"));
  const blob = { size, type: "video/mp4", arrayBuffer: whole, slice: (a: number, b: number) => new Blob([new Uint8Array(Math.min(b, size) - a)]) };
  return blob as unknown as Blob;
}

describe("captions read the soundtrack in ranges", () => {
  test("a 500 MB video: never read whole, 16 kHz mono out, memory stays near the output size", async () => {
    Bun.gc(true);
    const before = process.memoryUsage().rss;
    const r = reader(120);
    const mono = await rangedMono(bigFake(), undefined, r.open);
    Bun.gc(true);
    const grew = process.memoryUsage().rss - before;
    expect(mono!.length).toBe(120 * 16_000);
    expect(r.slices).toBe(120);
    expect(grew).toBeLessThan(150 * 1048576);
    expect(mono![1234]).toBeCloseTo(0.125, 5);
    const chunks = chunksOf(mono!);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.blob.type === "audio/wav" && !c.silent)).toBe(true);
  });
  test("silence is still marked silent", async () => {
    const mono = await rangedMono(bigFake(10 * 1048576), undefined, reader(5, { tone: 0 }).open);
    expect(chunksOf(mono!).every((c) => c.silent)).toBe(true);
  });
  test("no decoder for it: null, so the caller falls back", async () => {
    expect(await rangedMono(bigFake(), undefined, async () => null)).toBeNull();
    expect(await rangedMono(bigFake(), undefined, async () => ({ duration: 0, buffers: async function* () {}, close() {} }))).toBeNull();
  });
  test("a stop ends the read", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(rangedMono(bigFake(), ctrl.signal, reader(10).open)).rejects.toThrow("stopped");
  });
  test("audioChunks tries the ranged read first and reads the file whole only as a fallback", () => {
    const c = read("lib/client/captions.ts");
    expect(c.indexOf("await rangedMono(src, signal)")).toBeLessThan(c.indexOf("await src.arrayBuffer()"));
    expect(c).toContain('new mb.BlobSource(blob)');
  });
});
