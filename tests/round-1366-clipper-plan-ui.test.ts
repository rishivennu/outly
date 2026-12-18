/**
 * R1366: the Clipper says the plan allowance plainly. The meter and the plan line on the upload screen, what a picked
 * video will use, one banner on review when the plan or the minutes stop server clips, refused actions in the
 * server's words next to the control, and the worker lines while a clip waits for a server.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PLAN_LINE, actionProblem, liveRenderHost, liveServerClips, meterLine, minutesFor, planBanner, resetWords, uploadNote, upgradeFor } from "../components/clipper/plan-core";
import { cardState, liveClip, liveJob, needsPoll, renderCounts, stateWords } from "../components/clipper/view-core";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const RESET = "2027-01-01T12:00:00.000Z";
const sc = (o: Record<string, unknown> = {}) =>
  liveServerClips({ state: "on", limit: 60, used: 14, left: 46, period: "2026-12", resetsAt: RESET, planSlug: "starter", planName: "Starter", upgrade: { slug: "creator", name: "Creator", clipMinutes: 180 }, need: 0, held: false, line: "", ...o })!;
const clip = (o: Record<string, unknown> = {}) => liveClip({ id: "c", start: 10, end: 40, status: "draft", renderStatus: "pending", renderError: null, ...o });

describe("R1366 reading the server", () => {
  test("serverClips and renderHost are read defensively", () => {
    expect(liveServerClips(null)).toBeNull();
    expect(liveServerClips({ state: "maybe" })).toBeNull();
    expect(liveServerClips({ state: "quota", limit: 60, used: 70 })!.left).toBe(0);
    expect(liveServerClips({ state: "on", limit: 60, used: 1, upgrade: { name: 3 } })!.upgrade).toBeNull();
    expect(liveRenderHost({ mode: "job", worker: "starting" })).toEqual({ mode: "job", worker: "starting" });
    expect(liveRenderHost({ mode: "job", worker: "??" })).toEqual({ mode: "job", worker: "idle" });
    expect(liveRenderHost({ mode: "cloud" })).toBeNull();
    expect(liveRenderHost(undefined)).toBeNull();
  });

  test("minutes are whole minutes of source, at least one", () => {
    expect(minutesFor(null)).toBe(1);
    expect(minutesFor(0)).toBe(1);
    expect(minutesFor(30)).toBe(1);
    expect(minutesFor(60)).toBe(1);
    expect(minutesFor(61)).toBe(2);
    expect(minutesFor(367)).toBe(7);
  });

  test("the job's renderer is effective: plan or quota never reads as server", () => {
    const base = { status: "ready", stage: "review", renderer: "server" };
    expect(liveJob({ ...base, serverClips: sc() } as never).renderer).toBe("server");
    expect(liveJob({ ...base, serverClips: sc({ state: "plan" }) } as never).renderer).toBe("none");
    expect(liveJob({ ...base, serverClips: sc({ state: "quota" }) } as never).renderer).toBe("none");
    expect(liveJob({ ...base, serverClips: sc({ state: "off" }) } as never).renderer).toBe("none");
    expect(liveJob(base as never).renderer).toBe("server");
    expect(liveJob({ ...base, renderHost: { mode: "job", worker: "idle" } } as never).host).toEqual({ mode: "job", worker: "idle" });
  });
});

describe("R1366 upload screen", () => {
  test("the meter says minutes used, the limit and the reset day", () => {
    expect(resetWords(RESET)).toBe("1 Jan");
    expect(resetWords("")).toBe("");
    expect(meterLine(sc())).toBe("14 of 60 clip minutes used this month. The meter resets on 1 Jan.");
    expect(meterLine(sc({ used: 75 }))).toBe("60 of 60 clip minutes used this month. The meter resets on 1 Jan.");
    expect(meterLine(sc({ resetsAt: "nope" }))).toBe("14 of 60 clip minutes used this month.");
  });

  test("off says nothing; a plan without server clips gets one calm line and See plans", () => {
    expect(uploadNote(null)).toEqual({ kind: "hidden" });
    expect(uploadNote(sc({ state: "off" }))).toEqual({ kind: "hidden" });
    const p = uploadNote(sc({ state: "plan", limit: 0, used: 0, left: 0, upgrade: null }));
    expect(p).toEqual({ kind: "plan", line: PLAN_LINE, upgrade: { label: "See plans", href: "/billing" } });
    expect(PLAN_LINE).toBe("Ready-to-post clips are on paid plans. You can still find the best moments and export them from this tab.");
  });

  test("a picked video says what it uses, and says before the upload when it is more than what is left", () => {
    const n = uploadNote(sc(), 367);
    expect(n).toEqual({ kind: "meter", meter: "14 of 60 clip minutes used this month. The meter resets on 1 Jan.", video: "This video will use 7 minutes.", over: null, upgrade: null });
    const one = uploadNote(sc(), 20);
    expect(one.kind === "meter" && one.video).toBe("This video will use 1 minute.");
    const over = uploadNote(sc({ used: 57, left: 3 }), 367);
    expect(over.kind === "meter" && over.over).toBe("Only 3 clip minutes are left this month, so this video will get its moments to export from this tab instead of ready-to-post clips.");
    expect(over.kind === "meter" && over.upgrade).toEqual({ label: "Upgrade to Creator", href: "/billing" });
    const none = uploadNote(sc({ state: "quota", used: 60, left: 0 }));
    expect(none.kind === "meter" && none.over).toStartWith("No clip minutes are left this month");
    const oneLeft = uploadNote(sc({ used: 59, left: 1 }), 120);
    expect(oneLeft.kind === "meter" && oneLeft.over).toStartWith("Only 1 clip minute is left");
  });
});

describe("R1366 review and editor", () => {
  test("one banner for plan and quota, in the server's words, with the upgrade or See plans", () => {
    expect(planBanner(null)).toBeNull();
    expect(planBanner(sc())).toBeNull();
    expect(planBanner(sc({ state: "off" }))).toBeNull();
    const line = "This 7 minute video needs 7 of your 3 clip minutes left this month. The meter resets on 1 Jan.";
    expect(planBanner(sc({ state: "quota", line }))).toEqual({ line, upgrade: { label: "Upgrade to Creator", href: "/billing" } });
    expect(planBanner(sc({ state: "plan", line: "", upgrade: null }))).toEqual({ line: PLAN_LINE, upgrade: { label: "See plans", href: "/billing" } });
    expect(upgradeFor(null).label).toBe("See plans");
  });

  test("cards under plan or quota behave as render off: moments, no spinner, polling stops", () => {
    const r = liveJob({ status: "ready", stage: "review", renderer: "server", serverClips: sc({ state: "quota" }) } as never).renderer;
    const queued = clip({ renderPhase: "queued" });
    expect(cardState(queued, r)).toEqual({ kind: "not_rendered" });
    expect(stateWords(cardState(queued, r), r)).toBe("Not exported yet. Open Edit to export it in this tab.");
    expect(renderCounts([queued], r).working).toBe(0);
    expect(needsPoll({ job: { status: "ready" }, clips: [queued] }, r)).toBe(false);
  });

  test("402 CLIP_PLAN / CLIP_QUOTA and 429 RENDER_CAP read as the server's message; anything else is not a limit", () => {
    const s = sc({ state: "quota" });
    expect(actionProblem({ status: 402, code: "CLIP_QUOTA", message: "This 7 minute video needs 7 of your 3 clip minutes left this month." }, s)).toEqual({ message: "This 7 minute video needs 7 of your 3 clip minutes left this month.", upgrade: { label: "Upgrade to Creator", href: "/billing" } });
    expect(actionProblem({ status: 402, code: "CLIP_PLAN", message: "" }, null)).toEqual({ message: PLAN_LINE, upgrade: { label: "See plans", href: "/billing" } });
    expect(actionProblem({ status: 429, code: "RENDER_CAP", message: "This video has started 60 renders, the most one video can." })).toEqual({ message: "This video has started 60 renders, the most one video can.", upgrade: null });
    expect(actionProblem({ status: 402, code: "PLAN_LIMIT", message: "x" })).toBeNull();
    expect(actionProblem({ status: 429, code: "RATE", message: "x" })).toBeNull();
    expect(actionProblem({ status: 500, message: "x" })).toBeNull();
    expect(actionProblem(null)).toBeNull();
  });
});

describe("R1366 where the render runs", () => {
  const job = { mode: "job" as const, worker: "idle" as const };
  test("a queued clip in job mode without a live worker says the server is starting", () => {
    const q = clip({ renderPhase: "queued" });
    expect(cardState(q, "server", job)).toEqual({ kind: "starting" });
    expect(cardState(q, "server", { mode: "job", worker: "starting" })).toEqual({ kind: "starting" });
    expect(cardState(q, "server", { mode: "job", worker: "alive" })).toEqual({ kind: "queued" });
    expect(cardState(q, "server", { mode: "inline", worker: "idle" })).toEqual({ kind: "queued" });
    expect(cardState(q, "server")).toEqual({ kind: "queued" });
    expect(cardState(clip({ renderStatus: "rendering", renderPhase: "queued" }), "server", job)).toEqual({ kind: "starting" });
    expect(cardState(clip({ renderStatus: "rendering", renderPhase: "rendering", renderProgress: 0.5 }), "server", job)).toEqual({ kind: "rendering", pct: 50 });
    expect(stateWords({ kind: "starting" }, "server")).toBe("Starting the clip server, about a minute");
  });

  test("a clip waiting for memory says so, and still counts as working", () => {
    const w = clip({ renderPhase: "queued", renderWaiting: "memory", renderError: "Waiting for memory" });
    expect(w.renderWaiting).toBe("memory");
    expect(clip({ renderWaiting: "cpu" }).renderWaiting).toBeNull();
    expect(clip({ renderPhase: "waiting" }).renderPhase).toBeNull();
    expect(cardState(w, "server")).toEqual({ kind: "waiting" });
    expect(cardState(w, "server", job)).toEqual({ kind: "waiting" });
    expect(cardState(w, "none")).toEqual({ kind: "not_rendered" });
    expect(cardState(clip({ renderPhase: "queued" }), "server")).toEqual({ kind: "queued" });
    expect(stateWords({ kind: "waiting" }, "server")).toBe("Waiting for server capacity");
    expect(renderCounts([w]).working).toBe(1);
    expect(needsPoll({ job: { status: "ready" }, clips: [w] })).toBe(true);
  });
});

describe("R1366 wiring", () => {
  const review = read("components/clipper/ReviewScreen.tsx");
  const editor = read("components/clipper/ClipEditor.tsx");
  const studio = read("components/clipper/ClipperStudio.tsx");
  const plan = read("components/clipper/plan-core.ts");
  test("review: one banner, the render-off notice only without it, notes next to their control, no retry loop", () => {
    expect(review).toContain("const banner = planBanner(serverClips);");
    expect(review).toContain('{renderer === "none" && !banner && (');
    expect(review).toContain("note={noteFor((k) => k.startsWith(`${c.id}:`))}");
    expect(review).toContain("note={noteFor(c.id)}");
    expect(review).toContain('<ActionNote note={noteFor("retry")}');
    expect(review).toContain("actionProblem(e, serverClips)");
    expect(review).toContain("cardState(c, renderer, host)");
    expect(review).not.toContain("UNCHANGED_MOMENT");
    expect(review).not.toContain("sameRange");
    expect(review).toContain('act(`${c.id}:regen`, () => clipActions.regenerate(c.id, "moment"))');
    expect(review).toContain('e.code === "NO_OTHER_MOMENT" ? "note" : "error"');
    expect(review).not.toContain("setError(e instanceof ApiError ? e.message : \"Something");
    expect(read("components/clipper/ClipperStudio.tsx")).toContain("e.status === 402 || e.status === 403 || e.status === 404)) return setPollOff(true)");
  });
  test("editor and studio: the same refusal handling, the meter from the allowance route", () => {
    expect(editor).toContain("cardState(clip, renderer, host)");
    expect(editor).toContain("actionProblem(e, serverClips)");
    expect(studio).toMatch(/api<\{ serverClips: unknown[^}]*\}>\("\/api\/clipper\/allowance"\)/); // R1511 adds youtube to the same call
    expect(studio).toContain('aria-live="polite"');
    expect(studio).toContain("setPickedSec(meta.duration || null);");
  });
  test("plain words: no em-dashes, no emoji in the new copy", () => {
    for (const s of [plan, review, studio]) expect(s).not.toMatch(/\u2014|[\u{1F300}-\u{1FAFF}]/u);
  });
});
