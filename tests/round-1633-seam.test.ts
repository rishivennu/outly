/** R1633: two parts meet mid-sentence and the engine spells the shared words differently: each is shown once. */
import { expect, test } from "bun:test";
import { stitchWords } from "../lib/captions/timing";

const W = (list: [string, number, number][]) => list.map(([w, s, e]) => ({ w, s, e }));
const join = (a: [string, number, number][], b: [string, number, number][]) =>
  stitchWords([{ from: 0, to: 61.25, words: W(a) }, { from: 61.25, to: Infinity, words: W(b) }]).map((x) => x.w).join(" ");

// Times as the engine gave them for the same 2.5 s of Camp 07 in both parts.
test("the same word in two scripts is one word", () => {
  const a: [string, number, number][] = [["ఇక్కడ", 60.2, 60.24], ["వీకెండ్స్", 60.28, 60.68], ["లో", 60.68, 60.8], ["ట్రెకింగ్", 60.8, 61.24]];
  const b: [string, number, number][] = [["weekends", 60.3, 60.66], ["లో", 60.68, 60.8], ["trekking", 60.8, 61.28], ["కోర్సులు", 61.28, 61.68], ["జరుగుతాయి.", 61.7, 62.1]];
  expect(join(a, b)).toBe("ఇక్కడ వీకెండ్స్ లో ట్రెకింగ్ కోర్సులు జరుగుతాయి.");
});
test("a word the first part missed still comes in, also right beside one both heard", () => {
  expect(join([["one", 60, 60.4], ["three", 61, 61.2]], [["two", 60.5, 60.9], ["three", 61, 61.2], ["four", 61.5, 61.9]])).toBe("one two three four");
  expect(join([["one", 60.3, 60.8]], [["one", 60.0, 60.3], ["two", 60.35, 60.8], ["three", 61.4, 61.8]])).toBe("one two three");
});
test("another word of the same script over the same moment is not a copy", () => {
  expect(join([["go", 61, 61.5]], [["can", 61, 61.5], ["now", 61.6, 62]])).toContain("can");
  expect(join([["చివరిలో", 60.8, 61.2]], [["చివర్లో", 60.82, 61.24], ["మా", 61.4, 61.6]])).toBe("చివరిలో మా");
});
test("words that only touch in time are both kept", () => {
  expect(join([["one", 60.2, 60.8]], [["two", 60.7, 61.2], ["three", 61.3, 61.6]])).toBe("one two three");
});
