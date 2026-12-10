/**
 * R1425 review fixes (slices A and B): Facebook's and LinkedIn's repeat refusals, a lookup by words never taking
 * another destination's post, a rescheduled post starting clean, X links counted the way twitter-text finds them,
 * LinkedIn counted with its escapes, and the smaller guards. Pure checks first, then the worker on the test database.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as realRegistry from "../lib/social/registry";
import { XPublisher } from "../lib/social/x";
import { FacebookPublisher } from "../lib/social/facebook";
import { LinkedInPublisher } from "../lib/social/linkedin";
import { littleText, littleTextLength } from "../lib/social/linkedin-text";
import { httpFailure, sameText, type PublishContext, type RemoteState, type SocialPublisher } from "../lib/social/types";
import { copyLimitIssues, platformLength, xWeightedLength } from "../lib/posts/limits";
import { sameTextMessage } from "../lib/posts/conflicts";
import { savePostSchema } from "../lib/validation";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
type Call = { url: string; method: string; body: Record<string, unknown> | null };
function mockFetch(handler: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const c: Call = { url, method: (init.method ?? "GET").toUpperCase(), body: typeof init.body === "string" ? JSON.parse(init.body) : null };
    calls.push(c);
    return handler(c);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fb506 = () => json({ error: { message: "(#506) Duplicate status message", type: "OAuthException", code: 506, fbtrace_id: "AbC" } }, 400);

/*
 * twitter-text conformance, commit 30e2430d90cff3b46393ea54caf511441983c260 (the commit lib/posts/x-tlds.ts is from):
 * conformance/validate.yml WeightedTweetsWithDiscountedEmojiCounterTest (the config v3 twin of WeightedTweetsCounterTest,
 * same cases, emoji 2 each; cases under 400 characters) and conformance/extract.yml "urls" (ASCII cases under 120).
 */
