/**
 * R1351 (12-02): the live smoke pass after the Render move found three things.
 * 1. Production ran out of V8 heap (08:46 UTC) on a minute that ran housekeeping AND the health cycle inside the web
 *    process. Housekeeping now has odd minutes to itself, the sweep sheds optional work under heap pressure and logs
 *    the heap every minute, the health prune runs again (it sat on minute 11, which the even-minute cycle never sees),
 *    and the start script prints the live heap limit.
 * 2. Pip told a creator Outlly "doesn't have a clipper": the product brief never mentioned the Clipper or Intelligence.
 * 3. The Clipper's upload card said "Several videos? Drop up to 1 and plan them as a batch."
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { BLOG_SLOT, HOUSEKEEPING_SLOTS, SHED_AT, shedPlan, sweepPlan, underPressure } from "@/lib/queue/plan";
import { readHeap } from "@/lib/queue/heap";
import { CYCLE_STALE_MS } from "@/lib/health/core";
import { CLIPPER_BRIEF, INTELLIGENCE_BRIEF, productBrief } from "@/lib/support/knowledge";
import { ACTIVE_JOBS_MAX, CANDIDATES_MAX, CLIP_MAX_SEC, CLIP_MIN_SEC } from "@/lib/clipper/settings-core";
import { BROWSER_MAX_SEC } from "@/lib/clipper/executor-core";
import { UPGRADE_COPY } from "@/lib/intelligence/entitlements-core";
import { MIN_SAMPLE } from "@/lib/intelligence/core";
import { clipperLimitQuestion, keywordPlan, wantsData } from "@/lib/pip/plan";

const src = (p: string) => readFileSync(p, "utf8");
const at = (min: number) => new Date(2026, 11, 2, 14, min, 0);
const minutes = Array.from({ length: 60 }, (_, m) => m);
/** Largest gap (in minutes, wrapping the hour) between minutes where `pick` is true. */
const maxGap = (pick: (m: number) => boolean) => {
  const on = minutes.filter(pick);
  return Math.max(...on.map((m, i) => ((on[(i + 1) % on.length] - m + 60) % 60) || 60));
};

describe("R1351 slots: housekeeping never shares a minute with another heavy step", () => {
  test("housekeeping is on :x1 and :x5 only, twelve times an hour, always an odd minute", () => {
    const hk = minutes.filter((m) => sweepPlan(at(m)).housekeeping);
    expect(HOUSEKEEPING_SLOTS).toEqual([1, 5]);
    expect(hk).toHaveLength(12);
    expect(hk.every((m) => m % 2 === 1)).toBe(true);
    expect(maxGap((m) => sweepPlan(at(m)).housekeeping)).toBeLessThanOrEqual(6);
  });
  test("a housekeeping minute runs neither the health cycle nor the metrics sync", () => {
    for (const m of minutes) {
      const p = sweepPlan(at(m));
      if (p.housekeeping) {
        expect(p.health).toBe(false);
        expect(p.metrics).toBe(false);
      }
    }
  });
  test("housekeeping still avoids the blog kick, the :x2 personal, :x4 outcome and :x7 backfill minutes", () => {
    for (const m of minutes) {
      if (!sweepPlan(at(m)).housekeeping) continue;
      expect(m % 5 === BLOG_SLOT).toBe(false);
      expect([2, 4, 7].includes(m % 10)).toBe(false);
    }
  });
  test("the health cycle keeps every even minute, far inside the Watchdog's staleness margin", () => {
    for (const m of minutes) expect(sweepPlan(at(m)).health).toBe(m % 2 === 0);
    expect(maxGap((m) => sweepPlan(at(m)).health) * 60_000).toBeLessThan(CYCLE_STALE_MS);
  });
  test("the metrics sync waits at most 4 minutes and the :x3 rollup minute keeps it", () => {
    expect(maxGap((m) => sweepPlan(at(m)).metrics)).toBeLessThanOrEqual(4);
    for (const m of minutes) if (m % 10 === 3) expect(sweepPlan(at(m)).metrics).toBe(true);
  });
  test("?full=1 still runs everything", () => {
    expect(sweepPlan(at(1), true)).toEqual({ core: true, health: true, metrics: true, housekeeping: true, blog: true });
  });
});

