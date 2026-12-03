/**
 * R1366: clips render on a Render one-off job, never in the web process. The pure decisions (alive, starting, the
 * Render job check, the money caps), the single claim when five requests race, the undo when the API fails, the
 * internal route's 404/401/200, job-mode dispatch never queueing a render here, and the sweep asking for a worker.
 */
import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ALIVE_MS,
  BACKOFF_FIRST_MS,
  BACKOFF_MAX_MS,
  JOB_WALL_MS,
  STARTING_MS,
  STARTS_PER_DAY,
  STARTS_PER_HOUR,
  WORKER_KEY,
  afterFailedStart,
  afterStart,
  backoffMs,
  claimed,
  goneEarly,
  retryAt,
  decide,
  jobFinished,
  missingWorkerVar,
  parseRow,
  pruneStarts,
  stateOf,
} from "../lib/clipper/worker-core";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

// The portable ffmpeg when this machine has it, so the inline check below really runs (renderer() needs both tools).
const PORTABLE = process.env.TEST_FFMPEG_DIR ?? "";
if (PORTABLE && existsSync(`${PORTABLE}/ffmpeg.exe`)) Object.assign(process.env, { FFMPEG_PATH: `${PORTABLE}/ffmpeg.exe`, FFPROBE_PATH: `${PORTABLE}/ffprobe.exe` });

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

let db: typeof import("../lib/db").db;
let env: typeof import("../lib/env").env;
let worker: typeof import("../lib/clipper/worker");
let jobs: typeof import("../lib/clipper/jobs");
let sweep: typeof import("../lib/clipper/render-sweep");
let handlers: typeof import("../lib/queue/handlers");
const queued: { name: string; payload: unknown }[] = [];

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
const calls: Call[] = [];
const realFetch = globalThis.fetch;
/** The fake Render API: `post` answers a start, `get` a job check. */
let api: { post: () => Promise<Response>; get: () => Promise<Response> };
const ok201 = (id = "job-test-1") => async () => {
  await new Promise((r) => setTimeout(r, 30)); // a real API takes a while: the racers all decide meanwhile
  return new Response(JSON.stringify({ id, planId: "plan-srv-008", serviceId: "srv-test", startCommand: "sh scripts/clip-worker.sh" }), { status: 201 });
};

beforeAll(async () => {
  const realQueue = await import("../lib/queue");
  mock.module("../lib/queue", () => ({ ...realQueue, enqueue: async (name: string, payload: unknown) => void queued.push({ name, payload }) }));
  ({ db } = await import("../lib/db"));
  ({ env } = await import("../lib/env"));
  worker = await import("../lib/clipper/worker");
  jobs = await import("../lib/clipper/jobs");
  sweep = await import("../lib/clipper/render-sweep");
  handlers = await import("../lib/queue/handlers");
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://api.render.com/")) return realFetch(input, init);
    const method = init?.method ?? "GET";
    calls.push({ url, method, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : null });
    return method === "POST" ? api.post() : api.get();
  }) as typeof fetch;
});

afterEach(async () => {
  calls.length = 0;
  queued.length = 0;
  await db.setting.deleteMany({ where: { key: WORKER_KEY } });
  Object.assign(env, { CLIPPER_RENDER_MODE: undefined, RENDER_API_KEY: "", RENDER_SERVICE_ID: "", CLIPPER_WORKER: "", CRON_SECRET: "" });
});

function jobMode() {
  Object.assign(env, { CLIPPER_RENDER_MODE: "job", RENDER_API_KEY: "rnd_testkey_0123456789abcdef", RENDER_SERVICE_ID: "srv-test" });
  api = { post: ok201(), get: async () => new Response(JSON.stringify({ status: "succeeded", finishedAt: new Date().toISOString() })) };
}
const row = async () => parseRow((await db.setting.findUnique({ where: { key: WORKER_KEY } }))?.value);
const posts = () => calls.filter((c) => c.method === "POST");