const WEIGHTED: [string, string, number][] = [
  ["Regular Tweet with url", "Hi http://test.co", 26],
  ["Just url", "http://test.co", 23],
  ["Long tweet, overflow at char index 280", "285 chars-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-", 285],
  ["Long tweet with url in the middle, overflow at char index 284", "285 chars- http://www.twitter.com/jack xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-", 299],
  ["Long tweet with url at the end, overflow at char index 265", "xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx- http://www.twitter.com/jack ", 289],
  ["10 url string, no overflow", "https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha https://www.twitter.com/aloha ", 240],
  ["160 CJK char, overflow at char index 140", "\u6545\u4eba\u897f\u8f9e\u9ec4\u9e64\u697c\uff0c\u70df\u82b1\u4e09\u6708\u4e0b\u626c\u5dde\u3002\u5b64\u5e06\u8fdc\u5f71\u78a7\u7a7a\u5c3d\uff0c\u552f\u89c1\u957f\u6c5f\u5929\u9645\u6d41\u3002\u6731\u96c0\u6865\u8fb9\u91ce\u8349\u82b1\uff0c\u4e4c\u8863\u5df7\u53e3\u5915\u9633\u659c\u3002\u65e7\u65f6\u738b\u8c22\u5802\u524d\u71d5\uff0c\u98de\u5165\u5bfb\u5e38\u767e\u59d3\u5bb6\u3002\u671d\u8f9e\u767d\u5e1d\u5f69\u4e91\u95f4\uff0c\u5343\u91cc\u6c5f\u9675\u4e00\u65e5\u8fd8\u3002\u4e24\u5cb8\u733f\u58f0\u557c\u4e0d\u4f4f\uff0c\u8f7b\u821f\u5df2\u8fc7\u4e07\u91cd\u5c71\u3002\u6cea\u6e7f\u7f57\u5dfe\u68a6\u4e0d\u6210\uff0c\u591c\u6df1\u524d\u6bbf\u6309\u6b4c\u58f0\u3002\u7ea2\u989c\u672a\u8001\u6069\u5148\u65ad\uff0c\u659c\u501a\u85b0\u7b3c\u5750\u5230\u660e\u3002\u72ec\u5728\u5f02\u4e61\u4e3a\u5f02\u5ba2\uff0c\u6bcf\u9022\u4f73\u8282\u500d\u601d\u4eb2\u3002\u9065\u77e5\u5144\u5f1f\u767b\u9ad8\u5904\uff0c\u904d\u63d2\u8331\u8438\u5c11\u4e00\u4eba\u3002", 320],
  ["160 emoji char, overflow at char index 140", "\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37\ud83d\ude37", 320],
  ["3 latin char + 160 CJK char, overflow at char index 141", "the\u6545\u4eba\u897f\u8f9e\u9ec4\u9e64\u697c\uff0c\u70df\u82b1\u4e09\u6708\u4e0b\u626c\u5dde\u3002\u5b64\u5e06\u8fdc\u5f71\u78a7\u7a7a\u5c3d\uff0c\u552f\u89c1\u957f\u6c5f\u5929\u9645\u6d41\u3002\u6731\u96c0\u6865\u8fb9\u91ce\u8349\u82b1\uff0c\u4e4c\u8863\u5df7\u53e3\u5915\u9633\u659c\u3002\u65e7\u65f6\u738b\u8c22\u5802\u524d\u71d5\uff0c\u98de\u5165\u5bfb\u5e38\u767e\u59d3\u5bb6\u3002\u671d\u8f9e\u767d\u5e1d\u5f69\u4e91\u95f4\uff0c\u5343\u91cc\u6c5f\u9675\u4e00\u65e5\u8fd8\u3002\u4e24\u5cb8\u733f\u58f0\u557c\u4e0d\u4f4f\uff0c\u8f7b\u821f\u5df2\u8fc7\u4e07\u91cd\u5c71\u3002\u6cea\u6e7f\u7f57\u5dfe\u68a6\u4e0d\u6210\uff0c\u591c\u6df1\u524d\u6bbf\u6309\u6b4c\u58f0\u3002\u7ea2\u989c\u672a\u8001\u6069\u5148\u65ad\uff0c\u659c\u501a\u85b0\u7b3c\u5750\u5230\u660e\u3002\u72ec\u5728\u5f02\u4e61\u4e3a\u5f02\u5ba2\uff0c\u6bcf\u9022\u4f73\u8282\u500d\u601d\u4eb2\u3002\u9065\u77e5\u5144\u5f1f\u767b\u9ad8\u5904\uff0c\u904d\u63d2\u8331\u8438\u5c11\u4e00\u4eba\u3002", 323],
  ["282 chars with a normalized character within valid range but outside 280", "282 chars-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxxxxxx-xxxxxA\u0301x", 281],
  ["Count a mix of single byte single word, and double word unicode characters", "H\ud83d\udc31\u263a\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc66", 7],
  ["Count unicode emoji chars inside the basic multilingual plane", "\ud83d\ude37\ud83d\udc7e\ud83d\ude21\ud83d\udd25\ud83d\udca9", 10],
  ["Count unicode emoji chars outside the basic multilingual plane with skin tone modifiers", "\ud83d\ude4b\ud83c\udffd\ud83d\udc68\u200d\ud83c\udfa4", 4],
  ["Handle General Punctuation Characters with visible spaces(u2000-200A), no ZWJ/ZWNJ", "This is a tweet with general punctuation characters: \u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b \u2010 \u2011 \u2012 \u2013 \u2014 \u2015 \u2016  \u2017 \u2018 \u2019 \u201a \u201b \u201c \u201d \u201e \u201f \u2032 \u2033 \u2034 \u2035 \u2036 \u2037", 110],
  ["Handle a 64 character domain without protocol", "randomurlrandomurlrandomurlrandomurlrandomurlrandomurlrandomurls.com", 68],
  ["Do not allow > 140 CJK characters by virtue of CJK chars greater than 63 punycode encoded chars in the host", "\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053 http://\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046.com", 358],
  ["Allow > 140 CJK characters by virtue of CJK chars less than 63 punycode encoded chars in the host", "\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053 http://\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3042\u3044.com", 264],
  ["Emoji with a leading character in the latin range is counted as 2", "1\u20e3", 2],
  ["Unicode 10.0 emoji", "Unicode 10.0 emoji: \ud83e\udd2a; \ud83e\uddd5; \ud83e\uddd5\ud83c\udffe; \ud83c\udff4\udb40\udc67\udb40\udc62\udb40\udc65\udb40\udc6e\udb40\udc67\udb40\udc7f", 34],
  ["Unicode 9.0 emoji", "Unicode 9.0 emoji: \ud83e\udd20; \ud83d\udc83; \ud83d\udc83\ud83c\udffe", 29],
];
const EXTRACT: [string, string, string[]][] = [
  ["Extract a lone URL", "http://example.com", ["http://example.com"]],
  ["Extract valid URL: http://google.com", "text http://google.com", ["http://google.com"]],
  ["Extract valid URL: http://foobar.com/#", "text http://foobar.com/#", ["http://foobar.com/#"]],
  ["Extract valid URL: http://google.com/#foo", "text http://google.com/#foo", ["http://google.com/#foo"]],
  ["Extract valid URL: http://google.com/#search?q=iphone%20-filter%3Alinks", "text http://google.com/#search?q=iphone%20-filter%3Alinks", ["http://google.com/#search?q=iphone%20-filter%3Alinks"]],
  ["Extract valid URL: http://twitter.com/#search?q=iphone%20-filter%3Alinks", "text http://twitter.com/#search?q=iphone%20-filter%3Alinks", ["http://twitter.com/#search?q=iphone%20-filter%3Alinks"]],
  ["Extract valid URL: http://somedomain.com/index.php?path=/abc/def/", "text http://somedomain.com/index.php?path=/abc/def/", ["http://somedomain.com/index.php?path=/abc/def/"]],
  ["Extract valid URL: http://www.boingboing.net/2007/02/14/katamari_damacy_phon.html", "text http://www.boingboing.net/2007/02/14/katamari_damacy_phon.html", ["http://www.boingboing.net/2007/02/14/katamari_damacy_phon.html"]],
  ["Extract valid URL: http://somehost.com:3000", "text http://somehost.com:3000", ["http://somehost.com:3000"]],
  ["Extract valid URL: http://xo.com/~matthew+%ff-x", "text http://xo.com/~matthew+%ff-x", ["http://xo.com/~matthew+%ff-x"]],
  ["Extract valid URL: http://xo.com/~matthew+%ff-,.;x", "text http://xo.com/~matthew+%ff-,.;x", ["http://xo.com/~matthew+%ff-,.;x"]],
  ["Extract valid URL: http://xo.com/,.;x", "text http://xo.com/,.;x", ["http://xo.com/,.;x"]],
  ["Extract valid URL: http://en.wikipedia.org/wiki/Primer_(film)", "text http://en.wikipedia.org/wiki/Primer_(film)", ["http://en.wikipedia.org/wiki/Primer_(film)"]],
  ["Extract valid URL: http://www.ams.org/bookstore-getitem/item=mbk-59", "text http://www.ams.org/bookstore-getitem/item=mbk-59", ["http://www.ams.org/bookstore-getitem/item=mbk-59"]],
  ["Extract valid URL: http://chilp.it/?77e8fd", "text http://chilp.it/?77e8fd", ["http://chilp.it/?77e8fd"]],
  ["Extract valid URL: http://x.com/oneletterdomain", "text http://x.com/oneletterdomain", ["http://x.com/oneletterdomain"]],
  ["Extract valid URL: http://msdn.microsoft.com/ja-jp/library/system.net.httpwebrequest(v=VS.100).aspx", "text http://msdn.microsoft.com/ja-jp/library/system.net.httpwebrequest(v=VS.100).aspx", ["http://msdn.microsoft.com/ja-jp/library/system.net.httpwebrequest(v=VS.100).aspx"]],
  ["Extract valid URL with hyphen as query ending char: https://www.youtube.com/watch?v=LOxOAuDHzaw&list=PLPoq910Q9jXhuH6pit_KwIsck9fEz_9U-", "text https://www.youtube.com/watch?v=LOxOAuDHzaw&list=PLPoq910Q9jXhuH6pit_KwIsck9fEz_9U-", ["https://www.youtube.com/watch?v=LOxOAuDHzaw&list=PLPoq910Q9jXhuH6pit_KwIsck9fEz_9U-"]],
  ["DO NOT extract invalid URL: http://no-tld", "text http://no-tld", []],
  ["DO NOT extract invalid URL: http://tld-too-short.x", "text http://tld-too-short.x", []],
  ["DO NOT extract invalid URL with invalid preceding character: (http://twitter.com", "(http://twitter.com", ["http://twitter.com"]],
  ["Extract a very long hyphenated sub-domain URL (single letter hyphens)", "text http://word-and-a-number-8-ftw.domain.com/", ["http://word-and-a-number-8-ftw.domain.com/"]],
  ["DO NOT Extract a hyphenated TLD (even though it's usually a typo)", "text http://domain.com-that-you-should-have-put-a-space-after", []],
  ["Extract URL ending with # value", "text http://foo.com?#foo text", ["http://foo.com?#foo"]],
  ["Extract URLs without protocol on (com|org|edu|gov|net) domains", "foo.com foo.net foo.org foo.edu foo.gov", ["foo.com", "foo.net", "foo.org", "foo.edu", "foo.gov"]],
  ["Extract URLs without protocol not on (com|org|edu|gov|net) domains", "foo.baz foo.co.jp www.xxxxxxx.baz www.foo.co.uk wwwww.xxxxxxx foo.comm foo.somecom foo.govedu foo.jp", ["foo.co.jp", "www.foo.co.uk", "foo.jp"]],
  ["Extract URLs without protocol on ccTLD with slash", "t.co/abcde bit.ly/abcde", ["t.co/abcde", "bit.ly/abcde"]],
  ["Extract URLs with protocol on ccTLD domains", "http://foo.jp http://fooooo.jp", ["http://foo.jp", "http://fooooo.jp"]],
  ["Extract URLs with a - or + at the end of the path", "Go to http://example.com/a+ or http://example.com/a-", ["http://example.com/a+", "http://example.com/a-"]],
  ["Extract URLs with longer paths ending in -", "Go to http://example.com/view/slug-url-?foo=bar", ["http://example.com/view/slug-url-?foo=bar"]],
  ["Extract URLs beginning with a space", "@user Try http:// example.com/path", ["example.com/path"]],
  ["DO NOT Extract URL with domain preceeded by underscore: http://domain-begin_dash_2314352345_dfasd.foo-cow_4352.com", "text http://domain-dash_2314352345_dfasd.foo-cow_4352.com", []],
  ["DO NOT Extract URLs with a - or + in the middle of an email address", "Email me at name.al-lastname@foo.com or name.al+lastname@foo.com", []],
  ["Extract URLs with a - in the middle", "Find my page at name.al-lastname.com", ["name.al-lastname.com"]],
  ["Extract some (tv|co) short URLs without protocol on ccTLD domains without path", "MLB.tv vine.co twitch.tv t.co", ["MLB.tv", "vine.co", "twitch.tv", "t.co"]],
  ["Extract URLs with underscores and dashes in the subdomain", "test http://sub_domain-dash.twitter.com", ["http://sub_domain-dash.twitter.com"]],
  ["Extract URL with minimum number of valid characters", "test http://a.b.cd", ["http://a.b.cd"]],
  ["Extract URLs containing underscores and dashes", "test http://a_b.c-d.com", ["http://a_b.c-d.com"]],
  ["Extract URLs containing dashes in the subdomain", "test http://a-b.c.com", ["http://a-b.c.com"]],
  ["Extract URLs with dashes in the domain name", "test http://twitter-dash.com", ["http://twitter-dash.com"]],
  ["Extract URLs with lots of symbols then a period", "http://www.bestbuy.com/site/Currie+Technologies+-+Ezip+400+Scooter/9885188.p?id=1218189013070&skuId=9885188", ["http://www.bestbuy.com/site/Currie+Technologies+-+Ezip+400+Scooter/9885188.p?id=1218189013070&skuId=9885188"]],
  ["DO NOT extract URLs containing leading dashes in the subdomain", "test http://-leadingdash.twitter.com", []],
  ["DO NOT extract URLs containing leading dashes in the domain with a subdomain", "test http://leadingdash.-twitter.com", []],
  ["DO NOT extract URLs containing trailing dashes in the subdomain", "test http://trailingdash-.twitter.com", []],
  ["DO NOT extract URLs containing trailing dashes in the domain with a subdomain", "test http://trailingdash.twitter-.com", []],
  ["DO NOT extract URLs containing leading underscores in the subdomain", "test http://_leadingunderscore.twitter.com", []],
  ["DO NOT extract URLs containing leading underscores in the domain with a subdomain", "test http://leadingunderscore._twitter.com", []],
  ["DO NOT extract URLs containing trailing underscores in the subdomain", "test http://trailingunderscore_.twitter.com", []],
  ["DO NOT extract URLs containing trailing underscores in the domain with a subdomain", "test http://trailingunderscore.twitter_.com", []],
  ["DO NOT extract URLs containing leading dashes in the domain name", "test http://-twitter.com", []],
  ["DO NOT extract URLs containing trailing dashes in the domain name", "test http://twitter-.com", []],
  ["DO NOT extract URLs containing underscores in the domain name", "test http://twitter_underscore.com", []],
  ["DO NOT extract URLs containing underscores in the tld", "test http://twitter.c_o_m", []],
  ["Extract valid URL http://www.foo.com/foo/path-with-period./", "test http://www.foo.com/foo/path-with-period./", ["http://www.foo.com/foo/path-with-period./"]],
  ["Extract valid URL http://www.foo.org.za/foo/bar/688.1", "test http://www.foo.org.za/foo/bar/688.1", ["http://www.foo.org.za/foo/bar/688.1"]],
  ["Extract valid URL http://www.foo.com/bar-path/some.stm?param1=foo;param2=P1|0||P2|0", "test http://www.foo.com/bar-path/some.stm?param1=foo;param2=P1|0||P2|0", ["http://www.foo.com/bar-path/some.stm?param1=foo;param2=P1|0||P2|0"]],
  ["Extract valid URL http://foo.com/bar/123/foo_&_bar/", "test http://foo.com/bar/123/foo_&_bar/", ["http://foo.com/bar/123/foo_&_bar/"]],
  ["Extract valid URL http://www.cp.sc.edu/events/65", "test http://www.cp.sc.edu/events/65 test", ["http://www.cp.sc.edu/events/65"]],
  ["Extract valid URL http://www.andersondaradio.no.comunidades.net/", "http://www.andersondaradio.no.comunidades.net/ test test", ["http://www.andersondaradio.no.comunidades.net/"]],
  ["DO NOT include period at the end of URL", "test http://twitter.com/.", ["http://twitter.com/"]],
  ["Extract a URL with a ton of trailing periods", "Test a ton of periods http://example.com/path..........................................", ["http://example.com/path"]],
  ["Extract a URL with a ton of trailing commas", "Test a ton of periods http://example.com/,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,", ["http://example.com/"]],
  ["Extract a URL with a ton of trailing '!'", "Test a ton of periods http://example.com/path/!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!", ["http://example.com/path/"]],
  ["DO NOT extract URLs in hashtag or @mention", "#test.com @test.com #http://test.com @http://test.com #t.co/abcde @t.co/abcde", []],
  ["Extract a t.co URL with a trailing apostrophe", "I really like http://t.co/pbY2NfTZ's website", ["http://t.co/pbY2NfTZ"]],
  ["Extract a t.co URL with a trailing hyphen", "Check this site out http://t.co/FNkPfmii- it's great", ["http://t.co/FNkPfmii"]],
  ["Extract a t.co URL with a trailing colon", "According to http://t.co/ulYGBYSo: the internet is cool", ["http://t.co/ulYGBYSo"]],
  ["Extract a t.co URL with a long path", "I really like http://t.co/abcdefghijklmnopqrstuvwxyz0123456789", ["http://t.co/abcdefghijklmnopqrstuvwxyz0123456789"]],
  ["DO NOT extract URLs with > 40 characters in a t.co slug", "I really like http://t.co/abcdefghijklmnopqrstuvwxyz012345678901234", []],
  ["DO NOT extract URL if preceded by $", "$http://twitter.com $twitter.com $http://t.co/abcde $t.co/abcde $t.co $TVI.CA $RBS.CA", []],
  ["DO NOT extract .bz2 file name as URL", "long.test.tar.bz2 test.tar.bz2 tar.bz2", []],
  ["DO NOT extract URL with gTLD followed by @ sign", "john.doe.gov@mail.com", []],
  ["DO NOT extract URL with ccTLD followed by @ sign", "john.doe.jp@mail.com", []],
];

