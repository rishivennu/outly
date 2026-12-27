import "server-only";
import type { NextRequest } from "next/server";
import { HttpError } from "../http";
import { fmtSize } from "./core";

/**
 * R1594 one file from an admin upload form (field "file"). The declared length is checked before the body is read,
 * the real size after; the type is judged later from the bytes themselves, never from the name or the browser.
 */
export async function readUpload(req: NextRequest, max: number, what: string): Promise<{ bytes: Uint8Array; name: string; type: string; form: FormData }> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > max + 64 * 1024) throw new HttpError(413, `That ${what} is over ${fmtSize(max)}.`, "TOO_LARGE");
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !file || typeof file === "string") throw new HttpError(400, `Choose a ${what} to upload.`, "NO_FILE");
  if (file.size > max) throw new HttpError(413, `That ${what} is over ${fmtSize(max)}.`, "TOO_LARGE");
  if (file.size === 0) throw new HttpError(400, `That ${what} is empty.`, "EMPTY");
  return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name || "", type: file.type || "", form };
}
