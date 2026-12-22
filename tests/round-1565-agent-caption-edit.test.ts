/**
 * R1565 (12-22): how the agent edits the words of an existing post (lib/agent/caption-edit-core.ts). Pure. Adding
 * text keeps the caption character for character and puts the text before a clearly trailing hashtag block; a caption
 * that already has it (any case, spacing, end punctuation, http(s)://, www., trailing slash) is left alone; removing
 * and replacing touch only the match; a destination that would go over its limit is flagged and never cut.
 */
import { describe, expect, test } from "bun:test";
import * as c from "../lib/agent/caption-edit-core";

const CTA = "Try it free at outlly.com";
const add = (cur: string | null, text = CTA) => c.editText(cur, { kind: "append", text });

describe("R1565 adding text", () => {
  test("after the caption, on its own paragraph", () => {
    expect(add("New video is live!")).toEqual({ text: "New video is live!\n\nTry it free at outlly.com", status: "changed" });
    expect(add("New video is live!  \n\n")).toEqual({ text: "New video is live!\n\nTry it free at outlly.com", status: "changed" });
  });
  test("an empty caption becomes the text", () => {
    expect(add("")).toEqual({ text: CTA, status: "changed" });
    expect(add(null)).toEqual({ text: CTA, status: "changed" });
    expect(add("   \n ")).toEqual({ text: CTA, status: "changed" });
  });
  test("before a trailing hashtag block on its own line, keeping the block and its spacing", () => {
    expect(add("Big launch day\n\n#launch #creator #growth").text).toBe("Big launch day\n\nTry it free at outlly.com\n\n#launch #creator #growth");
    expect(add("Big launch day\n#launch\n#creator").text).toBe("Big launch day\n\nTry it free at outlly.com\n#launch\n#creator");
  });
  test("two or more hashtags closing the last line are a block; one closing a sentence is not", () => {
    expect(add("Big launch day #launch #creator").text).toBe("Big launch day\n\nTry it free at outlly.com\n\n#launch #creator");
    expect(add("Loving this #summer").text).toBe("Loving this #summer\n\nTry it free at outlly.com");
    expect(add("We are #1 in the charts").text).toBe("We are #1 in the charts\n\nTry it free at outlly.com");
  });
  test("a caption that is only hashtags gets the text first", () => {
    expect(add("#launch #creator").text).toBe("Try it free at outlly.com\n\n#launch #creator");
  });
  test("hashtags in the middle of the caption stay where they are", () => {
    const cap = "#launch day is here\nCome and see";
    expect(add(cap).text).toBe(`${cap}\n\nTry it free at outlly.com`);
  });
  test("emoji, mentions, other links and other scripts are kept character for character", () => {
    const cap = "🚀 नया वीडियो आ गया! 新しい動画 👩‍👩‍👧 @friend https://example.com/a?b=1 and www.other.io\n\n#लॉन्च #新作";
    const out = add(cap).text;
    expect(out).toBe("🚀 नया वीडियो आ गया! 新しい動画 👩‍👩‍👧 @friend https://example.com/a?b=1 and www.other.io\n\nTry it free at outlly.com\n\n#लॉन्च #新作");
    expect(out.replace("\n\nTry it free at outlly.com", "")).toBe(cap);
  });
  test("prepend puts the text first and keeps the rest", () => {
    expect(c.editText("Body\n\n#a #b", { kind: "prepend", text: "NEW:" })).toEqual({ text: "NEW:\n\nBody\n\n#a #b", status: "changed" });
    expect(c.editText("", { kind: "prepend", text: "NEW:" }).text).toBe("NEW:");
  });
});

describe("R1565 a caption that already has the text is left alone", () => {
  const same = [
    "Watch this. Try it free at outlly.com",
    "Watch this. TRY IT FREE AT OUTLLY.COM",
    "Watch this.\n\ntry   it free\nat outlly.com",
    "Watch this. Try it free at outlly.com.",
    "Watch this. Try it free at outlly.com!",
    "Watch this. Try it free at https://outlly.com",
    "Watch this. Try it free at http://www.outlly.com/",
    "Watch this. Try it free at www.outlly.com/ #a #b",
    "Try it free at Outlly.com\n\n#a #b",
  ];
  for (const cap of same) {
    test(JSON.stringify(cap), () => {
      expect(c.hasText(cap, CTA)).toBe(true);
      expect(add(cap)).toEqual({ text: cap, status: "already" });
    });
  }
  test("the request itself may carry the scheme, www., a slash or a full stop", () => {
    for (const ask of ["Try it free at https://outlly.com/", "try it free at www.outlly.com.", "Try it free at outlly.com!"]) expect(add("Hi. Try it free at outlly.com", ask).status).toBe("already");
  });
  test("a different link, a different word, or a longer word is not the same text", () => {
    for (const cap of ["Try it free at outlly.com/pricing", "Try it free at outlly.community", "Try it free at notoutlly.com", "Try it free at blog.outlly.com", "Try it for free at outlly.com", "Retry it free at outlly.com.au"]) {
      expect(c.hasText(cap, CTA)).toBe(false);
      expect(add(cap).status).toBe("changed");
    }
  });
  test("adding twice changes nothing the second time", () => {
    const once = add("Hello\n\n#a #b").text;
    expect(add(once)).toEqual({ text: once, status: "already" });
  });
});