describe("X counts links the way twitter-text finds them", () => {
  test.each(WEIGHTED)("validate.yml: %s", (_d, text, want) => expect(xWeightedLength(text)).toBe(want));
  // Every expected link counts 23 and the rest (ASCII) its own length; a text with no link counts its length.
  // R1436: the count is R1435's (lib/domain.ts), never under X's; it counts a few names X leaves as words (a file name,
  // a domain before an @) as links, so those cases are held to "never under" instead of equal.
  const HIGHER = new Set(["Extract URLs without protocol not on (com|org|edu|gov|net) domains", "DO NOT extract .bz2 file name as URL", "DO NOT extract URL with gTLD followed by @ sign", "DO NOT extract URL with ccTLD followed by @ sign"]);
  test.each(EXTRACT)("extract.yml: %s", (d, text, urls) => {
    const want = 23 * urls.length + text.length - urls.reduce((n, u) => n + u.length, 0);
    if (HIGHER.has(d)) expect(xWeightedLength(text)).toBeGreaterThan(want);
    else expect(xWeightedLength(text)).toBe(want);
  });
  test("the review's cases: a file name, an e-mail address, a newer top level domain", () => {
    // R1436: R1435 counts an a-z ending it does not know as a link (X says 8), never lower than X.
    expect(xWeightedLength("index.js")).toBe(23);
    expect(xWeightedLength("mail me user@gmail.com")).toBe(22);
    expect(xWeightedLength("a.shop")).toBe(23);
    expect(xWeightedLength("Open at a.shop today")).toBe(5 + 3 + 23 + 6);
    expect(xWeightedLength("#launch.com $tag.com")).toBe(20);
  });
});