describe("R1351 load shedding under heap pressure", () => {
  test("sheds at and past SHED_AT of the limit, never below it, never without a reading", () => {
    expect(SHED_AT).toBe(0.85);
    expect(underPressure({ heap: 272, limit: 320, rss: 450 })).toBe(true);
    expect(underPressure({ heap: 300, limit: 320, rss: 470 })).toBe(true);
    expect(underPressure({ heap: 271, limit: 320, rss: 450 })).toBe(false);
    expect(underPressure({ heap: 200, limit: 0, rss: 300 })).toBe(false);
    expect(underPressure(null)).toBe(false);
  });
  test("a shed plan keeps the core and turns every optional step off", () => {
    for (const m of [0, 1, 3, 5, 8]) {
      const p = shedPlan(sweepPlan(at(m)));
      expect(p).toEqual({ core: true, health: false, metrics: false, housekeeping: false, blog: false });
    }
    expect(shedPlan(sweepPlan(at(0), true)).core).toBe(true);
  });
  test("readHeap gives whole MB with the heap inside its limit (or null where the runtime has no stats)", () => {
    // The runtime reports the heap as it stood after its last collection, which can be under half a MB in a fresh test
    // process and would round to 0. Hold a few MB so the reading is a real one.
    const held = Array.from({ length: 200_000 }, (_, i) => `heap ${i}`);
    const r = readHeap();
    expect(held).toHaveLength(200_000);
    if (r === null) return;
    expect(Number.isInteger(r.heap) && Number.isInteger(r.limit) && Number.isInteger(r.rss)).toBe(true);
    expect(r.limit).toBeGreaterThan(0);
    expect(r.heap).toBeGreaterThan(0);
    expect(r.heap).toBeLessThanOrEqual(r.limit);
  });
});

describe("R1351 the sweep route reads the heap first and reports it", () => {
  const s = src("app/api/cron/sweep/route.ts");
  test("one reading before the plan; under pressure the plan is shed", () => {
    expect(s).toContain('import { readHeap } from "@/lib/queue/heap";');
    const read = s.indexOf("const mem = readHeap();");
    const plan = s.indexOf("const plan = shed ? shedPlan(sweepPlan(now, full)) : sweepPlan(now, full);");
    expect(read).toBeGreaterThan(0);
    expect(plan).toBeGreaterThan(read);
    expect(s.indexOf("const shed = underPressure(mem);")).toBeGreaterThan(read);
    // the reading comes after the dedupe early answer, so a skipped call costs nothing extra
    expect(read).toBeGreaterThan(s.indexOf('skipped: "recent"'));
  });
  test("the creator-facing core is never gated on the shed", () => {
    for (const line of ["await sweepDuePosts();", "const requeued = await requeueStuckTargets();", 'await recordSweep("cron");', "await sweepReminders(now)", "await drainOutbox(now)", "const subs = await sweepSubscriptions(now);"]) {
      expect(s.split("\n").find((l) => l.includes(line))!).not.toContain("shed");
    }
  });
  test("the minute-slot batches outside the plan wait too: outcomes, backfill, personal, shared", () => {
    expect(s).toContain("const outcomes = !shed && new Date().getMinutes() % 10 === 4 ?");
    expect(s).toContain("const backfill = !shed && new Date().getMinutes() % 10 === 7\n");
    expect(s).toContain("const personal = !shed && new Date().getMinutes() % 10 === 2 ?");
    expect(s).toContain('const shared = shed ? null : await jobs.runJob("shared", "sweep",');
  });
  test("`mem` leads the body (the scheduler logs the first 160 characters), with the heap after the work", () => {
    expect(s).toContain("const after = readHeap();");
    expect(s).toContain("NextResponse.json({ mem: mem ? { ...mem, after: after?.heap ?? null } : null, sends, shed, ok: true, plan, requeued,"); // R1513 added sends
    expect(src("scripts/cron-scheduler.mjs")).toContain(".slice(0, 160)");
  });
});

describe("R1351 health prune and the start-up heap line", () => {
  test("the Watchdog prune sits on a minute the health cycle actually runs", () => {
    const e = src("lib/health/engine.ts");
    const m = e.match(/now\.getMinutes\(\) === (\d+)\) await prune\(now\)/);
    expect(m).not.toBeNull();
    const min = Number(m![1]);
    expect(sweepPlan(at(min)).health).toBe(true);
    expect(e).not.toContain("now.getMinutes() === 11) await prune");
  });
  test("render-start.sh prints the live heap limit before the app starts, and a failure there never stops a deploy", () => {
    const sh = src("scripts/render-start.sh");
    const line = sh.split("\n").find((l) => l.includes("[start] node heap limit"))!;
    expect(line).toContain('require("v8").getHeapStatistics().heap_size_limit');
    expect(line).toContain("NODE_OPTIONS=");
    expect(line.trimEnd().endsWith("|| true")).toBe(true);
    expect(sh.indexOf("[start] node heap limit")).toBeLessThan(sh.indexOf("exec node --import ./scripts/origin-lock.mjs --import ./scripts/slim-manifests.mjs node_modules/next/dist/bin/next start"));
  });
});