describe("R1565 removing and replacing", () => {
  test("remove takes the line with it and leaves the rest as it was", () => {
    expect(c.editText("Hello there\n\nTry it free at outlly.com\n\n#a #b", { kind: "remove", text: CTA })).toEqual({ text: "Hello there\n\n#a #b", status: "changed" });
    expect(c.editText("Hello there\n\nTry it free at https://www.outlly.com/.", { kind: "remove", text: CTA }).text).toBe("Hello there");
    expect(c.editText("Try it free at outlly.com\nHello  there", { kind: "remove", text: CTA }).text).toBe("Hello  there");
  });
  test("remove inside a sentence leaves one space and keeps other links and double spaces elsewhere", () => {
    const cap = "See  https://example.com now. Try it free at outlly.com! Then tell @me 🙂";
    expect(c.editText(cap, { kind: "remove", text: CTA }).text).toBe("See  https://example.com now. Then tell @me 🙂");
  });
  test("remove when it is not there says so and changes nothing", () => {
    expect(c.editText("Hello", { kind: "remove", text: CTA })).toEqual({ text: "Hello", status: "not_found" });
    expect(c.editText("", { kind: "remove", text: CTA }).status).toBe("not_found");
  });
  test("removing the only words leaves an empty caption", () => {
    expect(c.editText("Try it free at outlly.com", { kind: "remove", text: CTA })).toEqual({ text: "", status: "changed" });
  });
  test("replace swaps every match and nothing else", () => {
    expect(c.editText("Link in bio. More soon. LINK IN BIO!", { kind: "replace", find: "link in bio", with: "Try it free at outlly.com" })).toEqual({ text: "Try it free at outlly.com. More soon. Try it free at outlly.com!", status: "changed" });
    expect(c.editText("Nothing here", { kind: "replace", find: "link in bio", with: "x" }).status).toBe("not_found");
  });
  test("set replaces the whole caption; the same words are not a change", () => {
    expect(c.editText("Old", { kind: "set", text: "New" })).toEqual({ text: "New", status: "changed" });
    expect(c.editText("Same", { kind: "set", text: "Same" }).status).toBe("already");
  });
});

describe("R1565 hashtags", () => {
  test("add to a hashtags field: missing ones only, any case, order kept", () => {
    expect(c.editTags("#launch #creator", ["#Outlly"], "add", false)).toEqual({ text: "#launch #creator #Outlly", status: "changed" });
    expect(c.editTags("#launch #OUTLLY", ["outlly"], "add", false)).toEqual({ text: "#launch #OUTLLY", status: "already" });
    expect(c.editTags("", ["#Outlly", "#outlly", "new"], "add", false).text).toBe("#Outlly #new");
    expect(c.editTags("#outllyapp", ["#outlly"], "add", false).text).toBe("#outllyapp #outlly");
  });
  test("remove from a hashtags field", () => {
    expect(c.editTags("#a #Outlly #b", ["#outlly"], "remove", false)).toEqual({ text: "#a #b", status: "changed" });
    expect(c.editTags("#a #b", ["#outlly"], "remove", false).status).toBe("not_found");
  });
  test("inside a caption (X): joins a trailing block, else goes on its own paragraph", () => {
    expect(c.editTags("Big day #launch #creator", ["#Outlly"], "add", true).text).toBe("Big day #launch #creator #Outlly");
    expect(c.editTags("Big day", ["#Outlly"], "add", true).text).toBe("Big day\n\n#Outlly");
    expect(c.editTags("Big #Outlly day", ["#Outlly"], "remove", true).text).toBe("Big day");
  });
  test("parseTags drops what is not a hashtag", () => {
    expect(c.parseTags("#a, b  #A c-d #é_1 ##x")).toEqual(["#a", "#b", "#é_1", "#x"]);
  });
});