describe("LinkedIn counts its escapes", () => {
  const marks = "( ) [ ] # * _ ".repeat(300).trim();
  test("the limit check counts what the publisher sends", () => {
    expect(marks.length).toBe(4199);
    expect(platformLength("linkedin", marks)).toBe(littleTextLength(marks));
    expect(littleTextLength("(a)")).toBe(5);
    const ok = "(".repeat(1500);
    expect(copyLimitIssues({ platform: "linkedin", caption: ok }, "text")).toEqual([]);
    expect(copyLimitIssues({ platform: "linkedin", caption: `${ok}#` }, "text")[0].message).toBe("The LinkedIn post is 2 characters over its 3000 character limit.");
    expect(platformLength("threads", marks)).toBe(marks.length);
  });
  test("the publisher never sends over 3000, and a cut never leaves half an escape", () => {
    expect(littleText("(".repeat(1500), 3000)).toBe("\\(".repeat(1500));
    const cut = littleText(`a${"(".repeat(2000)}`, 3000);
    expect(cut.length).toBe(2999);
    expect(cut.endsWith("\\(")).toBe(true);
    expect(littleText("x".repeat(3001), 3000).length).toBe(3000);
  });
  test("a checked text full of marks goes out whole, escaped", async () => {
    const words = "[a] (b) #c *d* _e_ ".repeat(80).trim();
    expect(copyLimitIssues({ platform: "linkedin", caption: words }, "text")).toEqual([]);
    const calls = mockFetch(() => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:9" } }));
    const c: PublishContext = { account: { id: "a", platformUserId: "p1", username: "me", accessToken: "tok" } as never, media: null, format: "text", items: [], content: { caption: words }, attempt: 0 };
    await new LinkedInPublisher().publish(c, "litext:abc");
    const sent = String(calls[0].body?.commentary);
    expect(sent.length).toBe(littleTextLength(words));
    expect(sent.length).toBeLessThanOrEqual(3000);
    expect(sent.replace(/\\(.)/g, "$1")).toBe(words);
  });
});

describe("refusals and small guards", () => {
  test("Facebook code 506 is a repeat, not a media problem; LinkedIn's duplicate 422 too", async () => {
    expect((await httpFailure(fb506(), "fb")).code).toBe("DUPLICATE");
    expect((await httpFailure(json({ error: { message: "bad", type: "OAuthException", code: 100, fbtrace_id: "x" } }, 400), "fb")).code).toBe("MEDIA_REJECTED");
    expect((await httpFailure(json({ message: "Content is a duplicate of urn:li:share:7", status: 422 }, 422), "li")).code).toBe("DUPLICATE");
    expect((await httpFailure(json({ message: "Error validating the post", status: 422 }, 422), "li")).code).toBe("MEDIA_REJECTED");
  });
  test("words typed decomposed match the platform's composed copy", () => {
    expect(sameText("cafe\u0301 opens", "caf\u00e9 opens")).toBe(true);
  });
  test("the same-words warning makes no claim about X's window", () => {
    expect(sameTextMessage("x")).toBe("X refuses a post that repeats a recent one on the same account. Change the words or pick another time.");
  });
  test("a save with no file and no format says to send format text", () => {
    const msg = (b: object) => {
      const r = savePostSchema.safeParse(b);
      return r.success ? "" : r.error.issues[0].message;
    };
    expect(msg({ targets: [{ platform: "x", caption: "Hi" }] })).toBe("Send format: text for a text post.");
    expect(msg({ format: "video", targets: [{ platform: "x", caption: "Hi" }] })).toBe("Add a photo or video first.");
    expect(msg({ format: "photo", targets: [{ platform: "x", caption: "Hi" }] })).toBe("Add a photo or video first.");
  });
});

/* ---------------- through the worker, against the throwaway database ---------------- */

const g = globalThis as unknown as { __tbPub?: SocialPublisher; __queueBackend?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => g.__tbPub ?? realFor(p, a),
}));

