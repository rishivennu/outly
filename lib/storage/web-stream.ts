import type { Readable } from "node:stream";

/**
 * R1598: a Node stream as a web ReadableStream for a Response body. Readable.toWeb pushes every "data" chunk into the
 * controller, so a chunk that lands after the browser hung up throws "Controller is already closed" outside any
 * handler (seen in prod on a video download). This one only enqueues when the reader pulls, and a cancel destroys the
 * source so it stops reading from storage.
 */
export function toWebStream(src: Readable): ReadableStream<Uint8Array> {
  const it = src[Symbol.asyncIterator]();
  let over = false;
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { value, done } = await it.next();
        if (over) return;
        if (done) {
          over = true;
          c.close();
        } else c.enqueue(typeof value === "string" ? new TextEncoder().encode(value) : (value as Uint8Array));
      } catch (e) {
        if (over) return;
        over = true;
        c.error(e);
      }
    },
    cancel() {
      over = true;
      src.destroy();
    },
  });
}
