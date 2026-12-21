/**
 * R1561 (12-21): a YouTube description came back as "...Subscribe for more solo build updates. #Outlly #AIWriter
 * #SoloDev #Shorts". Publishing adds the hashtags field after the description, so the tags would show twice. polish()
 * only moved tags that sat on a line of their own; now a run of tags closing the last sentence moves too, and words
 * that use a tag inside the sentence stay as written.
 */
import { describe, expect, test } from "bun:test";
import { polish } from "@/lib/ai/caption-engine";
import { youtubeDescription } from "@/lib/social/youtube-text";

const count = (s: string, t: string) => s.split(t).length - 1;

describe("R1561 tags at the end of the last sentence", () => {
  test("the 12-21 YouTube description: tags leave the text and show once on YouTube", () => {
    const tags = "#Outlly #AIWriter #SoloDev #Shorts";
    const { copy } = polish("youtube", { title: "Day 18", caption: "", description: `Captions now come back in a second. Subscribe for more solo build updates. ${tags}`, hashtags: tags });
    expect(copy.description).toBe("Captions now come back in a second. Subscribe for more solo build updates.");
    expect(copy.hashtags).toBe(tags);
    const sent = youtubeDescription(copy.description, copy.hashtags);
    for (const t of tags.split(" ")) expect(count(sent, t)).toBe(1);
  });

  test("an Instagram caption ending in an emoji and tags: they move into an empty hashtags field", () => {
    const { copy } = polish("instagram", { caption: "Day 17: my AI wrote about the wrong video\n\nSend this to a fellow creator 📝 #outlly #buildinpublic", hashtags: "" });
    expect(copy.caption).toBe("Day 17: my AI wrote about the wrong video\n\nSend this to a fellow creator 📝");
    expect(copy.hashtags).toBe("#outlly #buildinpublic");
  });

  test("an emoji with a variation selector counts as a sentence end", () => {
    const { copy } = polish("instagram", { caption: "Shipped it ❤️ #indiedev", hashtags: "" });
    expect(copy.caption).toBe("Shipped it ❤️");
    expect(copy.hashtags).toBe("#indiedev");
  });

  test("text order is kept: sentence-end tags come before a tag-only line under them, duplicates once", () => {
    const { copy } = polish("instagram", { caption: "Small fix, big relief. #solofounder\n#buildinpublic #india", hashtags: "#india #startup" });
    expect(copy.caption).toBe("Small fix, big relief.");
    expect(copy.hashtags).toBe("#india #startup #solofounder #buildinpublic");
  });

  test("a tag that is part of the sentence stays", () => {
    expect(polish("instagram", { caption: "I love #coffee", hashtags: "" }).copy.caption).toBe("I love #coffee");
    expect(polish("instagram", { caption: "Sunset at #Vizag beach today.", hashtags: "" }).copy.caption).toBe("Sunset at #Vizag beach today.");
    expect(polish("instagram", { caption: "Tags: #a #b", hashtags: "" }).copy.caption).toBe("Tags: #a #b");
  });

  test("a number after a sentence stays: 'We made it! #1' is not a hashtag", () => {
    const { copy } = polish("instagram", { caption: "We made it! #1", hashtags: "#launch" });
    expect(copy.caption).toBe("We made it! #1");
    expect(copy.hashtags).toBe("#launch");
  });

  test("only the last line is touched", () => {
    const { copy } = polish("youtube", { title: "T", caption: "", description: "Part one is out. #series\n\nPart two lands Friday.", hashtags: "#a #b #c" });
    expect(copy.description).toBe("Part one is out. #series\n\nPart two lands Friday.");
  });

  test("a caption that is only tags after a sentence still keeps the sentence", () => {
    const { copy } = polish("tiktok", { caption: "Watch till the end! #fyp #bakery", hashtags: "" });
    expect(copy.caption).toBe("Watch till the end!");
    expect(copy.hashtags).toBe("#bakery");
  });
});
