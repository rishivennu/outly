/**
 * R1607 batch (pure, calls stubbed): L2 typed words in two languages = one charged request; L3 the row's language
 * (detected, unsure, override); P0-2 the watch gets the heard words and the row's language.
 */
import { describe, expect, test } from "bun:test";
import { rowVersions, writeVideoCopy, type GenDeps } from "../lib/client/bulk-captions";
import { batchStoryMeta, rowLanguage, rowPlanChoices } from "../lib/client/batch-language";
import { detectLanguage, emptyMulti, mergeKey, type Detection } from "../lib/captions/multilingual-core";
import { toChange, type SheetPlace } from "../lib/client/post-captions";

const TE = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది, అందరూ వచ్చారు. మీరు కూడా రండి!";
const EN = "Our village festival went beautifully today and everyone came. You should come too!";
const det = (language: string, status: Detection["status"] = "ok", script: Detection["script"] = "native"): Detection => ({ language, confidence: status === "ok" ? 0.9 : 0.3, status, mixed: [], script, words: 12, origin: "probe" });

type Call = { url: string; body: Record<string, unknown> };
function deps(o: { heard?: { det: Detection | null; heard: string }; story?: string; down?: boolean } = {}) {
  const calls: Call[] = [];
  const d: GenDeps = {
    frames: async () => ({ frames: ["f".repeat(300)], duration: 30 }),
    post: async <T,>(url: string, body: unknown) => {
      const b = body as Record<string, unknown>;
      calls.push({ url, body: b });
      if (url === "/api/ai/video-caption") return { story: o.story ?? TE, ticket: "watch-ticket" } as T;
      if (url === "/api/ai/adapt") return { source: "ai", items: [{ platform: "instagram", caption: TE, hashtags: "#a" }], ...(b.pair ? { ticket: "adapt-ticket" } : {}) } as T;
      if (url === "/api/ai/captions/multilingual" && o.down) throw new Error("busy");
      if (url === "/api/ai/captions/multilingual") return { versions: [{ lang: "te", text: TE, tags: "" }, { lang: "en", text: EN, tags: "" }] } as T;
      throw new Error(url);
    },
    wait: async () => {},
    ...(o.heard ? { language: async () => o.heard! } : {}),
  };
  /** A request is charged unless it rides a ticket. */
  const charged = () => calls.filter((c) => c.url !== "/api/ai/language" && !c.body.ticket).length;
  return { d, calls, charged };
}

describe("L2 typed words, two languages", () => {
  test("one charged request: adapt pays and hands its ticket to the versions call", async () => {
    const { d, calls, charged } = deps();
    const out = await writeVideoCopy({ ask: "all", platforms: ["instagram"], words: TE, plan: { mode: "bilingual" } }, d, new AbortController().signal);
    expect(calls.map((c) => c.url)).toEqual(["/api/ai/adapt", "/api/ai/captions/multilingual"]);
    expect(calls[0]!.body.pair).toBe(true);
    expect(calls[1]!.body.ticket).toBe("adapt-ticket");
    expect(charged()).toBe(1);
    expect(out.ml?.versions.en?.text).toBe(EN);
  });

  test("a watched video: the watch pays, adapt is not asked for a ticket", async () => {
    const { d, calls, charged } = deps({ heard: { det: det("te"), heard: "మా వీధి జాతర" } });
    await writeVideoCopy({ ask: "all", platforms: ["instagram"], plan: { mode: "bilingual" } }, d, new AbortController().signal);
    const adapt = calls.find((c) => c.url === "/api/ai/adapt")!;
    expect(adapt.body.pair).toBeUndefined();
    expect(calls.find((c) => c.url === "/api/ai/captions/multilingual")!.body.ticket).toBe("watch-ticket");
    // The watch and adapt are the two requests a watched video always took.
    expect(charged()).toBe(2);
  });
});

describe("P0-2 the batch watch hears the video", () => {
  test("the heard words and a sure language go to the watch", async () => {
    const { d, calls } = deps({ heard: { det: det("te"), heard: "మా వీధి జాతర సాయంత్రం" } });
    await writeVideoCopy({ ask: "all", platforms: ["instagram"], plan: { mode: "bilingual" } }, d, new AbortController().signal);
    const w = calls.find((c) => c.url === "/api/ai/video-caption")!;
    expect(w.body.transcript).toBe("మా వీధి జాతర సాయంత్రం");
    expect(w.body.language).toBe("te");
  });
  test("an unsure language is not sent; the row's pick is", async () => {
    const a = deps({ heard: { det: det("ta", "uncertain"), heard: "On Sunday at the fair" } });
    await writeVideoCopy({ ask: "all", platforms: ["instagram"], plan: { mode: "bilingual" } }, a.d, new AbortController().signal);
    expect(a.calls.find((c) => c.url === "/api/ai/video-caption")!.body.language).toBeUndefined();
    const b = deps({ heard: { det: det("ta", "uncertain"), heard: "x y" } });
    await writeVideoCopy({ ask: "all", platforms: ["instagram"], plan: { mode: "bilingual" }, pick: "te-Latn" }, b.d, new AbortController().signal);
    expect(b.calls.find((c) => c.url === "/api/ai/video-caption")!.body.language).toBe("te-Latn");
  });
});

