import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setPriority } from "node:os";
import { cgroupV1, cgroupV2, progressSeconds, vmHwm, type MemSample } from "./render-core";

/**
 * R1361: runs ffmpeg / ffprobe for the clip renderer. No "server-only" so the real-video test script runs the exact
 * same spawn code. On Linux the child is niced (the web server shares the container's half CPU and must stay quick).
 */

export interface RunResult {
  code: number | null;
  stdout: string;
  /** The last few KB of stderr: the server log and the ClipEvent get it, never the creator. */
  stderrTail: string;
  timedOut: boolean;
  aborted: boolean;
  /** Stopped because `watch` said so (the memory guard). */
  watched: boolean;
  ms: number;
}

const TAIL = 4000;

export interface Watch {
  everyMs: number;
  /** Called with the child's pid every `everyMs`; true stops the child at once. */
  check: (pid: number) => boolean;
}

export function runTool(bin: string, args: string[], o: { cwd?: string; timeoutMs: number; signal?: AbortSignal; onProgress?: (sec: number) => void; nice?: number; keepStdout?: boolean; watch?: Watch; oomFirst?: boolean }): Promise<RunResult> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let watched = false;
    const child = spawn(bin, args, { cwd: o.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    if (process.platform === "linux" && child.pid) {
      try {
        setPriority(child.pid, o.nice ?? 10);
      } catch {
        /* not allowed here: run at normal priority */
      }
      // If the kernel must kill something in this container, it picks ffmpeg, never the web server.
      if (o.oomFirst) setOomFirst(child.pid);
    }
    const kill = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => ((timedOut = true), kill()), o.timeoutMs);
    const onAbort = () => ((aborted = true), kill());
    const watcher = o.watch && child.pid ? setInterval(() => {
      if (!watched && o.watch!.check(child.pid!)) (watched = true), kill();
    }, o.watch.everyMs) : null;
    o.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (b: Buffer) => {
      const s = b.toString("utf8");
      if (o.keepStdout) stdout += s;
      if (o.onProgress) {
        const sec = progressSeconds(s);
        if (sec !== null) o.onProgress(sec);
      }
    });
    child.stderr.on("data", (b: Buffer) => {
      stderr = (stderr + b.toString("utf8")).slice(-TAIL);
    });
    const done = (code: number | null) => {
      clearTimeout(timer);
      if (watcher) clearInterval(watcher);
      o.signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderrTail: stderr, timedOut, aborted, watched, ms: Date.now() - t0 });
    };
    child.on("error", (e) => {
      stderr = (stderr + `\n${(e as Error).message}`).slice(-TAIL);
      done(null);
    });
    child.on("close", (code) => done(code));
  });
}

/** ffprobe's JSON answer, or null with the reason in stderrTail. */
export async function probeJson(ffprobe: string, args: string[], timeoutMs = 60_000) {
  const r = await runTool(ffprobe, args, { timeoutMs, keepStdout: true });
  if (r.code !== 0) return { json: null, run: r };
  try {
    return { json: JSON.parse(r.stdout) as { streams?: Record<string, unknown>[]; format?: Record<string, unknown> }, run: r };
  } catch {
    return { json: null, run: r };
  }
}

/* ------------------------------------------------------------------ memory (Linux; null elsewhere) */

const read = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

/** The container's memory now: cgroup v2, else v1, else null (Windows, macOS, no cgroup). */
export function readMemory(): MemSample | null {
  if (process.platform !== "linux") return null;
  const v2 = cgroupV2(read("/sys/fs/cgroup/memory.max"), read("/sys/fs/cgroup/memory.current"), read("/sys/fs/cgroup/memory.stat"));
  if (v2) return v2;
  const d = "/sys/fs/cgroup/memory";
  return cgroupV1(read(`${d}/memory.limit_in_bytes`), read(`${d}/memory.usage_in_bytes`), read(`${d}/memory.stat`));
}

/** Peak resident memory of a running process, bytes (null when /proc is not there). */
export const readHwm = (pid: number) => vmHwm(read(`/proc/${pid}/status`));

function setOomFirst(pid: number) {
  try {
    writeFileSync(`/proc/${pid}/oom_score_adj`, "1000");
  } catch {
    /* best effort */
  }
}