async function clipFor(tag: string, extra: Record<string, unknown> = {}) {
  const user = await db.user.create({ data: { email: `w1366-${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@test.dev`, name: tag, passwordHash: "x" } });
  const job = await db.clipJob.create({ data: { ownerId: user.id, status: "running", stage: "render", settings: "{}" } as never });
  const clip = await db.generatedClip.create({ data: { jobId: job.id, ownerId: user.id, start: 0, end: 20, title: tag, auto: true, status: "draft", renderStatus: "pending", renderPhase: "queued", renderHeartbeatAt: new Date(), ...extra } as never });
  return { user, job, clip };
}

describe("R1366 decisions (pure)", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

  test("heartbeat, start in flight, the Render check, then a start", () => {
    expect(decide({}, now)).toEqual({ kind: "start" });
    expect(decide({ heartbeatAt: ago(ALIVE_MS - 1000) }, now)).toEqual({ kind: "alive" });
    expect(decide({ heartbeatAt: ago(ALIVE_MS + 1000) }, now)).toEqual({ kind: "start" });
    expect(decide({ requestedAt: ago(STARTING_MS - 1000) }, now)).toEqual({ kind: "starting" });
    // A heartbeat older than the request belongs to the previous worker: still starting.
    expect(decide({ requestedAt: ago(60_000), heartbeatAt: ago(200_000) }, now)).toEqual({ kind: "starting" });
    // Requested 10 minutes ago, heartbeat gone: ask Render whether that job still runs before starting another.
    const quiet = { renderJobId: "job-a", requestedAt: ago(10 * 60_000), heartbeatAt: ago(5 * 60_000) };
    expect(decide(quiet, now)).toEqual({ kind: "check", jobId: "job-a" });
    expect(decide(quiet, now, true)).toEqual({ kind: "alive" });
    expect(decide(quiet, now, false)).toEqual({ kind: "start" });
    expect(decide({ ...quiet, requestedAt: ago(JOB_WALL_MS + 1000) }, now)).toEqual({ kind: "start" }); // past its own wall clock
    expect(stateOf(quiet, now)).toBe("idle");
    expect(stateOf({ heartbeatAt: ago(1000) }, now)).toBe("alive");
    expect(stateOf({ requestedAt: ago(1000) }, now)).toBe("starting");
  });

  test("the money caps: 12 starts in a rolling hour, 60 in a UTC day", () => {
    const hour = Array.from({ length: STARTS_PER_HOUR }, (_, i) => ago(i * 4 * 60_000 + 5 * 60_000));
    expect(decide({ starts: hour }, now)).toEqual({ kind: "capped", why: "hour" });
    expect(decide({ starts: hour.slice(1) }, now)).toEqual({ kind: "start" });
    // 60 today (all more than an hour ago, since 00:00 UTC): the day cap.
    const day = Array.from({ length: STARTS_PER_DAY }, (_, i) => new Date(Date.UTC(2026, 11, 3, 0, 5 + i * 10)).toISOString());
    expect(decide({ starts: day }, now)).toEqual({ kind: "capped", why: "day" });
    // Yesterday's starts do not count today.
    const yesterday = day.map((s) => new Date(Date.parse(s) - 24 * 3_600_000 + 60_000).toISOString());
    expect(decide({ starts: yesterday }, now)).toEqual({ kind: "start" });
    expect(pruneStarts([ago(25 * 3_600_000), ago(1000)], now)).toEqual([ago(1000)]);
    const c = claimed({ starts: [ago(25 * 3_600_000)], renderJobId: "old", heartbeatAt: ago(500_000) }, now);
    expect(c).toEqual({ renderJobId: null, requestedAt: now.toISOString(), heartbeatAt: ago(500_000), starts: [now.toISOString()] });
  });

  test("after a failed start: 60 s, doubling, at most 15 min; a success resets it; a failure uses up no cap", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 30].map(backoffMs)).toEqual([0, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000, BACKOFF_MAX_MS]);
    expect(BACKOFF_FIRST_MS).toBe(60_000);
    const before = { starts: [ago(30 * 60_000)] };
    const claim = claimed(before, now);
    // First failure: the claim and its start entry are gone, the backoff holds the next start for 60 s.
    const f1 = afterFailedStart(claim, claim, before, now)!;
    expect(f1.requestedAt).toBeNull();
    expect(f1.starts).toEqual(before.starts);
    expect(f1.fails).toBe(1);
    const at = (ms: number) => new Date(now.getTime() + ms);
    expect(decide(f1, at(59_000))).toEqual({ kind: "backoff", retryAt: at(60_000).toISOString() });
    expect(decide(f1, at(60_000))).toEqual({ kind: "start" });
    expect(stateOf(f1, at(1000))).toBe("idle");
    expect(retryAt(f1, at(1000))).toBe(at(60_000).toISOString());
    expect(retryAt(f1, at(61_000))).toBeNull();
    // Five failures in a row: 15 minutes, and still no start counted against the hour or the day.
    let r = f1;
    for (let i = 2; i <= 6; i++) {
      const t = at(i * 3_600_000);
      const c = claimed(r, t);
      r = afterFailedStart(c, c, r, t)!;
    }
    expect(r.fails).toBe(6);
    expect(r.starts).toEqual(before.starts);
    const last = Date.parse(r.failedAt!);
    expect(decide(r, new Date(last + BACKOFF_MAX_MS - 1000)).kind).toBe("backoff");
    expect(decide(r, new Date(last + BACKOFF_MAX_MS)).kind).toBe("start");
    // A start that succeeds resets the count.
    const t = new Date(last + BACKOFF_MAX_MS);
    const c = claimed(r, t);
    expect(afterStart(c, c, "job-ok")).toMatchObject({ renderJobId: "job-ok", fails: 0, failedAt: null, requestedAt: t.toISOString() });
    // A row another start already moved on is left alone.
    expect(afterFailedStart({ ...c, requestedAt: ago(1) }, c, r, t)).toBeNull();
    expect(afterStart({ ...c, requestedAt: ago(1) }, c, "x")).toBeNull();
  });

  test("a job that died before its server came up frees the slot and counts as a failed start", () => {
    const req = { requestedAt: ago(40_000), renderJobId: "job-dead", heartbeatAt: ago(30 * 60_000), starts: [ago(40_000)], fails: 0 };
    expect(decide(req, now).kind).toBe("starting");
    const g = goneEarly(req, now)!;
    expect(g).toMatchObject({ requestedAt: null, renderJobId: null, fails: 1, failedAt: now.toISOString(), starts: [ago(40_000)] }); // it ran and was billed: the start stays counted
    expect(decide(g, now).kind).toBe("backoff");
    expect(goneEarly({ ...req, heartbeatAt: ago(10_000) }, now)).toBeNull(); // a worker beat since the request: not ours to clear
    expect(goneEarly({ heartbeatAt: ago(10_000) }, now)).toBeNull();
  });

  test("row parsing, configuration and Render job statuses", () => {
    expect(parseRow("not json")).toEqual({});
    expect(parseRow("[1]")).toEqual({});
    expect(parseRow(JSON.stringify({ renderJobId: 5, starts: ["x", "2026-12-03T00:00:00.000Z"], fails: -2 }))).toEqual({ renderJobId: null, requestedAt: null, heartbeatAt: null, starts: ["2026-12-03T00:00:00.000Z"], failedAt: null, fails: 0 });
    expect(missingWorkerVar({})).toBe("RENDER_API_KEY");
    expect(missingWorkerVar({ RENDER_API_KEY: "k" })).toBe("RENDER_SERVICE_ID");
    expect(missingWorkerVar({ RENDER_API_KEY: "k", RENDER_SERVICE_ID: "s" })).toBeNull();
    expect(jobFinished({ status: "running" })).toBe(false);
    expect(jobFinished({ status: "pending" })).toBe(false);
    expect(jobFinished({ status: "succeeded" })).toBe(true);
    expect(jobFinished({ status: "running", finishedAt: "2026-12-03T00:00:00Z" })).toBe(true);
  });
});

