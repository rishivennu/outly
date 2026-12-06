import "server-only";
import { headers } from "next/headers";
import { env } from "../env";
import { HttpError, json } from "../http";
import { storage } from "../storage";
import { NATIVE_CLIENT_HEADER, parseNativeClient } from "../native-client";
import { coverPreviewBase, isPublicPath, mediaPreviewBase, previewKey, previewPath, reviewPreviewBase, type PreviewPart, type Previewable } from "./preview-core";

/**
 * R1387: how a stored file reaches a screen. The web gets a stable same-origin path; every load of it checks the
 * session and the file's owner again and redirects to a signed link that lives PREVIEW_TTL_S (app/api/media/[id]/
 * preview). Pages therefore hold no token, and losing access takes effect on the next load. Publishing hands the
 * platforms its own longer link (lib/queue/handlers.ts PUBLISH_URL_TTL_S); downloads stream (clipper download).
 */
export const PREVIEW_TTL_S = env.MEDIA_PREVIEW_TTL_SEC;
/** The Outlly app's video player sends no cookie, so the app still gets direct signed links (for now). */
export const NATIVE_TTL_S = env.MEDIA_NATIVE_URL_TTL_SEC;

/**
 * `signed`: a direct link (the Clipper refreshes its own and draws them on a canvas). `review`: the external reviewer's
 * token. `app`: decided by the caller when the links are built outside the request (cached summaries refresh later).
 */
export type PreviewOpts = { signed?: boolean; review?: string; app?: boolean };

export async function fromApp(): Promise<boolean> {
  try {
    return !!parseNativeClient((await headers()).get(NATIVE_CLIENT_HEADER));
  } catch {
    return false; // outside a request (jobs, tests)
  }
}

/** A missing or unreachable object shows a placeholder, not a crash. Logs the key, never the link. */
export async function signedOrNull(key: string, ttlSec: number) {
  try {
    return await storage.signedUrl(key, ttlSec);
  } catch (e) {
    console.warn(`[media] no signed URL for ${key}: ${(e as Error).message}`);
    return null;
  }
}

async function linkFor(key: string | null, base: string, part: PreviewPart, opts: PreviewOpts) {
  if (!key) return null;
  if (isPublicPath(key)) return key;
  const app = opts.app ?? (await fromApp());
  if (app || opts.signed) return signedOrNull(key, app ? NATIVE_TTL_S : PREVIEW_TTL_S);
  return previewPath(base, part, key);
}

export function previewUrl(m: Previewable, part: PreviewPart, opts: PreviewOpts = {}) {
  return linkFor(previewKey(m, part), opts.review ? reviewPreviewBase(opts.review) : mediaPreviewBase(m.id), part, opts);
}

export function coverPreviewUrl(postId: string, coverKey: string | null, opts: PreviewOpts = {}) {
  return linkFor(coverKey, coverPreviewBase(postId), "file", opts);
}

const PRIVATE = { "cache-control": "private, no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };

/**
 * The gateway's answer once the caller has checked who may see `key`: a redirect to a fresh signed link, or with
 * ?as=json the link itself (canvas readers, lib/client/media-src.ts directSrc).
 */
export async function previewResponse(req: Request, key: string | null): Promise<Response> {
  if (!key) throw new HttpError(404, "That file isn't available.", "NOT_FOUND");
  const url = isPublicPath(key) ? key : await storage.signedUrl(key, PREVIEW_TTL_S).catch(() => null);
  if (!url) throw new HttpError(404, "That file isn't available.", "NOT_FOUND");
  if (new URL(req.url).searchParams.get("as") === "json") return json({ url }, { headers: PRIVATE });
  return new Response(null, { status: 302, headers: { location: url, ...PRIVATE } });
}
