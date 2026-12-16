/**
 * R1484 lane c: Launch as a bento (real preview, timing cards, destinations that say their state in words), the
 * stepper and the action bar on every step, and one launch at a time on a double click.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { barState, type BarInput } from "../components/create/ActionBar";
import { confirmRows, launchSummary, oneAtATime, publishLabel, ROW_KIND_LABEL } from "../components/create/publish";
import { MODE_NOTE, postHashtags } from "../components/create/LaunchPanel";
import { emptyDraft, type Draft } from "../components/create/types";
import { PLATFORM_META, PLATFORMS, type Platform } from "../lib/domain";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const good = (x: Partial<Draft> = {}): Draft => ({ ...emptyDraft(true), title: "Stop forcing early mornings", caption: "Here is why", description: "How to build a routine", hashtags: "#routine", reviewed: true, ...x });
const drafts = (on: Partial<Record<Platform, Partial<Draft>>>) => {
  const out = {} as Record<Platform, Draft>;
  for (const p of PLATFORMS) out[p] = on[p] ? good(on[p]) : emptyDraft(false);
  return out;
};
const ok = { status: "connected", username: "me" };
const vertical = { duration: 30, width: 1080, height: 1920 };
const base: BarInput = { online: true, hasMedia: true, uploadFailed: false, hasCaption: true, ready: true, enabledCount: 2, launching: false, saving: false };

describe("R1484 the primary button names what it does", () => {
  test("publish and schedule both carry the real destination count", () => {
    expect(publishLabel(["instagram", "x", "youtube"], "now", PLATFORM_META)).toBe("Publish to 3 accounts"); // R1492: accounts, not platforms
    expect(publishLabel(["instagram", "x", "youtube"], "schedule", PLATFORM_META)).toBe("Schedule for 3 accounts");
    expect(publishLabel(["instagram"], "schedule", PLATFORM_META)).toBe("Schedule for 1 account");
    expect(publishLabel([], "schedule", PLATFORM_META)).toBe("Schedule post");
    const later = barState({ ...base, step: "launch", mode: "schedule", targets: ["instagram", "x"] });
    expect(later.buttons.map((b) => b.label)).toEqual(["Back to editing", "Save draft", "Schedule for 2 accounts"]);
  });
  test("a disabled primary says why, through the note it points at", () => {
    const s = barState({ ...base, step: "launch", ready: false, pending: ["X"], targets: ["instagram"] });
    const pub = s.buttons.find((b) => b.id === "publish")!;
    expect(pub.disabled).toBe(true);
    expect(s.note).toBe(pub.hint);
    expect(src("components/create/ActionBar.tsx")).toContain('aria-describedby={b.hint && on ? "bar-note"');
  });
});

describe("R1484 destination states come from the same checks that hold a place", () => {
  test("each hold maps to one state, and connected alone is never ready", () => {
    const d = drafts({ instagram: {}, youtube: { reviewed: false }, x: { caption: "" }, tiktok: {}, facebook: {}, threads: { caption: "a".repeat(600) } });
    const rows = confirmRows(d, { instagram: ok, youtube: ok, x: ok, facebook: { status: "expired" }, threads: ok }, vertical, ["instagram"]);
    const kind = Object.fromEntries(rows.map((r) => [r.platform, r.kind]));
    expect(kind).toEqual({ instagram: "approval", youtube: "approval", x: "missing", tiktok: "connection", facebook: "connection", threads: "restriction" });
    expect(rows.every((r) => !r.sending)).toBe(true);
  });
  test("a video too long for a place is a platform restriction with Replace video as its fix", () => {
    const long = { duration: PLATFORM_META.instagram.maxDurationSec + 30, width: 1080, height: 1920 };
    const [r] = confirmRows(drafts({ instagram: {} }), { instagram: ok }, long);
    expect(r).toMatchObject({ kind: "restriction", fix: "video", sending: false });
  });
  test("ready means every check passed and it was approved", () => {
    const [r] = confirmRows(drafts({ instagram: {} }), { instagram: ok }, vertical);
    expect(r).toMatchObject({ kind: "ready", sending: true });
    expect(Object.values(ROW_KIND_LABEL)).toEqual(["Ready to publish", "Approval required", "Missing information", "Connection issue", "Platform restriction"]);
  });
  test("the summary counts what the rows say", () => {
    const rows = confirmRows(drafts({ instagram: {}, youtube: { reviewed: false } }), { instagram: ok, youtube: ok }, { duration: 30, width: 1920, height: 1080 });
    expect(launchSummary(rows)).toEqual({ platforms: 2, ready: 1, warnings: 2, attention: 1, overall: "1 needs attention" });
    expect(launchSummary(rows.slice(0, 1)).overall).toBe("Ready");
    expect(launchSummary([]).overall).toBe("Nothing selected");
    expect(launchSummary([{ sending: false, warnings: [] }, { sending: false, warnings: [] }]).overall).toBe("2 need attention");
  });
  test("hashtags are listed once each, from what each place sends", () => {
    const d = drafts({ instagram: { hashtags: "#Routine #mornings" }, threads: { caption: "Morning #routine", hashtags: "#sleep" } });
    expect(postHashtags(d, ["instagram", "threads"])).toEqual(["#Routine", "#mornings", "#sleep"]);
  });
});

describe("R1484 one launch at a time", () => {
  test("a second click while the first runs does nothing; the lock frees after, even on a failure", async () => {
    const lock = { current: false };
    let calls = 0;
    let finish!: () => void;
    const run = oneAtATime(lock, () => {
      calls++;
      return new Promise<void>((r) => (finish = r));
    });
    const a = run();
    const b = run();
    expect(calls).toBe(1);
    finish();
    await Promise.all([a, b]);
    expect(lock.current).toBe(false);
    const boom = oneAtATime(lock, async () => {
      calls++;
      throw new Error("no");
    });
    await expect(boom()).rejects.toThrow("no");
    expect(lock.current).toBe(false);
    const c = run();
    finish();
    await c;
    expect(calls).toBe(3);
  });
  test("the workspace sends through the lock, which is a ref", () => {
    const ws = src("components/create/CreateWorkspace.tsx");
    expect(ws).toContain("const launchLock = useRef(false);");
    expect(ws).toContain('if (step === "launch") return void oneAtATime(launchLock, launch)(mode);');
    expect(ws).not.toContain("return void launch(mode)");
  });
});

describe("R1484 Launch layout", () => {
  const lp = src("components/create/LaunchPanel.tsx");
  const ws = src("components/create/CreateWorkspace.tsx");
  test("a bento with its cards named, the page's one player, paused while the preview dialog is open", () => {
    expect(lp).toContain('className="bento w-full"');
    for (const id of ["summary", "preview", "when", "destinations"]) expect(lp).toContain(`data-testid="bento-launch-${id}"`);
    expect(src("components/create/CoverPicker.tsx")).toContain('data-testid="bento-launch-cover"');
    expect(src("components/create/MusicNote.tsx")).toContain('data-testid="bento-launch-music"');
    expect(src("components/create/DraftForecast.tsx")).toContain('data-testid="bento-launch-forecast"');
    expect(lp.match(/<video /g)).toHaveLength(1);
    expect(lp).toContain("if (p.hold) video.current?.pause();");
    expect(ws).toContain("src={src} hold={previewing}");
    expect(lp).toContain("Review your content and choose when it goes live.");
  });
  test("Publish now and Schedule for later are radios that arrow keys move between", () => {
    expect(lp).toContain('role="radiogroup" aria-labelledby="launch-when-h"');
    expect(lp).toContain("tabIndex={on ? 0 : -1}");
    expect(lp).toContain('["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]');
    expect(lp).toContain("aria-describedby={`launch-mode-${m}-note`}");
    expect(MODE_NOTE.now).toBe("Publishes as soon as you confirm.");
    // R1430's rule holds without a sliding pill: the chosen card keeps the page's ink on a faint lime wash.
    expect(lp).not.toContain('layoutId="launch-mode"');
    expect(lp).toContain('on ? "bg-[hsl(var(--lime)/0.12)] shadow-[inset_0_0_0_2px_hsl(var(--lime))]"');
  });
  test("each place says posts on its own exactly once", () => {
    expect(lp.match(/\{MULTI_LINE\}/g)).toHaveLength(1);
  });
  test("no fixed element inside the bento, no dashes in the copy", () => {
    expect(lp).not.toMatch(/\bfixed\b/);
    for (const f of ["LaunchPanel.tsx", "ActionBar.tsx", "StepProgress.tsx", "CoverPicker.tsx", "MusicNote.tsx", "DraftForecast.tsx", "publish.ts"]) expect(src(`components/create/${f}`), f).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("R1484 bar and stepper", () => {
  test("the bar spans its column on every step: no 768px island", () => {
    const bar = src("components/create/ActionBar.tsx");
    expect(bar).not.toContain("max-w-3xl");
    expect(bar).toContain("md:ml-auto md:flex md:shrink-0 md:gap-2");
    expect(bar).toContain("sticky bottom-[var(--sa-float)]");
  });
  test("the phone stepper is one line with four segments and a spoken progress value", () => {
    const sp = src("components/create/StepProgress.tsx");
    expect(sp).toContain("aria-valuetext={`${pct}% done`}");
    expect(sp).toContain('s.state === "current" ? "bg-lime" : s.state === "done" ? "bg-success/70"');
    expect(sp).toContain('<span className="sr-only">{done ? ", done"');
  });
});