describe("R1565 one destination at a time", () => {
  test("YouTube's words are its description; the title and hashtags are not touched", () => {
    const p = c.planTargetEdit({ platform: "youtube", title: "My Short", caption: "ignored", description: "About this video", hashtags: "#a" }, { kind: "append", text: CTA });
    expect(p).toEqual({ field: "description", before: "About this video", after: "About this video\n\nTry it free at outlly.com", status: "change", message: null });
  });
  test("Instagram edits the caption; the hashtags field stays as it is (the publisher joins them after the caption)", () => {
    const p = c.planTargetEdit({ platform: "instagram", caption: "Hello", hashtags: "#a #b" }, { kind: "append", text: CTA });
    expect(p).toMatchObject({ field: "caption", after: "Hello\n\nTry it free at outlly.com", status: "change" });
  });
  test("a place that publishes the description when the caption is empty gets the edit there", () => {
    expect(c.planTargetEdit({ platform: "tiktok", caption: "", description: "Words" }, { kind: "append", text: CTA }).field).toBe("description");
    expect(c.planTargetEdit({ platform: "tiktok", caption: "", description: "" }, { kind: "append", text: CTA })).toMatchObject({ field: "caption", after: CTA });
  });
  test("already there and not found are reported, nothing is written", () => {
    expect(c.planTargetEdit({ platform: "instagram", caption: "Hi. try it free at OUTLLY.com." }, { kind: "append", text: CTA })).toMatchObject({ status: "already", after: "Hi. try it free at OUTLLY.com." });
    expect(c.planTargetEdit({ platform: "youtube", description: "Hi" }, { kind: "remove", text: CTA }).status).toBe("not_found");
  });
  test("over the platform's limit is flagged with what to do, and the caption is not cut", () => {
    const long = "x".repeat(270);
    const p = c.planTargetEdit({ platform: "x", caption: long }, { kind: "append", text: CTA });
    expect(p.status).toBe("flagged");
    expect(p.before).toBe(long);
    expect(p.after.startsWith(long)).toBe(true);
    expect(p.message).toContain("280");
    expect(p.message).toContain("Nothing was cut");
    const ig = c.planTargetEdit({ platform: "instagram", caption: "y".repeat(2180), hashtags: "#a #b #c" }, { kind: "append", text: CTA });
    expect(ig.status).toBe("flagged");
    expect(c.planTargetEdit({ platform: "instagram", caption: "y".repeat(2100), hashtags: "#a" }, { kind: "append", text: CTA }).status).toBe("change");
  });
  test("removing text from a caption that is already over its limit is allowed", () => {
    const cap = `${"x".repeat(275)} ${CTA}`;
    expect(c.planTargetEdit({ platform: "x", caption: cap }, { kind: "remove", text: CTA })).toMatchObject({ status: "change", after: "x".repeat(275) });
  });
  test("hashtags: the field where the platform has one, the caption on X, and never twice", () => {
    expect(c.planTargetEdit({ platform: "instagram", caption: "Hi", hashtags: "#a" }, { kind: "add_hashtags", tags: ["#Outlly"] })).toMatchObject({ field: "hashtags", after: "#a #Outlly", status: "change" });
    expect(c.planTargetEdit({ platform: "x", caption: "Hi" }, { kind: "add_hashtags", tags: ["#Outlly"] })).toMatchObject({ field: "caption", after: "Hi\n\n#Outlly", status: "change" });
    expect(c.planTargetEdit({ platform: "instagram", caption: "Made with #outlly", hashtags: "#a" }, { kind: "add_hashtags", tags: ["#Outlly"] }).status).toBe("already");
    expect(c.planTargetEdit({ platform: "instagram", caption: "Made with #outlly today", hashtags: "#a" }, { kind: "remove_hashtags", tags: ["#Outlly"] })).toMatchObject({ field: "caption", after: "Made with today", status: "change" });
  });
  test("titles only where the platform has one", () => {
    expect(c.planTargetEdit({ platform: "youtube", title: "Old" }, { kind: "set_title", text: "New" })).toMatchObject({ field: "title", after: "New", status: "change" });
    expect(c.planTargetEdit({ platform: "instagram", title: "" }, { kind: "set_title", text: "New" }).status).toBe("unsupported");
    expect(c.planTargetEdit({ platform: "youtube", title: "Old" }, { kind: "set_title", text: "t".repeat(101) }).status).toBe("flagged");
  });
  test("a text post can't be emptied", () => {
    expect(c.planTargetEdit({ platform: "x", caption: CTA }, { kind: "remove", text: CTA }, "text").status).toBe("flagged");
  });
  test("the preview says exactly what will be done", () => {
    expect(c.describeOp({ kind: "append", text: CTA })).toBe('Add "Try it free at outlly.com" to the end of each caption');
    expect(c.describeOp({ kind: "add_hashtags", tags: ["Outlly"] })).toBe("Add #Outlly to the hashtags");
  });
});
