import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { ownedMedia } from "@/lib/services";
import { LANG_RE } from "@/lib/captions/languages";
import { creatorDetection, heardFor, mainLanguage, parseDetection, type Detection } from "@/lib/captions/multilingual-core";
import { knownLanguage, languageEntry, PROBE_MAX_S, probeLanguage, saveLanguage } from "@/lib/captions/multilingual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** 45 s of 16 kHz mono 16-bit WAV is about 1.4 MB. */
const MAX = 2 * 1024 * 1024;

const lookup = z.object({
  mediaId: z.string().min(1).max(40),
  /** The creator's correction: saved as certain. */
  pick: z.string().max(20).regex(LANG_RE, "Pick the language from the list.").optional(),
  /** What this tab already heard (a probe sent before the upload had an id), kept for every other surface. */
  detection: z.record(z.string(), z.unknown()).optional(),
  heard: z.string().max(4000).optional(),
});

/**
 * R1600: a video's spoken language. POST audio/wav (?mediaId=&duration=&auto=1): hears up to 45 s once and caches it
 * on the file. POST JSON {mediaId}: what is already known (cache or a clipper transcript), never a new read.
 * POST JSON {mediaId, pick}: the creator's correction. POST JSON {mediaId, detection, heard}: a probe heard before the
 * upload had an id, saved to the file. A probe is not a caption video and not an AI request.
 */
export const POST = route(
  async (req, { user }) => {
    const type = req.headers.get("content-type") ?? "";
    if (type.startsWith("application/json")) {
      const { mediaId, pick, detection, heard } = lookup.parse(await req.json());
      const media = await ownedMedia(user.id, mediaId);
      const was = languageEntry(media.analysis);
      if (pick) {
        const saved = await saveLanguage(user.id, mediaId, creatorDetection(pick, was?.det), was?.heard ?? "", true);
        return json({ detection: saved?.det ?? null, heard: saved?.heard ?? "" });
      }
      const det = parseDetection(detection);
      // A creator's correction is never replaced by a guess.
      if (det && det.origin !== "creator" && !was?.corrected) {
        const saved = await saveLanguage(user.id, mediaId, det, heard ?? was?.heard ?? "");
        return json({ detection: saved?.det ?? null, heard: saved?.heard ?? "" });
      }
      const known = was ?? (await knownLanguage(user.id, mediaId));
      return json({ detection: known?.det ?? null, heard: known?.heard ?? "", ...(known?.stale ? { stale: true } : {}) });
    }
    if (!type.startsWith("audio/wav")) throw new HttpError(415, "Send the audio as WAV.", "BAD_TYPE");
    const q = req.nextUrl.searchParams;
    const auto = q.get("auto") === "1";
    const mediaId = (q.get("mediaId") ?? "").slice(0, 40);
    let stale: { det: Detection; corrected: boolean } | null = null;
    if (mediaId) {
      const media = await ownedMedia(user.id, mediaId);
      const known = languageEntry(media.analysis) ?? (await knownLanguage(user.id, mediaId));
      // R1607b: saved words that were a translation: the file is heard again, once, keeping a creator's own pick.
      if (known?.stale) stale = { det: known.det, corrected: !!known.corrected || known.det.origin === "creator" };
      else if (known) return json({ detection: known.det, heard: known.heard, cached: true });
    }
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX) throw new HttpError(413, "Send at most 45 seconds of audio.", "TOO_LARGE");
    if (buf.byteLength < 44) throw new HttpError(400, "That audio is empty.", "EMPTY");
    const duration = Math.max(0.1, Math.min(PROBE_MAX_S, Number(q.get("duration")) || PROBE_MAX_S));
    try {
      const out = await probeLanguage(realUserId(user), buf, duration, { signal: req.signal });
      if (stale?.corrected) {
        const heard = heardFor(mainLanguage(stale.det), out.heard);
        await saveLanguage(user.id, mediaId, stale.det, heard, true, true);
        return json({ detection: stale.det, heard });
      }
      if (mediaId) await saveLanguage(user.id, mediaId, out.det, out.heard, false, !!stale);
      return json({ detection: out.det, heard: out.heard });
    } catch (e) {
      if (req.signal.aborted) throw e;
      // A stale entry whose re-hearing failed still knows the language; only its words are gone.
      if (stale) return json({ detection: stale.det, heard: "", cached: true });
      // The creator picks the language themselves: a probe never stands in the way of the caption.
      if (auto) return json({ skipped: e instanceof HttpError ? (e.code ?? "limit") : "busy" });
      if (e instanceof HttpError) throw e;
      throw new HttpError(503, "We couldn't hear the language just now. Pick it yourself, or try again.", "AI_BUSY");
    }
  },
  { limit: [10, 60_000], maxBody: MAX },
);
