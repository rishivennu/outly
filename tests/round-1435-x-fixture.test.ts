/**
 * R1435 review fixes: the X count held to twitter-text 3.1.0 without the package. tests/fixtures/x-count.json holds
 * 506 posts with the number the library gave when they were recorded (its conformance cases, every link tail and
 * emoji join the review found, Unicode sequences and random posts). Ours must never be lower, and must be equal
 * wherever every ending in the post is one the library knows. Round 2 adds the sweep over every a-z ending the library
 * knows, the cut of a long unspaced piece, a cut next to a stray joiner, and the guard before anything is sent to X.
 */
import { describe, expect, test } from "bun:test";
import { humanError, platformCut, platformLength } from "../lib/domain";
import { xText } from "../lib/social/x";
import fixture from "./fixtures/x-count.json";

type Case = { group: string; text: string; x: number; exact: boolean };
const sweep = fixture.sweep as { shape: string; x: number }[];
const endings = fixture.endings as string[];
const cases = fixture.cases as Case[];
const x = (s: string) => platformLength("x", s);
const byText = (t: string) => cases.find((c) => c.text === t)!;

describe("R1435 the count against the recorded library numbers", () => {
  test("never lower than the library, equal where every ending is known", () => {
    const lower = cases.filter((c) => x(c.text) < c.x).map((c) => [c.text, x(c.text), c.x]);
    const unequal = cases.filter((c) => c.exact && x(c.text) !== c.x).map((c) => [c.text, x(c.text), c.x]);
    expect(lower).toEqual([]);
    expect(unequal).toEqual([]);
    expect(cases.length).toBeGreaterThan(450);
  });

  test("a link ends where the library ends it: Japanese, a full stop, a curly quote, an ellipsis, 's and an emoji stay outside", () => {
    expect(x("https://a.com/\u65e5\u672c")).toBe(27);
    expect(x("https://a.com/caf\u00e9/\u65e5\u672c")).toBe(27);
    expect(x("https://example.com/\u3002")).toBe(25);
    expect(x("https://a.com/\u201d")).toBe(24);
    expect(x("https://a.com/x\u2026")).toBe(25);
    expect(x("https://a.com/x\u2019s")).toBe(25);
    expect(x("https://a.com/\ud83d\ude00")).toBe(25);
    expect(x("http://example.com/a_(b)")).toBe(23);
    expect(x("\u65e5\u672ca.com")).toBe(27);
  });

  test("an emoji join counts 2 only when the library knows it, otherwise part by part", () => {
    for (const t of ["\u2764\ufe0f\u200d\ud83d\udd25", "\ud83d\udc26\u200d\u2b1b", "\ud83c\udf4b\u200d\ud83d\udfe9", "\ud83d\ude42\u200d\u2194\ufe0f", "\ud83d\udeb6\u200d\u27a1\ufe0f"]) expect(x(t)).toBe(5);
    expect(x("\ud83e\uddd1\u200d\ud83e\uddd1\u200d\ud83e\uddd2")).toBe(8);
    expect(x("\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc66")).toBe(2);
    expect(x("\ud83c\udff3\ufe0f\u200d\ud83c\udf08")).toBe(2);
  });

  test("endings we do not know are counted both ways, so the larger number is kept", () => {
    expect(x("file.txt")).toBe(23);
    expect(x("a.com.xyzzy")).toBe(byText("a.com.xyzzy").x);
    expect(x("my.photo.txt")).toBeGreaterThanOrEqual(byText("my.photo.txt").x);
  });
});

describe("R1435 the cut on the recorded posts", () => {
  const limits = [0, 1, 2, 5, 23, 24, 30, 100, 280];
  test("a prefix of the NFC text, within the limit, never ending inside an emoji the library counts as one", () => {
    for (const c of cases)
      for (const limit of limits) {
        const cut = platformCut("x", c.text, limit);
        expect(c.text.normalize().startsWith(cut)).toBe(true);
        expect(x(cut)).toBeLessThanOrEqual(Math.max(0, limit));
        if (c.x <= limit && c.exact) expect(cut).toBe(c.text.normalize());
      }
    expect(platformCut("x", "ab\u2764\ufe0f\u200d\ud83d\udd25", 4)).toBe("ab");
    expect(platformCut("x", "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc66b", 2)).toBe("\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc66");
  });
});