describe("L3 the row's language", () => {
  test("labels: detected pair, not sure, nothing yet", () => {
    expect(rowLanguage(undefined, { mode: "bilingual" })).toEqual({ state: "pending" });
    expect(rowLanguage({ ...emptyMulti(), det: det("te") }, { mode: "bilingual" })).toMatchObject({ state: "ok", label: "Telugu + English" });
    expect(rowLanguage({ ...emptyMulti(), det: det("te", "uncertain") }, { mode: "bilingual" })).toMatchObject({ state: "ask", why: "Not sure" });
    expect(rowLanguage({ ...emptyMulti(), det: det("te", "ok", "latin") }, { mode: "bilingual" })).toMatchObject({ state: "ok", label: "Tenglish + English" });
  });
  test("choices include Telugu's two scripts", () => {
    expect(rowPlanChoices("te").filter((c) => !c.id.startsWith("only:")).map((c) => c.label)).toEqual(["Telugu + English", "Telugu only", "English only", "Telugu + Tenglish"]);
    expect(rowPlanChoices("te-Latn").map((c) => c.label)).toContain("Tenglish + Telugu");
  });
  test("an unsure row keeps its unused ticket; the pick spends it, and storyMeta never holds it", async () => {
    const a = deps({ heard: { det: det("te", "uncertain"), heard: "" } });
    const out = await writeVideoCopy({ ask: "all", platforms: ["instagram"], plan: { mode: "bilingual" } }, a.d, new AbortController().signal);
    expect(out.ml?.ticket).toBe("watch-ticket");
    expect(a.calls.some((c) => c.url === "/api/ai/captions/multilingual")).toBe(false);
    expect(JSON.parse(batchStoryMeta(out.ml!, out.story, "")).ml.ticket).toBeUndefined();
    const b = deps();
    const r = await rowVersions({ pick: "te", plan: { mode: "bilingual" }, story: out.story, ml: out.ml, places: ["instagram"], copy: out.copy }, b.d, new AbortController().signal);
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0]!.body.ticket).toBe("watch-ticket");
    expect(r.ml.pick).toBe("te");
    expect(r.ml.versions.en?.text).toBe(EN);
  });
});

describe("P0-3 batch: an English watch caption is not the Telugu version", () => {
  test("sure Telugu, English watch story, Original: the Telugu version is written on the watch ticket", async () => {
    const { d, calls, charged } = deps({ heard: { det: det("te"), heard: "మా వీధి జాతర" }, story: EN });
    const out = await writeVideoCopy({ ask: "all", platforms: ["instagram"], plan: { mode: "original" } }, d, new AbortController().signal);
    const v = calls.find((c) => c.url === "/api/ai/captions/multilingual")!;
    expect(v.body.keep).toEqual([]);
    expect(v.body.ticket).toBe("watch-ticket");
    expect(out.ml?.versions.te?.text).toBe(TE);
    expect(out.ml?.versions.te?.text).not.toBe(EN);
    expect(out.copy.instagram?.caption).toBe(TE);
    // The versions call rides the watch's ticket: no charge beyond the two a watched video always takes.
    expect(charged()).toBe(2);
  });
});

describe("M2 a row's language change that fails", () => {
  test("rowVersions throws instead of handing back fewer versions", async () => {
    const { d } = deps({ down: true });
    const was = { ...emptyMulti(), det: det("te"), versions: { te: { text: TE, tags: "", edited: false }, en: { text: EN, tags: "", edited: false } } };
    await expect(rowVersions({ pick: "te-Latn", plan: { mode: "bilingual" }, story: TE, ml: was, places: ["instagram"], copy: {} }, d, new AbortController().signal)).rejects.toThrow("didn't come out right");
  });
});

describe("R1607 small fixes", () => {
  test("L2: a Hashtags line does not make a combined caption stale", () => {
    expect(mergeKey([{ lang: "te", text: `${TE}\nHashtags: #a #b` }, { lang: "en", text: EN }])).toBe(mergeKey([{ lang: "te", text: TE }, { lang: "en", text: EN }]));
  });
  test("L3: Apply counts only places whose words or hashtags change", () => {
    const row = (o: Partial<SheetPlace>): SheetPlace => ({ targetId: "t", platform: "instagram", before: "a", after: "b", hashtags: "", status: "write", ...o });
    expect(toChange([row({}), row({ after: "a" }), row({ after: "a", tagsChange: true }), row({ status: "kept" })])).toBe(2);
  });
  test("L5: English given names are not Tenglish", () => {
    expect(detectLanguage([{ text: "Anna and Mari went to the market with their friends this morning", origin: "text" }]).language).toBe("en");
  });
});
