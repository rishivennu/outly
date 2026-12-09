import "server-only";
import { HttpError } from "./http";
import { MAX_BODY_BYTES } from "./mcp/protocol";

/**
 * R1424: the JSON body of a public API call, read no further than 256 KB (the same cap as /api/v1/mcp). Call it inside
 * the apiRoute handler, so the key, the rate limit and the plan are checked before a byte is read. A body that says up
 * front it is too long is refused unread; one that lies about its length is dropped at the cap.
 */
export async function readApiBody(req: Request, max = MAX_BODY_BYTES): Promise<string> {
  const tooLarge = () => new HttpError(413, `The request body is over ${max / 1024} KB. Send a smaller JSON body.`);
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw tooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
