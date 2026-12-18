import { NextRequest } from "next/server";

/**
 * R1520: request bodies are read no further than a cap. A body with a Content-Length is bounded by it (Node reads
 * no more than it says), so only that number is checked. A chunked body has no length up front, so it is counted as
 * it streams, and reading stops past the cap: an unauthenticated 100 MB POST can no longer fill the server's memory.
 */
export const DEFAULT_MAX_BODY = 4 * 1024 * 1024;

const hasBody = (method: string) => !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
const declared = (req: Request) => {
  const v = req.headers.get("content-length");
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** The body as text, or null when it is longer than `max` (also when the read fails). */
export async function readTextCapped(req: Request, max: number): Promise<string | null> {
  const n = declared(req);
  if (n !== null && n > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * For route(): `too` when the declared length is over the cap; otherwise the request to hand the handler. A chunked
 * body gets a counting stream; `over()` says afterwards whether reading stopped at the cap.
 */
export function capRequest(req: NextRequest, max: number): { too: true } | { too: false; req: NextRequest; over: () => boolean } {
  if (!Number.isFinite(max) || !req.body || !hasBody(req.method)) return { too: false, req, over: () => false };
  const n = declared(req);
  if (n !== null) return n > max ? { too: true } : { too: false, req, over: () => false };
  let size = 0;
  let hit = false;
  const counted = req.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        size += chunk.byteLength;
        if (size > max) {
          hit = true;
          ctl.error(new Error("Request body too large"));
          return;
        }
        ctl.enqueue(chunk);
      },
    }),
  );
  const init = { method: req.method, headers: req.headers, body: counted, duplex: "half", signal: req.signal ?? undefined } as unknown as ConstructorParameters<typeof NextRequest>[1];
  return { too: false, req: new NextRequest(req.url, init), over: () => hit };
}
