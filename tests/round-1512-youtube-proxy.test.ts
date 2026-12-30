/**
 * R1512: YouTube refuses the server's own address, so link fetches go through a residential proxy billed per GB.
 * These pin the sticky-session fill-in, the log scrub, the refusal test that moves a fetch to a fresh exit address,
 * the proxy's own errors, the Free cap, the off switch and the one log line per fetch the bill is read from.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  FETCH_FAILED,
  INFO_WORDS,
  PROXY_WORDS,
  REFUSED_WORDS,
  YT_DAILY_MAX,
  YT_FREE_RUNS,
  YT_FREE_DAYS,
  YT_FREE_LINKS,
  YT_MAX_HEIGHT,
  YT_PROXY_ROUNDS,
  fetchProblem,
  freeLinksLine,
  hideProxy,
  proxyRotates,
  proxySession,
  proxyUrl,
  refusedHere,
} from "../lib/clipper/youtube-core";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const T = "http://login42__cr.sg;sessid.{session}:s3cretPass@gw.proxy.example:823";

describe("the proxy URL", () => {
  test("{session} is filled in everywhere, and an unset proxy is a direct fetch", () => {
    expect(proxyUrl(T, "abc1a1r0")).toBe("http://login42__cr.sg;sessid.abc1a1r0:s3cretPass@gw.proxy.example:823");
    expect(proxyUrl("http://u-{session}:p-{session}@h:1", "z9")).toBe("http://u-z9:p-z9@h:1");
    expect(proxyUrl("socks5://u:p@h:1080", "z9")).toBe("socks5://u:p@h:1080");
    expect(proxyUrl("", "z9")).toBeNull();
    expect(proxyUrl("   ", "z9")).toBeNull();
    expect(proxyUrl(undefined, "z9")).toBeNull();
  });
  test("only a URL that names a session can move to a fresh address", () => {
    expect(proxyRotates(T)).toBe(true);
    expect(proxyRotates("http://u:p@h:1")).toBe(false);
    expect(proxyRotates("")).toBe(false);
    expect(proxyRotates(undefined)).toBe(false);
  });
  test("a session name is letters and digits, and differs by attempt and round", () => {
    const a = proxySession("cjobtest0000fakeid00000001", 1, 0);
    expect(a).toMatch(/^[a-z0-9]+$/);
    expect(a.length).toBeLessThanOrEqual(24);
    expect(proxySession("cjobtest0000fakeid00000001", 1, 1)).not.toBe(a);
    expect(proxySession("cjobtest0000fakeid00000001", 2, 0)).not.toBe(a);
    expect(proxySession("cjobtest0000fakeid00000001", 1, 0)).toBe(a);
    expect(proxySession("--", 0, 0)).toMatch(/^job/);
    expect(proxySession("ab;c.d", -1, Number.NaN)).toMatch(/^[a-z0-9]+$/);
  });
});

describe("the log scrub", () => {
  test("the proxy's address and login never reach a log line", () => {
    const used = proxyUrl(T, "xyz1a1r0")!;
    const line = `ERROR: Unable to download webpage: ('Unable to connect to proxy', ProxyError(${used})) login42 s3cretPass gw.proxy.example:823 login42%3B`;
    const out = hideProxy(line, T);
    expect(out).not.toContain("s3cretPass");
    expect(out).not.toContain("gw.proxy.example");
    expect(out).not.toContain("login42__cr.sg");
    expect(out).toContain("[proxy]");
    expect(out).toContain("Unable to connect to proxy");
  });
  test("a percent-encoded password is hidden in both forms", () => {
    const t = "http://user{session}:p%40ss%3Bword@h.example:9";
    const out = hideProxy("p@ss;word and p%40ss%3Bword", t);
    expect(out).not.toContain("p@ss;word");
    expect(out).not.toContain("p%40ss%3Bword");
  });
  test("a short password is hidden too", () => {
    const out = hideProxy("login failed for user9 with pw Zq1 at gw.example", "http://user9{session}:Zq1@gw.example:823");
    expect(out).not.toContain("Zq1");
    expect(out).not.toContain("gw.example");
  });
  test("no proxy: the text is unchanged", () => {
    expect(hideProxy("ERROR: x", "")).toBe("ERROR: x");
    expect(hideProxy("ERROR: x", undefined)).toBe("ERROR: x");
  });
});

describe("refusals and the proxy's own errors", () => {
  test("a bot check, a rate limit or a link tied to another address moves to a fresh address", () => {
    expect(refusedHere("ERROR: [youtube] x: Sign in to confirm you're not a bot.")).toBe(true);
    expect(refusedHere("ERROR: unable to download video data: HTTP Error 429: Too Many Requests")).toBe(true);
    expect(refusedHere("ERROR: unable to download video data: HTTP Error 403: Forbidden")).toBe(true);
    expect(refusedHere("ERROR: [youtube] x: Private video. Sign in if you've been granted access")).toBe(false);
    expect(refusedHere("ERROR: [youtube] x: Video unavailable")).toBe(false);
    expect(refusedHere("ERROR: Unable to download webpage: Tunnel connection failed: 407 Proxy Authentication Required")).toBe(false);
  });
  test("review 1: WARNING lines never move a fetch (a private video with a PO token warning stays private)", () => {
    const s = "WARNING: [youtube] x: PO Token is required for some formats\nWARNING: [youtube] HTTP Error 403: Forbidden on one format\nERROR: [youtube] x: Private video. Sign in if you've been granted access";
    expect(refusedHere(s)).toBe(false);
    expect(fetchProblem(s)).toBe(INFO_WORDS.private);
    expect(refusedHere("WARNING: [youtube] HTTP Error 429")).toBe(false);
  });
  test("review 2: a proxy that refuses the tunnel with 403 is the proxy, not YouTube", () => {
    const s = "ERROR: Unable to download API page: ('Unable to connect to proxy', OSError('Tunnel connection failed: 403 Forbidden'))";
    expect(refusedHere(s)).toBe(false);
    expect(fetchProblem(s)).toBe(PROXY_WORDS);
  });
  test("review 3: the word proxy alone (an id, a title, the geo hint) is not a proxy failure", () => {
    expect(fetchProblem("ERROR: [youtube] proxyVid123: Video unavailable")).toContain("unavailable on YouTube");
    expect(fetchProblem("ERROR: [youtube] x: The uploader has not made this video available in your country. You might want to use a VPN or a proxy server (with --proxy)")).toContain("country our server is in");
    expect(fetchProblem("ERROR: [youtube] x: Unable to download API page: ('Unable to connect to proxy', NewConnectionError('x'))")).toBe(PROXY_WORDS);
    // curl_cffi's wording (yt-dlp's other request handler)
    expect(fetchProblem("ERROR: [youtube] x: Unable to download API page: Failed to perform, curl: (56) CONNECT tunnel failed, response 407")).toBe(PROXY_WORDS);
    expect(refusedHere("ERROR: [youtube] x: curl: (56) CONNECT tunnel failed, response 403")).toBe(false);
  });
  test("the proxy saying no is paused on our side, not YouTube refusing", () => {
    expect(fetchProblem("ERROR: Unable to download webpage: ('Unable to connect to proxy', OSError('Tunnel connection failed: 407 Proxy Authentication Required'))")).toBe(PROXY_WORDS);
    expect(fetchProblem("ERROR: Unable to download webpage: Tunnel connection failed: 402 Payment Required")).toBe(PROXY_WORDS);
    expect(fetchProblem("ERROR: [youtube] x: Sign in to confirm you're not a bot. Use --cookies")).toBe(REFUSED_WORDS);
    expect(fetchProblem("ERROR: [youtube] x: Private video. Sign in if you've been granted access")).toBe(INFO_WORDS.private);
    expect(fetchProblem("ERROR: something new")).toBe(FETCH_FAILED);
    expect(PROXY_WORDS).not.toMatch(/\u2014|proxy/i);
  });
  test("rounds are few, so a flagged pool cannot run up the bill", () => {
    expect(YT_PROXY_ROUNDS).toBeGreaterThanOrEqual(2);
    expect(YT_PROXY_ROUNDS).toBeLessThanOrEqual(3);
  });
});

describe("cost limits", () => {
  test("Free gets a small taste, paid plans keep the daily cap, the pick stays at 1080p", () => {
    expect(YT_FREE_LINKS).toBe(2);
    expect(YT_FREE_DAYS).toBe(30);
    expect(YT_FREE_RUNS).toBeGreaterThanOrEqual(YT_FREE_LINKS);
    expect(YT_DAILY_MAX).toBe(10);
    expect(YT_MAX_HEIGHT).toBe(1080);
    expect(freeLinksLine()).toContain("2 YouTube links every 30 days");
    expect(freeLinksLine()).not.toMatch(/\u2014/);
  });
  test("the Free cap: by plan, before the job is made and on every retry, our-side failures left out", () => {
    const s = read("lib/clipper/jobs.ts");
    const create = s.slice(s.indexOf("export async function createYouTubeJob"), s.indexOf("const found = await yt.oembed"));
    expect(create).toContain("await freeFetchGuard(ownerId, true);");
    const move = s.slice(s.indexOf("export async function moveJob"), s.indexOf("const now = new Date();", s.indexOf("export async function moveJob")));
    expect(move).toContain("await freeFetchGuard(ownerId, false);");
    const g = s.slice(s.indexOf("async function freeFetchGuard"), s.indexOf("async function freeFetchGuard") + 2000);
    expect(g).toContain('(await entitlements(ownerId)).planSlug !== "free"');
    expect(g).not.toContain("clipMinutes");
    expect(g).toContain('NOT: { status: "failed", error: { in: OUR_SIDE } }');
    expect(g).not.toMatch(/deletedAt/);
    expect(g).toContain('type: "fetch", at: { gte: since }');
    expect(g).toContain("runs - ours - requeued >= YT_FREE_RUNS");
    expect(g).toContain('type: "fetch_requeued"');
    expect(g).toContain(`'"reason":"no heartbeat"'`);
    expect(g).toContain("throw over(freeRunsLine())");
    expect(s).toContain("const OUR_SIDE = [PROXY_WORDS, FETCH_NO_WORKER, REFUSED_WORDS];");
    expect(g).toContain('new HttpError(402, line, "YT_FREE", { feature: "clips", upgrade: "/billing" })');
    expect(g).toContain("throw over(freeLinksLine())");
  });
});

describe("wiring", () => {
  const yt = read("lib/clipper/youtube.ts");
  test("CLIPPER_YOUTUBE=off turns fetching off before anything else", () => {
    const fn = yt.slice(yt.indexOf("export async function fetcher"), yt.indexOf("function jsRuntime"));
    expect(fn.indexOf('env.CLIPPER_YOUTUBE === "off"')).toBeGreaterThan(0);
    expect(fn.indexOf('env.CLIPPER_YOUTUBE === "off"')).toBeLessThan(fn.indexOf("hostMode()"));
    expect(read("lib/env.ts")).toMatch(/CLIPPER_YOUTUBE: z\.string\(\)\.optional\(\)\.default\(""\)\.transform\(\(s\) => s\.trim\(\)\.toLowerCase\(\)\)/);
  });
  test("review 9: the proxy reaches yt-dlp through its environment, never its argv; both runs of a round share a session", () => {
    expect(yt).not.toContain('"--proxy"');
    expect(yt).toContain('if (proxy) for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY", "all_proxy"]) e[k] = proxy;');
    expect(yt).toContain("env: childEnv(o.cwd, o.proxy ?? null)");
    expect(yt).toContain("const via = () => proxyUrl(env.YTDLP_PROXY, proxySession(j.id, attempt, round));");
    expect(yt.match(/proxy: via\(\)/g)?.length).toBe(2);
  });
  test("review 4 and 5: a refused or stalled run moves on inside one clock, and a changed format list is picked again", () => {
    expect(yt).toContain("const FETCH_BUDGET_MS = DOWNLOAD_TIMEOUT_MS;");
    expect(yt).toContain("await saveMeta(p);");
    expect(yt).toContain("if (!rotates || round + 1 >= YT_PROXY_ROUNDS || left() < ROUND_MIN_MS || !(stalled || refusedHere(stderr))) return false;");
    expect(yt).toContain("if (await nextRound(info.stderrTail, true)) continue;");
    expect(yt).toContain("while (!dl.aborted && dl.code !== 0 && (await nextRound(dl.stderrTail, dl.timedOut))) {");
    expect(yt).toContain("if (!pick.ids.every((id) => offered.has(id))) {");
    expect(yt).toContain("timeoutMs: Math.max(5_000, left()),");
    const drain = read("lib/clipper/youtube.ts");
    expect(drain).toContain("while (Date.now() + DOWNLOAD_TIMEOUT_MS + 2 * 60_000 < deadline) {");
  });
  test("failures are logged through the proxy scrub, and each fetch logs its size and route", () => {
    expect(yt).toContain("const detail = scrubTail(hideProxy(fail.detail, env.YTDLP_PROXY).slice(-1500));");
    expect(yt).toContain('await jobEvent(j.id, ownerId, "fetch_failed", { error: fail.reason, detail }, fail.reason);');
    expect(yt).toContain('via the proxy (${round + 1} ${round ? "addresses" : "address"})');
  });
});