describe("R1366 requestWorker (fake Render API, test DB)", () => {
  test("not job mode, or not configured: nothing starts", async () => {
    expect((await worker.requestWorker("t")).state).toBe("unconfigured");
    env.CLIPPER_RENDER_MODE = "job";
    const warn = console.warn;
    const seen: string[] = [];
    console.warn = (...a: unknown[]) => void seen.push(a.join(" "));
    try {
      expect(await worker.requestWorker("t")).toEqual({ state: "unconfigured", detail: "RENDER_API_KEY" });
      env.RENDER_API_KEY = "rnd_secret_value_xyz";
      expect(await worker.requestWorker("t")).toEqual({ state: "unconfigured", detail: "RENDER_SERVICE_ID" });
    } finally {
      console.warn = warn;
    }
    expect(seen.join("\n")).not.toContain("rnd_secret_value_xyz");
    expect(calls).toHaveLength(0);
    expect(worker.workerConfigured()).toBe(false);
  });

  test("five requests at once start exactly one job", async () => {
    jobMode();
    const out = await Promise.all(Array.from({ length: 5 }, (_, i) => worker.requestWorker(`race-${i}`)));
    expect(posts()).toHaveLength(1);
    expect(out.filter((o) => o.state === "started")).toEqual([{ state: "started", detail: "job-test-1" }]);
    expect(out.filter((o) => o.state === "starting")).toHaveLength(4);
    const p = posts()[0];
    expect(p.url).toBe("https://api.render.com/v1/services/srv-test/jobs");
    expect(p.body).toEqual({ startCommand: "sh scripts/clip-worker.sh", planId: "plan-srv-008" });
    expect(p.headers.authorization).toBe("Bearer rnd_testkey_0123456789abcdef");
    const r = await row();
    expect(r.renderJobId).toBe("job-test-1");
    expect(r.starts).toHaveLength(1);
    expect((await worker.workerState()).worker).toBe("starting");
    // Asked again while it boots: still one job.
    expect((await worker.requestWorker("again")).state).toBe("starting");
    expect(posts()).toHaveLength(1);
  });

  test("a failed API call undoes the claim, logs no key, and the next request tries again", async () => {
    jobMode();
    api.post = async () => new Response('{"message":"unauthorized, key rnd_testkey_0123456789abcdef"}', { status: 401 });
    const errs: string[] = [];
    const error = console.error;
    console.error = (...a: unknown[]) => void errs.push(a.join(" "));
    let out;
    try {
      out = await worker.requestWorker("fail");
    } finally {
      console.error = error;
    }
    expect(out!.state).toBe("error");
    expect(out!.detail).toContain("401");
    expect(JSON.stringify(out) + errs.join("\n")).not.toContain("rnd_testkey_0123456789abcdef");
    const r = await row();
    expect(r.requestedAt ?? null).toBeNull();
    expect(r.starts ?? []).toHaveLength(0);
    expect(r.fails).toBe(1);
    // Inside the backoff: a normal "not now", no second POST, and workerState says when it tries again.
    const warn = console.warn;
    console.warn = () => {};
    try {
      const held = await worker.requestWorker("too soon");
      expect(held.state).toBe("capped");
      expect(held.detail).toContain("backoff");
    } finally {
      console.warn = warn;
    }
    expect(posts()).toHaveLength(1);
    await new Promise((res) => setTimeout(res, 5_100)); // past workerState's cache
    const ws = await worker.workerState();
    expect(ws.worker).toBe("idle");
    expect(Date.parse(ws.retryAt!)).toBeGreaterThan(Date.now() + 50_000);
    // The backoff runs out: the next request starts, and a success resets the count.
    await db.setting.update({ where: { key: WORKER_KEY }, data: { value: JSON.stringify({ ...r, failedAt: new Date(Date.now() - 61_000).toISOString() }) } });
    api.post = ok201("job-test-2");
    expect(await worker.requestWorker("retry")).toEqual({ state: "started", detail: "job-test-2" });
    expect((await row()).fails).toBe(0);
    // A network failure (timeout) is undone the same way.
    await db.setting.deleteMany({ where: { key: WORKER_KEY } });
    api.post = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    console.error = () => {};
    try {
      expect((await worker.requestWorker("timeout")).state).toBe("error");
    } finally {
      console.error = error;
    }
    expect((await row()).starts ?? []).toHaveLength(0);
  }, 20_000);

  test("alive, capped, and the Render check before a second worker", async () => {
    jobMode();
    const now = Date.now();
    await db.setting.create({ data: { key: WORKER_KEY, value: JSON.stringify({ heartbeatAt: new Date(now - 10_000).toISOString(), starts: [] }) } });
    expect((await worker.requestWorker("t")).state).toBe("alive");
    await db.setting.update({ where: { key: WORKER_KEY }, data: { value: JSON.stringify({ starts: Array.from({ length: 12 }, (_, i) => new Date(now - (i + 5) * 60_000).toISOString()) }) } });
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await worker.requestWorker("t")).toEqual({ state: "capped", detail: "hour" });
    } finally {
      console.warn = warn;
    }
    // The last job asked 10 minutes ago and went quiet: Render says it still runs, so no second job.
    const quiet = { renderJobId: "job-hung", requestedAt: new Date(now - 10 * 60_000).toISOString(), heartbeatAt: new Date(now - 5 * 60_000).toISOString(), starts: [] };
    await db.setting.update({ where: { key: WORKER_KEY }, data: { value: JSON.stringify(quiet) } });
    api.get = async () => new Response(JSON.stringify({ status: "running", finishedAt: null }));
    expect((await worker.requestWorker("t")).state).toBe("alive");
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(calls[0].url).toBe("https://api.render.com/v1/services/srv-test/jobs/job-hung");
    api.get = async () => new Response(JSON.stringify({ status: "failed", finishedAt: new Date().toISOString() }));
    expect((await worker.requestWorker("t")).state).toBe("started");
    expect(posts()).toHaveLength(1);
  });
});

