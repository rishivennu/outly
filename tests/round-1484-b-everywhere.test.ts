/** R1484 lane b: Step 3 Everywhere as a bento grid. Layout and presentation only; every handler and state path stays. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Draft } from "../lib/client/checks";
import { CARD_ICON, CARD_LABEL, cardKind, type CardKind } from "../components/create/CaptionCards";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const deck = src("components/create/PlatformDeck.tsx");
const cards = src("components/create/CaptionCards.tsx");
const pane = src("components/create/PlatformPreview.tsx");
const opts = src("components/create/TargetOptions.tsx");
const css = src("app/globals.css");
const lane = css.slice(css.indexOf("/* R1484b everywhere bento"), css.indexOf("/* end R1484b everywhere bento */"));
const draft = (o: Partial<Draft> = {}): Draft => ({ enabled: true, title: "", caption: "", description: "", hashtags: "", firstComment: "", note: "", reviewed: false, ...o });

describe("R1484b bento structure", () => {
  test("the step is one .bento section with a .bento-grid and glass bento cards, each with its own test id", () => {
    expect(deck).toContain('<div className="bento w-full min-w-0" data-testid="everywhere-bento">');
    expect(deck).toContain('<div className="bento-grid">');
    for (const id of ["bento-platforms", "bento-editor", "bento-editor-form", "bento-preview", "bento-connect"]) expect(deck).toContain(`data-testid="${id}"`);
    expect(cards).toContain('data-testid="bento-captions" className="glass bento-card');
    expect(pane).toContain('className="eb-prev-card glass bento-card min-w-0" data-testid="bento-preview-card"');
  });
  test("the platform-coloured SURFACE washes and their extra wrapper are gone", () => {
    expect(deck).not.toContain("SURFACE");
    expect(deck).not.toContain("radial-gradient");
    expect(deck).not.toContain("rounded-[32px]");
  });
  test("lane CSS is layout only and reads the step's own width", () => {
    expect(lane).not.toMatch(/\b(transform|transition)\s*:/);
    expect(lane).toContain("@container bento (min-width: 700px)");
    expect(lane).toContain("@container bento (min-width: 940px)");
    expect(lane).not.toContain("position: fixed");
  });
  test("viewport breakpoints for the deck layout are gone from the deck files", () => {
    expect(pane).not.toMatch(/\blg:/);
    expect(cards).not.toContain("sm:grid-cols-2");
    expect(deck).not.toContain("md:grid-cols-2");
  });
});

describe("R1484b platform cards: two separate facts, words and icons", () => {
  test("approval and publishing are two lines, both with an icon", () => {
    expect(deck).toContain("const kind = cardKind({ busy: p.writing.includes(pl), proposal: !!p.proposals[pl], draft: d });");
    expect(deck).toContain("const send = sendState(d.enabled, !!d.reviewed, s.blocked);");
    expect(deck).toContain("<KindIcon");
    expect(deck).toContain("<send.Icon");
    for (const w of ['"Not selected"', '"Needs a fix"', '"Approval required"', '"Ready to publish"']) expect(deck).toContain(w);
  });
  test("selected wears a lime edge, not a glow; the switch is the draft's enabled flag", () => {
    expect(deck).toContain('d.enabled ? "bg-lime/[0.05] shadow-[inset_3px_0_0_hsl(var(--lime))]" : "bg-secondary/20"');
    expect(deck).toContain("<Switch.Root id={`send-${pl}`} checked={d.enabled} onCheckedChange={(v) => p.onDraft(pl, { enabled: v })}");
  });
  test("every card kind has its own icon and label", () => {
    const kinds: CardKind[] = ["writing", "proposal", "empty", "needs-review", "edited", "approved"];
    for (const k of kinds) {
      expect(CARD_ICON[k]).toBeTruthy();
      expect(CARD_LABEL[k].length).toBeGreaterThan(0);
    }
    expect(cardKind({ busy: false, proposal: false, draft: draft({ caption: "hi", reviewed: true }) })).toBe("approved");
  });
});

describe("R1484b caption cards", () => {
  test("one approval pill per card; the button says what it does, not the state again", () => {
    expect(cards.match(/CARD_LABEL\[kind\]/g)?.length).toBe(1);
    expect(cards).toContain('{d.reviewed ? "Undo approval" : "Approve"}');
  });
  test("long captions clamp with a measured Show all", () => {
    expect(cards).toContain('!full && "line-clamp-4"');
    expect(cards).toContain("aria-expanded={full}");
    expect(cards).toContain('{full ? "Show less" : "Show all"}');
  });
  test("Approve all and Regenerate all stay, as secondary actions", () => {
    expect(cards).toContain('variant="subtle" size="sm" className="min-h-11 rounded-full px-4" disabled={!toApprove.length}');
    expect(cards).toContain("Regenerate all");
    expect(cards).not.toContain('variant="lime"');
  });
  test("over the limit is said in words, not only in red", () => {
    expect(cards).toContain(", over the limit");
  });
});

describe("R1484b editor groups", () => {
  test("five folds with aria-expanded, remembered per platform on the deck", () => {
    expect(deck).toContain('type GroupKey = "caption" | "tags" | "comment" | "cover" | "options";');
    expect(deck).toContain("const isOpen = (k: GroupKey) => p.groups[`${pl}:${k}`] ?? opened[k];");
    expect(deck).toContain("setGroups((g) => ({ ...g, [`${pl}:${k}`]: v }))");
    expect(deck).toContain("aria-expanded={p.open}");
    expect(deck).toContain("hidden={!p.open}");
  });
  test("a fold holding a problem opens by itself, so Launch's focusOptionProblem still finds the field", () => {
    expect(deck).toContain('options: has("options") || optionProblems(pl, d.options).length > 0,');
    expect(deck).toContain("if (!focusOptionProblem(pl)) cards.current[pl]?.focus({ preventScroll: true });");
  });
  test("Edit on a caption card and an accepted suggestion open the fold they point at", () => {
    expect(deck).toContain('onGroup(pl, "caption", true);');
    expect(deck).toContain("p.onGroup(pl, GROUP_OF[field], true);");
  });
  test("TargetOptions drops its own frame inside a fold and keeps it for the photo flow", () => {
    expect(deck).toContain("<TargetOptions platform={pl} options={d.options} onChange={(options) => set({ options })} bare />");
    expect(opts).toContain('className={bare ? BARE : FRAME}');
    expect(src("components/create/FormatComposer.tsx")).toContain('<TargetOptions platform="threads" options={threadsOpts} onChange={setThreadsOpts} text />');
  });
});

describe("R1484b preview", () => {
  test("one preview, poster until play, folded only under 700px of the step's width", () => {
    expect(pane).toContain("interactive: true");
    expect(pane).toContain('data-open={open ? "true" : "false"}');
    expect(lane).toContain('.eb-prev .eb-prev-body[data-open="false"] { display: none; }');
    expect(lane).toContain(".eb-prev .eb-prev-toggle { display: none; }");
    expect(deck.match(/<PlatformPreview /g)?.length).toBe(1);
  });
});
