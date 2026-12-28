/**
 * R1480 (simulated 100-user test): the Android gallery opens for a video pick, big files get a quiet note instead of a
 * silent wait, captions keep the creator's language, and a new creator can paste a few captions so voice memory
 * works before two posts have gone out.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { acceptAttr, formatProblem } from "../lib/client/upload";
import { bigFileNote } from "../components/create/UploadCard";
import { languageHint, videoPrompt } from "../lib/ai/video-caption";
import { PASTE_MAX, pastedSamples, voicePrompt } from "../lib/ai/voice-core";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string | { name: string; value: string }, v?: string) => void (typeof k === "object" ? jar.set(k.name, k.value) : jar.set(k, v ?? "")),
  delete: (k: string | { name: string }) => jar.delete(typeof k === "object" ? k.name : k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const MB = 1048576;

describe("video picker accept list", () => {
  test("asks for any video so Android opens the gallery, and keeps the real formats", () => {
    const fallback = acceptAttr(null).split(",");
    expect(fallback[0]).toBe("video/*");
    expect(fallback).toEqual(["video/*", "video/mp4", "video/quicktime", ".mp4", ".mov"]);
    const server = acceptAttr({ direct: true, maxBytes: 1, formats: { extensions: [".mp4", ".webm"], mimeTypes: ["video/*", "video/mp4", "video/webm"], label: "MP4 or WEBM" } }).split(",");
    expect(server.filter((x) => x === "video/*")).toHaveLength(1);
    expect(server).toContain(".webm");
  });
  test("a picked file outside the list is still turned away in plain words", () => {
    expect(formatProblem({ name: "clip.mkv", type: "video/x-matroska" }, null)).toBe("That one isn't a video we can use yet. Try an MP4 or MOV.");
    expect(formatProblem({ name: "clip.webm", type: "video/webm" }, null)).not.toBeNull();
    expect(formatProblem({ name: "clip.MOV", type: "" }, null)).toBeNull();
    expect(formatProblem({ name: "clip", type: "video/mp4" }, null)).toBeNull();
  });
});

describe("big file notes", () => {
  const FAST = "Big file. It will upload, but a 1080p export uploads faster.";
  const WAIT = "Big files take a minute here. Keep this tab open.";
  test("over 100 MB while bytes move, a note and never a block", () => {
    for (const stage of ["preparing", "uploading", "reconnecting", "offline", "paused"] as const) expect(bigFileNote(150 * MB, stage)).toBe(FAST);
    expect(bigFileNote(100 * MB, "uploading")).toBeNull();
    expect(bigFileNote(50 * MB, "uploading")).toBeNull();
    expect(bigFileNote(null, "uploading")).toBeNull();
  });
  test("over 200 MB while the file is put together, the wait is explained", () => {
    expect(bigFileNote(300 * MB, "finalizing")).toBe(WAIT);
    expect(bigFileNote(300 * MB, "processing")).toBe(WAIT);
    expect(bigFileNote(150 * MB, "processing")).toBeNull();
    expect(bigFileNote(200 * MB, "finalizing")).toBeNull();
  });
  test("nothing once it is done, failed or not started", () => {
    for (const stage of ["done", "failed", "idle"] as const) expect(bigFileNote(900 * MB, stage)).toBeNull();
  });
  test("the card renders the note and keeps one 'keep this tab open' line while stitching", () => {
    const src = readFileSync("components/create/UploadCard.tsx", "utf8");
    expect(src).toContain('data-testid="upload-big-note"');
    expect(src).toContain("busy && !(bigNote && stitching)");
  });
});

describe("caption language", () => {
  test("video and photo prompts keep the creator's language and script", () => {
    for (const f of ["lib/ai/video-caption.ts", "lib/ai/photo-caption.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src).toContain("Hindi and English mixed in Latin letters stays that way. Never translate it to English unless asked.");
      expect(src).not.toMatch(/[\u2014\u2013]/);
    }
  });
  test("the transcript's language is passed as a hint, English and bad tags add nothing", () => {
    expect(languageHint("ta")).toContain("Tamil");
    // R1607b: Hindi asks for Devanagari, as the verdict checks; romanised Hindi is its own key ("hi-Latn").
    expect(languageHint("hi", "yaar ye dekho")).toContain("in Hindi script");
    for (const c of ["en", "en-IN", "auto", "", null, undefined, "<b>"]) expect(languageHint(c)).toBe("");
    expect(videoPrompt(4, "Naan inniki oru vlog pannren", 30, "ta")).toContain("The speaker talks in Tamil");
    // R1607: the creator's pick (or a sure detection) holds without a transcript too, in the language's own script.
    expect(videoPrompt(4, null, 30, "ta")).toContain("write the caption in Tamil, in Tamil script");
    expect(videoPrompt(4, "hello there", 30)).not.toContain("The speaker talks");
  });
  test("the route takes the hint and ignores a bad one", () => {
    const src = readFileSync("app/api/ai/video-caption/route.ts", "utf8");
    expect(src).toContain("language && LANG_RE.test(language) ? language : null");
  });
});

describe("pasted captions (pure)", () => {
  test("trimmed, deduped, short ones dropped, at most three, each capped", () => {
    const a = "  Morning chai, then straight to the edit desk.  ";
    const out = pastedSamples([a, a.toUpperCase(), "too short", "Second one: three tips for faster reels.", "Third caption that is long enough to keep.", "Fourth caption that would be one too many."]);
    expect(out).toEqual(["Morning chai, then straight to the edit desk.", "Second one: three tips for faster reels.", "Third caption that is long enough to keep."]);
    expect(out.length).toBeLessThanOrEqual(PASTE_MAX);
    expect(pastedSamples(["x".repeat(5000)])[0].length).toBe(600);
    expect(pastedSamples(["", "   "])).toEqual([]);
  });
  test("the style note no longer says the captions were published", () => {
    expect(voicePrompt(["first caption that is long enough", "second caption that is long enough"])).toContain("from captions they wrote");
  });
});

// ------------------------------------------------------------------ database

let db: typeof import("../lib/db").db;
let auth: typeof import("../lib/auth");
let voice: typeof import("../lib/ai/voice");
let voiceRoute: typeof import("../app/api/ai/voice/route");
let perkPlan: { id: string };
let noPerkPlan: { id: string };
let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const caps = ["Morning chai, then straight to the edit desk.", "Three things I learned editing 40 reels this month."];

async function onPlan(planId: string) {
  const u = await db.user.create({ data: { name: `V ${tag()}`, email: `v1480-${tag()}@test.dev`, passwordHash: "x" } });
  await db.subscription.create({ data: { userId: u.id, planId, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000), autoRenew: false } });
  return u;
}
const H = { cookie: "studio_session=test", origin: "http://localhost", host: "localhost", "content-type": "application/json" };
async function put(body: unknown) {
  const r = await voiceRoute.PUT(new NextRequest("http://localhost/api/ai/voice", { method: "PUT", headers: H, body: JSON.stringify(body) }), { params: {} } as never);
  return { status: r.status, body: await r.json() };
}
async function signIn(u: { id: string }) {
  jar.clear();
  await auth.createSession(u.id, { silent: true });
}

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  auth = await import("../lib/auth");
  voice = await import("../lib/ai/voice");
  voiceRoute = await import("../app/api/ai/voice/route");
  await (await import("../lib/billing/plans")).ensurePlans();
  perkPlan = await db.plan.create({ data: { slug: `t1480-open-${tag()}`, name: "Test Open", priceMinor: 100, state: "hidden" } });
  noPerkPlan = await db.plan.create({ data: { slug: `t1480-x-${tag()}`, name: "Test Plain", priceMinor: 100, state: "hidden", perks: '["weekly-digest"]' } });
});

describe("pasting captions into voice memory", () => {
  test("two pasted captions make voiceFor work right away, in the same list", async () => {
    const u = await onPlan(perkPlan.id);
    expect(await voice.voiceFor(u.id)).toBe("");
    await voice.pasteVoice(u.id, caps);
    expect((await voice.getVoice(u.id)).samples).toEqual(caps);
    expect(await voice.voiceFor(u.id)).toContain(caps[1]);
    expect(await voice.voiceStatus(u.id)).toMatchObject({ perk: true, on: true, samples: 2, ready: true, preview: caps });
    // published captions still join the same list
    await voice.recordVoice(u.id, ["A launch caption that went out after the paste."]);
    expect((await voice.getVoice(u.id)).samples).toHaveLength(3);
  });
  test("the same paste twice changes nothing", async () => {
    const u = await onPlan(perkPlan.id);
    await voice.pasteVoice(u.id, caps);
    const first = await voice.getVoice(u.id);
    await voice.pasteVoice(u.id, [...caps].reverse().map((c) => ` ${c} `));
    const again = await voice.getVoice(u.id);
    expect(again.updatedAt).toBe(first.updatedAt);
    expect(again.samples).toEqual(first.samples);
  });
  test("a paste turns voice memory back on", async () => {
    const u = await onPlan(perkPlan.id);
    await voice.setVoiceOn(u.id, false);
    await voice.pasteVoice(u.id, caps);
    expect(await voice.voiceStatus(u.id)).toMatchObject({ on: true, samples: 2 });
  });
  test("refused without the perk and when every caption is too short", async () => {
    const no = await onPlan(noPerkPlan.id);
    const e1 = await voice.pasteVoice(no.id, caps).then(() => null, (e) => e as { status?: number; message: string });
    expect(e1?.status).toBeGreaterThanOrEqual(400);
    expect(e1?.message).toContain("Voice memory");
    expect((await voice.getVoice(no.id)).samples).toEqual([]);
    const u = await onPlan(perkPlan.id);
    const e2 = await voice.pasteVoice(u.id, ["short", "  "]).then(() => null, (e) => e as { status?: number; message: string });
    expect(e2).toMatchObject({ status: 400, message: "Each caption needs at least 20 characters." });
  });
  test("PUT /api/ai/voice saves for the signed-in owner and validates the body", async () => {
    const u = await onPlan(perkPlan.id);
    const other = await onPlan(perkPlan.id);
    await signIn(u);
    const ok = await put({ samples: caps });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ on: true, samples: 2, ready: true });
    expect((await voice.getVoice(other.id)).samples).toEqual([]);
    expect((await put({ samples: [...caps, "one more caption long enough", "and a fourth caption here"] })).status).toBe(400);
    expect((await put({ samples: ["x".repeat(2201)] })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    const off = await put({ on: false });
    expect(off.body).toMatchObject({ on: false, samples: 0 });
  });
});