describe("R1351 Pip knows the Clipper and Intelligence", () => {
  test("the Clipper facts come from the limits the Clipper enforces", () => {
    expect(CLIPPER_BRIEF).toContain("Clipper (in the sidebar)");
    expect(CLIPPER_BRIEF).toContain(`up to ${BROWSER_MAX_SEC / 60} minutes long`);
    expect(CLIPPER_BRIEF).toContain(`up to ${CANDIDATES_MAX} moments`);
    expect(CLIPPER_BRIEF).toContain(`${CLIP_MIN_SEC} to ${CLIP_MAX_SEC} seconds each`);
    expect(CLIPPER_BRIEF).toContain(`Up to ${ACTIVE_JOBS_MAX} videos can be in progress at once.`);
    expect(CLIPPER_BRIEF).toContain("Post this clip opens it in Create");
    expect(CLIPPER_BRIEF).toContain("Nothing is posted until you say so.");
    expect(CLIPPER_BRIEF).toContain("no automatic speaker tracking");
    // verifier: the page names the rule detector only when the AI allowance refused (ClipperStudio onDetect), not always
    expect(CLIPPER_BRIEF).toContain("When the daily AI allowance is used up, the page says the rule detector found the moments that time.");
    expect(CLIPPER_BRIEF).not.toContain("the page says which ran");
    expect(src("components/clipper/ClipperStudio.tsx")).toContain('o.detector === "rules" && o.budget && !o.budget.allowed');
    // no roadmap promises: the worker and the 2 hour source limit are not live
    expect(CLIPPER_BRIEF).not.toMatch(/worker|2 hours|coming soon/i);
  });
  test("the Intelligence facts name the free part, the paid part, and never a plan", () => {
    expect(INTELLIGENCE_BRIEF).toContain("7, 28 or 90 days");
    expect(INTELLIGENCE_BRIEF).toContain(`at least ${MIN_SAMPLE} published posts`); // from the constant the page uses
    expect(INTELLIGENCE_BRIEF).toContain("part of the paid plans (Billing shows which)");
    for (const p of UPGRADE_COPY.points) expect(INTELLIGENCE_BRIEF).toContain(p);
    expect(INTELLIGENCE_BRIEF).not.toMatch(/\b(Creator|Agency|Studio) plan\b/);
  });
  test("the brief Pip reads carries both, and the studio map lists them", async () => {
    const brief = await productBrief();
    expect(brief).toContain(`Clipper: ${CLIPPER_BRIEF}`);
    expect(brief).toContain(`Intelligence: ${INTELLIGENCE_BRIEF}`);
    expect(brief).toContain("Clipper (a long video into ranked 9:16 shorts)");
    expect(brief).toContain("Intelligence (what your posts did and why)");
  });
  test("Pip's own description of Outlly no longer stops at one short video", () => {
    const bot = src("lib/support/bot.ts");
    const pip = bot.slice(bot.indexOf("const PIP = `"), bot.indexOf("Your job:"));
    expect(pip).toContain("turn a long video into ranked 9:16 shorts with the Clipper");
    expect(pip).toContain("Intelligence");
  });
});

describe("R1351 the batch hint only where a batch is possible", () => {
  test("UploadCard hides the hint at batchMax 1, the Clipper passes 1, Create passes its batch size", () => {
    const card = src("components/create/UploadCard.tsx");
    expect(card).toContain("{batchMax > 1 && (");
    const gate = card.indexOf("{batchMax > 1 && (");
    expect(card.indexOf("Several videos? Drop up to {batchMax} and")).toBeGreaterThan(gate);
    expect(card.match(/Several videos\?/g)).toHaveLength(1);
    expect(src("components/clipper/ClipperStudio.tsx")).toContain("batchMax={1}");
    expect(src("components/create/CreateWorkspace.tsx")).toContain("batchMax={BULK_MAX}");
  });
});

describe("R1351 live check: a Clipper limits question goes to the help bot, not the queue tool", () => {
  // Live 12-02 09:23 UTC: "how long can a video be in the clipper?" was answered by clipper_status ("no specific maximum
  // length is mentioned"), because only how-does/how-do/can openings counted as product questions.
  const help = [
    "how long can a video be in the clipper?",
    "how long can my video be in the clipper",
    "what's the max file size for the clipper?",
    "does the clipper take MOV files",
    "what formats does the clipper accept",
    "is there a length limit on the clipper",
    "how big can a clipper upload be",
  ];
  const queue = [
    "how is the clipper doing?",
    "any clips ready to post?",
    "shorts queue",
    "how many clips are waiting for review",
    "show my shorts jobs",
    "how long has my clipper job been running?",
    "clipper status",
  ];
  test("limits and capabilities are help questions", () => {
    for (const q of help) {
      expect(clipperLimitQuestion(q)).toBe(true);
      expect(wantsData(q)).toBe(false);
      expect(keywordPlan(q)).toBeNull();
    }
  });
  test("queue and state questions still reach clipper_status", () => {
    for (const q of queue) {
      expect(clipperLimitQuestion(q)).toBe(false);
      expect(keywordPlan(q)?.tool).toBe("clipper_status");
    }
  });
  test("the help bot has the answer those questions now reach", () => {
    expect(CLIPPER_BRIEF).toMatch(/up to \d+ minutes long/);
    expect(CLIPPER_BRIEF).toContain("MP4 or MOV");
    expect(CLIPPER_BRIEF).toContain("per-file size limit");
  });
});
