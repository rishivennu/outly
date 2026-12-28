/** R1600: the versions are saved with the draft (storyMeta "ml"); older drafts read as before, and the saved string stays under the cap. */
import { describe, expect, test } from "bun:test";
import { captionKey, emptyMeta, META_MAX, parseMeta, serializeMeta, staleFor } from "../components/create/story-meta";
import { editVersion, emptyMulti, parseMulti, takeVersion } from "../lib/captions/multilingual-core";

describe("R1600 ml in storyMeta", () => {
  test("an older draft has no ml and reads exactly as before", () => {
    const old = { ...emptyMeta("own"), own: "mine", from: { tiktok: captionKey("mine") } };
    const m = parseMeta(JSON.stringify(old));
    expect(m).toEqual(old);
    expect(m && "ml" in m).toBe(false);
  });
  test("versions, plan and choices round-trip; unknown or bad keys are dropped", () => {
    const ml = { ...emptyMulti(), pick: "te", mode: "bilingual" as const, versions: { te: { text: "పండుగ", tags: "#పండుగ", edited: true }, en: { text: "Festival", tags: "", edited: false } }, publish: { instagram: "combined", x: "english" } };
    const back = parseMeta(serializeMeta({ ...emptyMeta(), ml }, "పండుగ"));
    expect(back?.ml).toEqual(ml);
    const bad = parseMulti({ pick: "<b>", mode: "loud", versions: { "../x": { text: "no" }, en: { text: 5 } }, publish: { instagram: 7, nope: "english" }, extra: 1 });
    expect(bad).toEqual({ ...emptyMulti(), versions: { en: { text: "", tags: "", edited: false } } });
    expect(parseMulti(null)).toBeNull();
    expect(parseMulti([])).toBeNull();
  });
  test("over the cap the combined caption goes first, then version tags, then history, and the versions last", () => {
    const long = "ఊ".repeat(4000);
    const ml = { ...emptyMulti(), combined: "c".repeat(9000), versions: { te: { text: long, tags: "#t".repeat(250), edited: false }, en: { text: "e".repeat(4000), tags: "#e".repeat(250), edited: false } } };
    const meta = { ...emptyMeta(), original: "o".repeat(4000), seen: "s".repeat(900), before: "b".repeat(4000), accepted: "a".repeat(4000), ml };
    const s = serializeMeta(meta, "g".repeat(4000));
    expect(s.length).toBeLessThanOrEqual(META_MAX);
    const back = parseMeta(s)!;
    expect(back.ml?.combined).toBe("");
    expect(back.ml?.versions.te.tags).toBe("");
    expect(back.generated).toBe("g".repeat(4000));
    // under the cap nothing is dropped
    const small = parseMeta(serializeMeta({ ...emptyMeta(), ml }, "short"))!;
    expect(small.ml?.combined).toBe("c".repeat(9000));
    expect(small.ml?.versions.te.text).toBe(long);
  });
  test("a version the creator edited is only offered, unless they ask to replace it", () => {
    const m = editVersion(emptyMulti(), "en", "My own English");
    const r = takeVersion(m, "en", "Outlly's English", "#x");
    expect(r.offer).toBe(true);
    expect(r.meta.versions.en.text).toBe("My own English");
    const forced = takeVersion(m, "en", "Outlly's English", "#x", true);
    expect(forced.offer).toBe(false);
    expect(forced.meta.versions.en).toEqual({ text: "Outlly's English", tags: "#x", edited: false });
    expect(takeVersion(emptyMulti(), "te", "కొత్త", "").offer).toBe(false);
  });
  test("staleFor reads each place's own source when given one", () => {
    const from = { instagram: captionKey("తెలుగు"), x: captionKey("English") };
    const per = (p: string) => (p === "x" ? "English" : "తెలుగు");
    expect(staleFor(from, ["instagram", "x"], per, () => true)).toEqual([]);
    expect(staleFor(from, ["instagram", "x"], "తెలుగు", () => true)).toEqual(["x"]);
  });
});