describe("R1366 wiring: job mode never renders in the web process", () => {
  test("dispatchRender and a CLIP_RENDER queue job ask for the worker and enqueue nothing", async () => {
    jobMode();
    const { clip } = await clipFor("dispatch");
    expect(await jobs.dispatchRender(clip.id)).toBe(true);
    expect(queued).toHaveLength(0);
    expect(posts()).toHaveLength(1);
    await handlers.runJob("CLIP_RENDER", { clipId: clip.id });
    expect(posts()).toHaveLength(1); // starting already: no second job
    const { inLane } = await import("../lib/clipper/render");
    expect(inLane(clip.id)).toBe(false);
    // Unconfigured job mode: the server says it cannot render, like mode off.
    env.RENDER_API_KEY = "";
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await jobs.dispatchRender(clip.id)).toBe(false);
    } finally {
      console.warn = warn;
    }
  });

  test("the sweep asks for a worker when clips wait and none is on its way", async () => {
    jobMode();
    await clipFor("sweep");
    const r1 = await sweep.sweepRenders(new Date());
    expect(r1.worker).toBe("started");
    expect(posts()).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 5_100)); // past workerState's cache
    const r2 = await sweep.sweepRenders(new Date());
    expect(r2.worker).toBe("starting");
    expect(posts()).toHaveLength(1);
    expect(queued).toHaveLength(0);
    await db.generatedClip.updateMany({ where: { renderStatus: "pending" }, data: { renderStatus: "failed", renderPhase: null } });
  }, 20_000);

  test("inline mode is untouched: dispatchRender enqueues as before", async () => {
    env.CLIPPER_RENDER_MODE = "inline";
    const tools = await import("../lib/clipper/tools");
    if ((await tools.renderer()) !== "server") return; // no ffmpeg on this machine: renderer() is none, nothing to check
    const { clip } = await clipFor("inline");
    expect(await jobs.dispatchRender(clip.id)).toBe(true);
    expect(queued.map((q) => q.name)).toEqual(["CLIP_RENDER"]);
    expect(calls).toHaveLength(0);
    await db.generatedClip.update({ where: { id: clip.id }, data: { renderStatus: "failed", renderPhase: null } });
  });

  test("the worker never starts the in-process sweeper, and the start command has no quoting", () => {
    expect(read("instrumentation-node.ts")).toContain('process.env.CLIPPER_WORKER !== "1"');
    const sh = read("scripts/clip-worker.sh");
    expect(sh).not.toContain("\r");
    expect(sh).toContain("NODE_OPTIONS=--max-old-space-size=768");
    expect(sh).toContain("-p \"$PORT\" -H 127.0.0.1");
    expect(sh).not.toContain("scripts/db-sync.mjs");
    expect(sh).not.toContain("scripts/cron-scheduler.mjs");
    expect(read("lib/clipper/worker.ts")).toContain('WORKER_START_COMMAND = "sh scripts/clip-worker.sh"');
  });
});

