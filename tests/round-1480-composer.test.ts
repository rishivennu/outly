/**
 * R1480: one caption vs a version per platform ("Use on all platforms", the versions line), the Launch bar keeps
 * Save draft instead of a second Publish now / Schedule toggle, the mode line under the toggle, and the Step 1 note.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { barState, SAVE_ABOUT, type BarInput } from "../components/create/ActionBar";
import { MODE_NOTE } from "../components/create/LaunchPanel";
import { VERSIONS_LINE } from "../components/create/CaptionCards";
import { everywhereAsk, everywhereLine, originalEverywhere } from "../components/create/publish";
import { withEditState } from "../components/create/review-state";
import { emptyDraft, type Draft } from "../components/create/types";
import { PLATFORMS, type Platform } from "../lib/domain";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const base: BarInput = { online: true, hasMedia: true, uploadFailed: false, hasCaption: true, ready: true, enabledCount: 1, launching: false, saving: false };
const drafts = (on: Partial<Record<Platform, Partial<Draft>>>) => {
  const out = {} as Record<Platform, Draft>;
  for (const p of PLATFORMS) out[p] = { ...emptyDraft(!!on[p]), ...(on[p] ?? {}) };
  return out;
};
const apply = (d: Record<Platform, Draft>, p: Platform, patch: Partial<Draft>) => ({ ...d, [p]: { ...d[p], ...withEditState(d[p], patch) } });
const STORY = "Mornings are overrated. Here is the routine that finally stuck for me.";

describe("R1480 Launch bar", () => {
  test("no mode toggle in the bar: Back, Save draft and the one Publish", () => {
    for (const mode of ["now", "schedule"] as const) {
      const s = barState({ ...base, step: "launch", mode, targets: ["youtube"] });
      expect(s.buttons.map((b) => b.id)).toEqual(["back", "save", "publish"]);
      expect(s.buttons.filter((b) => b.primary).map((b) => b.id)).toEqual(["publish"]);
    }
  });
  test("Save draft says what it does and waits while sending", () => {
    const s = barState({ ...base, step: "launch", targets: ["youtube"] });
    expect(s.buttons[1]).toMatchObject({ id: "save", label: "Save draft", about: SAVE_ABOUT, disabled: false });
    expect(SAVE_ABOUT).toBe("Save draft keeps it in Content. Nothing is posted.");
    expect(barState({ ...base, step: "launch", launching: true, targets: ["youtube"] }).buttons[1].disabled).toBe(true);
    expect(barState({ ...base, step: "launch", saving: true, targets: ["youtube"] }).buttons[1].disabled).toBe(true);
    for (const step of ["video", "story", "everywhere"] as const) expect(barState({ ...base, step, upload: "done" }).buttons.find((b) => b.id === "save")?.about).toBe(SAVE_ABOUT);
  });
  test("the bar renders the meaning for screen readers and as a tooltip, and the page no longer toggles mode from it", () => {
    const bar = src("components/create/ActionBar.tsx");
    expect(bar).toContain("title={b.about}");
    expect(bar).toContain('b.about ? `bar-${b.id}-about` : undefined');
    expect(bar).toContain('className="sr-only">{b.about}</span>');
    expect(bar).not.toContain('"mode"');
    const ws = src("components/create/CreateWorkspace.tsx");
    expect(ws).not.toContain('id === "mode"');
    expect(ws).not.toContain("mode={mode} onAction");
  });
  test("one line under Publish now / Schedule for later, tied to the radiogroup", () => {
    expect(MODE_NOTE).toEqual({ now: "Publishes as soon as you confirm.", schedule: "Goes out at the time you pick, even if you close this tab." });
    const lp = src("components/create/LaunchPanel.tsx");
    expect(lp).toContain('role="radiogroup" aria-labelledby="launch-when-h"');
    expect(lp).toContain("aria-describedby={`launch-mode-${m}-note`}");
    expect(lp).toContain("{MODE_NOTE[m]}");
  });
});

describe("R1480 Step 1 note", () => {
  test("says nothing is posted yet, short enough for one line on a 360px phone", () => {
    const n = barState({ ...base, step: "video", upload: "done" }).note!;
    expect(n).toBe("Your video is in. Nothing is posted yet.");
    // About 296px of text room at 12px Inter on a 360px phone: 45 characters fits with margin.
    expect(n.length).toBeLessThanOrEqual(45);
  });
});

describe("R1480 use your caption on all platforms", () => {
  test("puts the caption on every place that can take it, YouTube in its description, titles untouched", () => {
    const d = drafts({ instagram: { caption: "Pip IG" }, youtube: { title: "My title", description: "Pip YT" }, threads: { caption: "Pip Threads" } });
    const r = originalEverywhere(STORY, d, ["instagram", "youtube", "threads"]);
    expect(r.changed).toEqual(["instagram", "youtube", "threads"]);
    expect(r.patches.youtube).toEqual({ description: STORY, custom: true });
    expect(r.patches.instagram).toEqual({ caption: STORY, custom: true });
    expect(r.tooLong).toEqual([]);
    expect(everywhereLine(r)).toBe("Your caption is on 3 platforms.");
  });
  test("never cuts: a place it does not fit keeps its own and is named", () => {
    const long = "a ".repeat(160).trim();
    const d = drafts({ instagram: { caption: "Pip IG" }, x: { caption: "Pip X" } });
    const r = originalEverywhere(long, d, ["instagram", "x"]);
    expect(r.changed).toEqual(["instagram"]);
    expect(r.tooLong).toEqual(["x"]);
    expect(r.patches.x).toBeUndefined();
    expect(everywhereLine(r)).toBe("Your caption is on Instagram. X kept its own caption, since yours is too long for it.");
    expect(everywhereLine({ changed: [], tooLong: ["x", "bluesky"] })).toBe("Your caption is too long for X and Bluesky, so nothing changed.");
    expect(everywhereLine({ changed: ["instagram", "youtube"], tooLong: ["x", "bluesky"] })).toBe("Your caption is on 2 platforms. X and Bluesky kept their own captions, since yours is too long for them.");
  });
  test("hashtags count against the room the same way Use original caption does", () => {
    const tags = Array.from({ length: 30 }, (_, i) => `#tag${i}`).join(" ");
    const story = "w".repeat(2200 - tags.length);
    const r = originalEverywhere(story, drafts({ instagram: { caption: "Pip", hashtags: tags } }), ["instagram"]);
    expect(r.tooLong).toEqual(["instagram"]);
  });
  test("places already on the caption are left alone", () => {
    const r = originalEverywhere(STORY, drafts({ instagram: { caption: `${STORY}\n` }, threads: { caption: STORY } }), ["instagram", "threads"]);
    expect(r.changed).toEqual([]);
    expect(everywhereLine(r)).toBe("Every platform already uses your caption.");
  });
  test("hand edits are found, so the screen asks first", () => {
    const d = drafts({ instagram: { caption: "typed", edited: true }, threads: { caption: "typed again", reopened: true }, facebook: { caption: "Pip FB" } });
    const r = originalEverywhere(STORY, d, ["instagram", "threads", "facebook"]);
    expect(r.handEdited).toEqual(["instagram", "threads"]);
    expect(everywhereAsk(r)).toBe("This replaces the words you edited on Instagram and Threads. You can undo it right after.");
    expect(everywhereAsk({ handEdited: ["instagram"], tooLong: ["x"] })).toBe("This replaces the words you edited on Instagram. X keeps its own, since your caption is too long. You can undo it right after.");
  });
  test("applying needs a fresh look, and Undo puts back the words and the review state", () => {
    let d = drafts({ instagram: { caption: "Pip IG", reviewed: true }, threads: { caption: "typed", edited: true } });
    const before = structuredClone(d);
    const r = originalEverywhere(STORY, d, ["instagram", "threads"]);
    for (const p of r.changed) d = apply(d, p, r.patches[p]!);
    expect(d.instagram).toMatchObject({ caption: STORY, reviewed: false, reopened: true });
    expect(d.threads).toMatchObject({ caption: STORY, edited: true });
    for (const p of r.changed) d = apply(d, p, r.undo[p]!);
    expect(d.instagram).toMatchObject({ caption: "Pip IG", reviewed: true });
    expect(d.instagram.reopened).toBeFalsy();
    expect(d.threads).toMatchObject({ caption: "typed", edited: true, reviewed: false });
    expect(d).toEqual(before);
  });
  test("the deck offers it next to Use original caption, with Undo, a confirm and the visible versions line", () => {
    const deck = src("components/create/PlatformDeck.tsx");
    expect(deck).toContain("Use on all platforms");
    expect(deck).toContain('action: { label: "Undo", onClick: back }');
    expect(deck).toContain('title="Use your caption on every platform?"');
    expect(deck).toContain('cancelLabel="Keep my edits"');
    expect(deck).toContain("all={everyPlace.length > 1 ?");
    expect(VERSIONS_LINE).toBe("Pip wrote a version for each platform. Edit any one, or use your caption everywhere.");
    expect(src("components/create/CaptionCards.tsx")).toContain("{VERSIONS_LINE}</p>");
  });
  test("new copy has no em or en dashes", () => {
    const lines = [SAVE_ABOUT, MODE_NOTE.now, MODE_NOTE.schedule, VERSIONS_LINE, everywhereLine({ changed: ["x"], tooLong: ["youtube"] }), everywhereAsk({ handEdited: ["x"], tooLong: [] })];
    for (const l of lines) expect(l).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("R1480 caption language hint", () => {
  test("Pip's video caption call sends the spoken language when the captions know it, and nothing otherwise", () => {
    const ws = src("components/create/CreateWorkspace.tsx");
    // R1607: a language picked in the Languages card wins over the captions' guess.
    expect(ws).toContain("const language = mlRef.current.ml.pick ? spoken.language : captionsRef.current?.lang || spoken.language;");
    expect(ws).toContain("...(language ? { language } : {}),");
  });
});