type Job = { name: string; data: any };
let jobs: Job[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let runJob: typeof import("../lib/queue/handlers").runJob;
let encrypt: typeof import("../lib/crypto").encrypt;
let services: typeof import("../lib/services");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ runJob } = await import("../lib/queue/handlers"));
  ({ encrypt } = await import("../lib/crypto"));
  services = await import("../lib/services");
}, 60_000);
afterAll(() => {
  g.__tbPub = undefined;
  g.__queueBackend = previousBackend;
});
beforeEach(() => {
  jobs = [];
  g.__tbPub = undefined;
});

let n = 0;
async function account(platform: string) {
  n++;
  const user = await db.user.create({ data: { name: "TF", email: `tf${n}-${Date.now()}@example.test`, passwordHash: "x" } });
  const acc = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `${platform}-user-${n}`, username: "@me", accessToken: encrypt("tok"), status: "connected" } });
  return { userId: user.id, acc };
}
async function target(userId: string, accId: string, platform: string, caption: string, data: Record<string, unknown> = {}, format = "text") {
  const post = await db.post.create({ data: { userId, format, title: "T", status: "publishing" } });
  return db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: accId, caption, platformStatus: "queued", ...data } });
}
const job = (targetId: string, platform: string) => ({ targetId, platform }) as any;
const fresh = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
async function drain(limit = 12) {
  for (let i = 0; i < limit && jobs.length; i++) {
    const j = jobs.shift()!;
    await runJob(j.name as any, j.data);
  }
}
const lostAnswer = (ref: string) => ({ uploadRef: ref, publishRequestedAt: new Date(Date.now() - 60_000), attempts: 1, errorCode: "NETWORK" });

