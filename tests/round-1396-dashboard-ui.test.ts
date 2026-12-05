import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { addChips } from "@/components/ui/chip-input";

/*
 * Round 1396 (user, 12-05): "look to all components and add the which will make ui and ux more enhanced" (Lightswind
 * catalogue, admin and user dashboard). Three things that were really missing: one copy control that always says it
 * worked, chips for the comma lists (the old boxes ate the comma being typed), and the app's own dialog instead of the
 * browser's confirm() in the pricing editor. These pin them.
 */
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const copyBtn = read("components/ui/copy-button.tsx");
const chips = read("components/ui/chip-input.tsx");

const COPY_SITES = [
  "components/admin/growth/CampaignLinks.tsx",
  "components/admin/BehaviorAnalyses.tsx",
  "components/admin/IntegrationsForm.tsx",
  "components/admin/partners/AttributionCard.tsx",
  "components/admin/BetaPanel.tsx",
  "components/settings/TeamCard.tsx",
  "components/settings/ReferralCard.tsx",
  "components/settings/TwoStepCard.tsx",
  "components/posts/PostSheet.tsx",
  "components/billing/BetaRedeem.tsx",
];

describe("R1396 copy button", () => {
  test("every dashboard and admin copy goes through the shared control", () => {
    const raw = COPY_SITES.filter((f) => read(f).includes("navigator.clipboard"));
    const unshared = COPY_SITES.filter((f) => !read(f).includes('from "@/components/ui/copy-button"'));
    expect(raw).toEqual([]);
    expect(unshared).toEqual([]);
  });

  test("it says it worked, to the eye and to a screen reader, and says so when it did not", () => {
    expect(copyBtn).toContain('<span role="status" className="sr-only">{copied ? `${what} copied` : ""}</span>');
    expect(copyBtn).toContain('else toast(failText, "error");');
    expect(copyBtn).toContain("{copied ? <Check");
    // the two labels share one grid cell, so the button keeps its width when "Copied" shows
    expect(copyBtn).toContain('<span className="inline-grid">');
    expect(copyBtn).toContain("export const COPIED_MS = 1800;");
    // the invite link's own button keeps its width too, and a copied new beta code is not read twice
    const ref = read("components/settings/ReferralCard.tsx");
    expect(ref).toContain('<span role="status" className="sr-only">{copied ? "Invite link copied" : ""}</span>');
    expect(ref).toContain('<span className="inline-grid">');
    const beta = read("components/admin/BetaPanel.tsx");
    expect(beta).not.toContain('<div className="mt-3 flex flex-wrap items-center gap-2" role="status">');
    expect(beta).toContain('<span role="status" className="flex">');
  });

  test("the fallback hands focus back, and reduced motion only fades", () => {
    expect(copyBtn).toContain('document.execCommand("copy")');
    expect(copyBtn).toContain("had?.focus?.({ preventScroll: true });");
    expect(copyBtn).toContain("const reduce = useReducedMotion();");
    expect(copyBtn).toMatch(/reduce\s*\?\s*\{ initial: \{ opacity: 0 \}, animate: \{ opacity: 1, transition: T\.fade \}/);
    expect(copyBtn).not.toMatch(/type:\s*"spring"|bounce|elastic/);
  });
});

describe("R1396 chip input", () => {
  test("addChips splits on commas and new lines, trims, skips blanks and repeats in any case", () => {
    expect(addChips([], "launch week, growth ,, Growth\nseo")).toEqual(["launch week", "growth", "seo"]);
    expect(addChips(["SEO"], "seo, tips")).toEqual(["SEO", "tips"]);
  });

  test("addChips keeps to the limit and applies the normaliser", () => {
    expect(addChips(["a", "b"], "c, d, e", undefined, 3)).toEqual(["a", "b", "c"]);
    const slug = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "-");
    expect(addChips([], "Pro Manager, creator", slug)).toEqual(["pro-manager", "creator"]);
    // a chip cut to its length is still a repeat of one already there
    expect(addChips(["launch"], "Launch week", (s) => s.trim().slice(0, 6))).toEqual(["launch"]);
  });

  test("text that adds nothing (a repeat, or a full list) is said, not dropped silently", () => {
    expect(chips).toContain("} else if (raw.split(SEP).some((p) => cut(p))) {");
    expect(chips).toContain('const why = full ? `No room: up to ${max}.` : "Already in the list.";');
    // exact repeats from stored data still get their own key
    expect(chips).toContain("key={value.indexOf(v) === i ? v : `${v}#${i}`}");
  });

  test("Enter never submits the form, Backspace takes the last chip back, each chip has a named remove button", () => {
    expect(chips).toContain('if (e.key === "Enter" && !e.nativeEvent.isComposing) {');
    expect(chips).toContain("e.preventDefault(); // never submits the form it sits in");
    expect(chips).toContain('} else if (e.key === "Backspace" && !draft && value.length && !e.nativeEvent.isComposing) {');
    expect(chips).toContain("aria-label={`Remove ${v}`}");
    // a 24px button with a 44px hit area
    expect(chips).toContain("after:absolute after:-inset-2.5");
    expect(chips).toContain('<span role="status" className="sr-only">{said}</span>');
  });

  test("the blog desk and the pack plans use chips, within the API's limits", () => {
    const desk = read("components/admin/blog/ReviewDesk.tsx");
    expect(desk).not.toContain("splitList");
    expect(desk).toContain('<ChipInput id="sk" value={d.secondaryKeywords ?? []} onChange={(v) => set("secondaryKeywords", v)} max={12} maxLength={80}');
    expect(desk).toContain('<ChipInput id="tg" value={d.tags ?? []} onChange={(v) => set("tags", v)} max={10} maxLength={40}');
    const route = read("app/api/admin/blog/posts/[id]/route.ts");
    expect(route).toContain("tags: z.array(z.string().max(40)).max(10).optional(),");
    expect(route).toContain("secondaryKeywords: z.array(z.string().max(80)).max(12).optional(),");
    const lab = read("components/admin/PricingLab.tsx");
    expect(lab).toContain("<ChipInput aria-label={`${p.id} plans`} value={p.plans}");
  });
});

describe("R1396 pricing editor", () => {
  test("unsaved changes are confirmed in the app's dialog, not the browser's", () => {
    const ed = read("components/admin/PricingEditor.tsx");
    expect(ed).not.toMatch(/\bconfirm\("/); // a real call, not the comment that names it
    expect(ed).toContain('title="Discard unsaved changes?"');
    expect(ed).toContain('cancelLabel="Keep editing"');
    expect(ed).toContain("if (!sure && dirty && sel !== id) return setLeaving(id);");
    // Discard switches with the check skipped; closing the dialog (Keep editing) only forgets where it was going
    expect(ed).toContain("onOpenChange={(o) => !o && setLeaving(null)}");
    expect(ed).toContain("onConfirm={() => { const id = leaving; setLeaving(null); if (id) pick(id, true); }}");
  });
});