describe("R1435 without Intl.Segmenter", () => {
  test("the count is the same and the cut still fits", () => {
    const before = cases.map((c) => x(c.text));
    const saved = Intl.Segmenter;
    try {
      delete (Intl as { Segmenter?: unknown }).Segmenter;
      expect(typeof Intl.Segmenter).toBe("undefined");
      expect(cases.map((c) => x(c.text))).toEqual(before);
      for (const c of cases) for (const limit of [3, 24, 280]) expect(x(platformCut("x", c.text, limit))).toBeLessThanOrEqual(limit);
    } finally {
      (Intl as { Segmenter?: unknown }).Segmenter = saved;
    }
  });
});

describe("R1435 round 2", () => {
  test("every a-z ending the library knows counts exactly as the library does, bare, with a scheme, a path, a port and a query", () => {
    expect(endings.length).toBe(1419);
    const off = sweep.flatMap(({ shape, x: want }) => endings.map((t) => shape.replace("{}", t)).filter((t) => x(t) !== want).map((t) => [t, x(t), want]));
    expect(off).toEqual([]);
    expect(x("http://foo.photography/a")).toBe(23);
    expect(x("http://foo.travelersinsurance/a")).toBe(23);
  });

  const unspaced = (n: number) => (Array.from({ length: 6 }, (_, i) => `w.q${"qabcdef"[i + 1]}q`).join("") + "a.".repeat(n)).slice(0, n);
  test("a long unspaced piece past the work bound still cuts to a non-empty prefix that fits", () => {
    for (const text of [unspaced(3950), unspaced(800), "a.qqa.b.qqb.c.qqc.d.qqd.e.qqe.f.qqf.g.qqg.h.qqh" + "x".repeat(3000)])
      for (const limit of [1, 10, 280, 1000]) {
        const cut = platformCut("x", text, limit);
        expect(cut.length).toBeGreaterThan(0);
        expect(text.startsWith(cut)).toBe(true);
        expect(x(cut)).toBeLessThanOrEqual(limit);
      }
  });

  test("past the work bound a cut still never lands inside a link", () => {
    const link = "https://example.com/x";
    const text = link + "\ud83d\ude00a.qqa\ud83d\ude00b.qqb\ud83d\ude00c.qqc\ud83d\ude00d.qqd\ud83d\ude00e.qqe\ud83d\ude00f.qqf\ud83d\ude00g.qqg";
    for (let limit = 1; limit < 40; limit++) {
      const cut = platformCut("x", text, limit);
      expect(cut === "" || cut.startsWith(link)).toBe(true);
      expect(x(cut)).toBeLessThanOrEqual(limit);
    }
    expect(platformCut("x", text, 30).startsWith(link)).toBe(true);
  });

  test("a cut never splits a space from a stray joiner after it, or CR from LF", () => {
    const flag = "\ud83c\udff4\udb40\udc67\udb40\udc62\udb40\udc65\udb40\udc6e\udb40\udc67\udb40\udc7f";
    expect(platformCut("x", `https://a.com/x \u200d${flag}`, 24)).toBe("https://a.com/x");
    expect(platformCut("x", "ab\r\n" + "c".repeat(300), 3)).toBe("ab");
    expect(platformCut("x", "ab\r\n" + "c".repeat(300), 4)).toBe("ab\r\n");
  });

  test("X is never sent an empty text because of a cut", () => {
    expect(xText("hello", "t")).toBe("hello");
    expect(xText("", "t")).toBe("");
    expect(() => xText("e" + "\u0301".repeat(400), "x create post")).toThrow(expect.objectContaining({ code: "TOO_LONG", retryable: false }));
    expect(humanError("x", "TOO_LONG").title).toBe("The text couldn't be shortened to fit X's limit, so it didn't go up. Edit it and try again.");
  });
});