describe("Facebook repeat refusal (code 506)", () => {
  test("the lookup finds this post: it is published with it", async () => {
    g.__tbPub = new FacebookPublisher();
    const { userId, acc } = await account("facebook");
    const t = await target(userId, acc.id, "facebook", "Open Monday");
    mockFetch((k) => (k.method === "POST" ? fb506() : json({ data: [{ id: "pg_1", permalink_url: "https://www.facebook.com/pg_1", message: "Open Monday", created_time: new Date().toISOString() }] })));
    await runJob("SOCIAL_UPLOAD", job(t.id, "facebook"));
    await drain();
    expect(await fresh(t.id)).toMatchObject({ platformStatus: "published", platformPostId: "pg_1" });
  });
  for (const [name, taken] of [["finds nothing", false], ["finds only another destination's post", true]] as const)
    test(`the lookup ${name}: a clear failure that says to change the words`, async () => {
      g.__tbPub = new FacebookPublisher();
      const { userId, acc } = await account("facebook");
      if (taken) await target(userId, acc.id, "facebook", "Open Monday", { platformStatus: "published", platformPostId: `pg_taken_${n}` });
      const t = await target(userId, acc.id, "facebook", "Open Monday");
      let posts = 0;
      mockFetch((k) => {
        if (k.method === "POST") return posts++, fb506();
        return json({ data: taken ? [{ id: `pg_taken_${n}`, message: "Open Monday", created_time: new Date().toISOString() }] : [] });
      });
      await runJob("SOCIAL_UPLOAD", job(t.id, "facebook"));
      await drain();
      const row = await fresh(t.id);
      expect([row.platformStatus, row.errorCode, row.platformPostId]).toEqual(["failed", "DUPLICATE", null]);
      expect(row.errorMessage).toStartWith("Facebook turned this down because the Page's last post has the same words, and it won't take the same words twice in a row. Change the text, then send it again.");
      expect(posts).toBe(1);
    });
});