describe("R1366 early exit: the script's database helper", () => {
  test("frees the slot through Prisma without the local server, counted as a failed start", async () => {
    const sh = read("scripts/clip-worker.sh");
    const js = /cat > "\$g" <<'JS'\n([\s\S]*?)\nJS\n/.exec(sh)?.[1];
    expect(js).toBeTruthy();
    expect(sh).toContain('log "server exited during start"; cleanup; gone; exit 1;');
    expect(sh).toContain('log "server not healthy after 90 s, stopping"; cleanup; gone; exit 1;');
    const file = join(root, "prisma", `gone-${process.pid}.mjs`);
    (await import("node:fs")).writeFileSync(file, js!);
    const run = () => Bun.spawnSync([process.execPath, file], { cwd: root, env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
    try {
      const req = new Date(Date.now() - 40_000).toISOString();
      await db.setting.create({ data: { key: WORKER_KEY, value: JSON.stringify({ renderJobId: "job-dead", requestedAt: req, heartbeatAt: null, starts: [req] }) } });
      const r1 = run();
      expect(r1.stdout.toString()).toContain("slot freed, counted as failed start 1");
      const after = await row();
      expect(after).toMatchObject({ requestedAt: null, renderJobId: null, fails: 1, starts: [req] });
      // A worker that did write a heartbeat after the request is left alone.
      await db.setting.update({ where: { key: WORKER_KEY }, data: { value: JSON.stringify({ requestedAt: req, heartbeatAt: new Date().toISOString(), starts: [req] }) } });
      expect(run().stdout.toString()).toContain("left alone");
    } finally {
      (await import("node:fs")).rmSync(file, { force: true });
    }
  }, 30_000);
});

describe("R1366 internal route", () => {
  const call = async (auth?: string, q = "") => {
    const { NextRequest } = await import("next/server");
    const route = await import("../app/api/internal/clipper/worker/route");
    return route.POST(new NextRequest(`http://127.0.0.1:10001/api/internal/clipper/worker${q}`, { method: "POST", headers: auth ? { authorization: auth } : {} }));
  };

  test("404 outside the worker, 401 without the secret, 200 idle with nothing queued", async () => {
    await db.generatedClip.updateMany({ where: { renderStatus: "pending", renderPhase: "queued" }, data: { renderStatus: "failed", renderPhase: null } });
    env.CRON_SECRET = "cron-secret-1366";
    expect((await call("Bearer cron-secret-1366")).status).toBe(404);
    env.CLIPPER_WORKER = "1";
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    env.CRON_SECRET = "";
    expect((await call("Bearer ")).status).toBe(401); // an empty secret never opens it
    env.CRON_SECRET = "cron-secret-1366";
    const r = await call("Bearer cron-secret-1366");
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.idle).toBe(true);
    expect(body.rendered).toBe(0);
    expect(body.failed).toBe(0);
    // The drain wrote a heartbeat; bye clears it so the next clip starts a worker at once.
    expect((await row()).heartbeatAt).toBeTruthy();
    const bye = await call("Bearer cron-secret-1366", "?bye=1");
    expect(await bye.json()).toEqual({ ok: true, cleared: true });
    expect((await row()).heartbeatAt ?? null).toBeNull();
  }, 30_000);
});