describe("a lookup by words never takes another destination's post", () => {
  test("Facebook: two posts with the same words, the second loses its answer", async () => {
    g.__tbPub = new FacebookPublisher();
    const { userId, acc } = await account("facebook");
    const first = await target(userId, acc.id, "facebook", "Same words", { platformStatus: "published", platformPostId: "pg_first", publishedAt: new Date() });
    const second = await target(userId, acc.id, "facebook", "Same words", lostAnswer("fbtext:abc"));
    let posts = 0;
    mockFetch((k) => (k.method === "POST" ? (posts++, json({ id: "pg_again" })) : json({ data: [{ id: "pg_first", message: "Same words", created_time: new Date().toISOString() }] })));
    await runJob("SOCIAL_UPLOAD", job(second.id, "facebook"));
    await drain();
    const row = await fresh(second.id);
    expect(row.platformPostId).not.toBe("pg_first");
    expect([row.platformStatus, row.errorMessage]).toEqual(["failed", "Facebook didn't confirm the post. Check your Page before you send it again."]);
    expect(posts).toBe(0);
    expect((await fresh(first.id)).platformPostId).toBe("pg_first");
  });

  test("X: the same, and X's repeat refusal is not settled with the first one's id either", async () => {
    g.__tbPub = new XPublisher();
    const { userId, acc } = await account("x");
    await target(userId, acc.id, "x", "Same words", { platformStatus: "published", platformPostId: "tw_first", publishedAt: new Date() });
    const second = await target(userId, acc.id, "x", "Same words", lostAnswer("xtext:abc"));
    mockFetch((k) =>
      k.method === "POST"
        ? json({ detail: "You are not allowed to create a Tweet with duplicate content.", status: 403 }, 403)
        : json({ data: [{ id: "tw_first", text: "Same words", created_at: new Date().toISOString() }] }),
    );
    await runJob("SOCIAL_UPLOAD", job(second.id, "x"));
    await drain();
    const row = await fresh(second.id);
    expect([row.platformStatus, row.errorCode, row.platformPostId]).toEqual(["failed", "DUPLICATE", null]);
  });

  test("X status check: a hit another destination holds is 'check your profile', not published", async () => {
    g.__tbPub = new XPublisher();
    const { userId, acc } = await account("x");
    await target(userId, acc.id, "x", "Same words", { platformStatus: "published", platformPostId: "tw_one", publishedAt: new Date() });
    const second = await target(userId, acc.id, "x", "Same words", { ...lostAnswer("xtext:abc"), platformStatus: "processing" });
    mockFetch(() => json({ data: [{ id: "tw_one", text: "Same words", created_at: new Date().toISOString() }] }));
    await runJob("SOCIAL_STATUS_CHECK", { ...job(second.id, "x"), poll: 0 });
    const row = await fresh(second.id);
    expect([row.platformStatus, row.platformPostId, row.errorMessage]).toEqual(["failed", null, "X didn't confirm the post. Check your profile before you send it again."]);
  });
});

describe("Facebook lookup without pages_read_engagement", () => {
  for (const [status, code] of [[400, 283], [403, 200]] as const)
    test(`HTTP ${status} code ${code}: 'check your Page', and the account stays connected`, async () => {
      g.__tbPub = new FacebookPublisher();
      const { userId, acc } = await account("facebook");
      const t = await target(userId, acc.id, "facebook", "Lost words", lostAnswer("fbtext:abc"));
      let posts = 0;
      mockFetch((k) => {
        if (k.method === "POST") return posts++, json({ id: "x" });
        return json({ error: { message: "(#283) Requires pages_read_engagement permission", type: "OAuthException", code, fbtrace_id: "x" } }, status);
      });
      await runJob("SOCIAL_UPLOAD", job(t.id, "facebook"));
      await drain();
      const row = await fresh(t.id);
      expect([row.platformStatus, row.errorCode, row.errorMessage]).toEqual(["failed", "UNKNOWN", "Facebook didn't confirm the post. Check your Page before you send it again."]);
      expect(posts).toBe(0);
      expect((await db.socialAccount.findUniqueOrThrow({ where: { id: acc.id } })).status).toBe("connected");
    });
});

describe("LinkedIn repeat refusal (422)", () => {
  test("fails as a repeat with what to do, and is sent once", async () => {
    g.__tbPub = new LinkedInPublisher();
    const { userId, acc } = await account("linkedin");
    const t = await target(userId, acc.id, "linkedin", "Hiring now");
    let posts = 0;
    mockFetch(() => (posts++, json({ message: "Content is a duplicate of urn:li:share:7000", status: 422 }, 422)));
    await runJob("SOCIAL_UPLOAD", job(t.id, "linkedin"));
    await drain();
    const row = await fresh(t.id);
    expect([row.platformStatus, row.errorCode]).toEqual(["failed", "DUPLICATE"]);
    expect(row.errorMessage).toStartWith("LinkedIn turned this down because a post with the same words went out in the last few minutes. Check your profile. To post it anyway, change the words or wait 10 minutes, then send it again.");
    expect(posts).toBe(1);
  });
});

describe("a rescheduled post starts clean", () => {
  test("Monday's failed run, Tuesday's same words by hand: the new run never takes Tuesday's post", async () => {
    g.__tbPub = new XPublisher();
    const { userId, acc } = await account("x");
    const monday = new Date(Date.now() - 26 * 3600_000);
    const post = await db.post.create({ data: { userId, format: "text", title: "Sale today", status: "failed" } });
    const t = await db.postTarget.create({
      data: { postId: post.id, platform: "x", socialAccountId: acc.id, caption: "Sale today", platformStatus: "failed", errorCode: "UNKNOWN", errorMessage: "X didn't confirm the post.", attempts: 2, uploadRef: "xtext:0123456789abcdef", publishRequestedAt: monday },
    });
    await services.launchPost(userId, post.id, "schedule", new Date(Date.now() + 2 * 3600_000), "smooth");
    expect(await fresh(t.id)).toMatchObject({ platformStatus: "pending", attempts: 0, uploadRef: null, publishRequestedAt: null, errorCode: null });
    jobs = [];
    const tuesday = new Date(Date.now() - 2 * 3600_000).toISOString();
    let tweets = 0;
    let lookups = 0;
    mockFetch((k) => {
      if (k.method === "POST") return tweets++, json({ data: { id: "tw_new" } });
      lookups++;
      return json({ data: [{ id: "tw_tuesday", text: "Sale today", created_at: tuesday }] });
    });
    await runJob("SOCIAL_UPLOAD", job(t.id, "x"));
    await drain();
    expect(await fresh(t.id)).toMatchObject({ platformStatus: "published", platformPostId: "tw_new" });
    expect([tweets, lookups]).toEqual([1, 0]);
  });
});

describe("a video post whose clip is gone", () => {
  test("fails clearly even when it has slides", async () => {
    const spy = { platform: "instagram", seen: 0 } as unknown as SocialPublisher & { seen: number };
    Object.assign(spy, {
      upload: async () => (spy.seen++, "up"),
      publish: async (): Promise<RemoteState> => ({ state: "published", platformPostId: "p" }),
      validateMedia: () => [],
      refreshToken: async () => ({ accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) }),
    });
    g.__tbPub = spy;
    const { userId, acc } = await account("instagram");
    const m = await db.media.create({ data: { userId, originalFilename: "a.jpg", storageKey: `tf/${Date.now()}-a.jpg`, mimeType: "image/jpeg", size: 1000, width: 1080, height: 1350, status: "ready" } });
    const t = await target(userId, acc.id, "instagram", "cap", {}, "video");
    await db.postMedia.create({ data: { postId: t.postId, mediaId: m.id, position: 0 } });
    await runJob("SOCIAL_UPLOAD", job(t.id, "instagram"));
    const row = await fresh(t.id);
    expect([row.platformStatus, row.errorCode]).toEqual(["failed", "MEDIA_REJECTED"]);
    expect(spy.seen).toBe(0);
  });
});
