import { randomBytes } from "node:crypto";
import { PublisherError, type MediaContext } from "./types";

/**
 * R1506: how the platform uploads read a file. A 40 MB Short sent to YouTube in one PUT held the whole file in
 * memory several times over and the 512 MB server was killed mid-send (12-17); measured on Node, one PUT of a file
 * costs about five times its size at the peak. Uploads now go up a piece at a time, each piece streamed from storage
 * straight into its request (about flat at 60 to 80 MB whatever the file's size), and the one-shot sends stream the
 * whole file the same way: a LinkedIn PDF as its PUT body, Telegram's files inside a hand-written multipart form.
 */

/** YouTube's resumable upload takes pieces in multiples of 256 KiB; 8 MiB is 32 of them. */
export const PIECE = 8 * 1024 * 1024;

/**
 * Spread into a fetch's init: a body that streams from storage (fetch needs duplex "half" for a stream). redirect
 * "error" matters: with any other mode Node's fetch tees the body to keep a copy for a redirect it can never replay,
 * and the unread copy holds every byte sent (measured on Node 22: a 200 MB PUT cost 221 MB; with "error", 33 MB).
 */
export type StreamedBody = { body: BodyInit; duplex: "half"; redirect: "error"; signal?: AbortSignal };

/**
 * A deadline for sending `bytes`: a minute, plus a second for every 64 KB. The upload's heartbeat keeps the sweeper
 * away from a live upload, so a connection that hangs without erroring must end here instead (8 MiB: about 3 min).
 */
export const sendDeadline = (bytes: number) => AbortSignal.timeout(60_000 + Math.ceil(bytes / 65_536) * 1000);

/**
 * Chunks from `source` as a request body, read only when the request asks for more, so nothing runs ahead of a slow
 * upload. `source` is opened on the first pull, so a request that never connects never opens it. (The body must still
 * go with redirect "error": see StreamedBody.)
 */
export function pulled(source: () => Promise<AsyncIterable<Buffer | Uint8Array>> | AsyncIterable<Buffer | Uint8Array>): BodyInit {
  let it: AsyncIterator<Buffer | Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        it ??= (await source())[Symbol.asyncIterator]();
        const { value, done } = await it.next();
        if (done) c.close();
        else c.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      },
      async cancel() {
        await it?.return?.();
      },
    },
    { highWaterMark: 0 },
  ) as unknown as BodyInit;
}

export interface ByteSource {
  /** Bytes in the file. */
  size: number;
  /** Bytes [start, end) as a request body that streams from storage; set content-length to end - start. */
  body: (start: number, end: number) => Promise<StreamedBody>;
  /** Bytes [start, end) in memory: small pieces only (X's 4 MB segments go in a form). */
  read: (start: number, end: number) => Promise<Buffer>;
}

/** Ranged streams when storage offers them; otherwise (a test's media, say) the whole file once, cut up. */
export async function byteSource(media: MediaContext): Promise<ByteSource> {
  const open = media.openRange;
  if (open)
    return {
      size: media.size,
      body: async (start, end) => ({ body: pulled(async () => (await open(start, end)) as AsyncIterable<Buffer>), duplex: "half", redirect: "error", signal: sendDeadline(end - start) }),
      read: async (start, end) => collect(await open(start, end), end - start),
    };
  const all = await media.readAll();
  return {
    size: all.length,
    body: async (start, end) => ({ body: new Uint8Array(all.subarray(start, end)), duplex: "half", redirect: "error", signal: sendDeadline(end - start) }),
    read: async (start, end) => all.subarray(start, end),
  };
}

/** A ranged stream into one buffer of the length asked for. Short (or long) is a dropped line: retried, never sent cut. */
async function collect(stream: NodeJS.ReadableStream, want: number) {
  const out = Buffer.allocUnsafe(want);
  let at = 0;
  for await (const c of stream as AsyncIterable<Buffer>) {
    if (at + c.length > want) throw short(at + c.length, want);
    c.copy(out, at);
    at += c.length;
  }
  if (at !== want) throw short(at, want);
  return out;
}
const short = (got: number, want: number) => new PublisherError("NETWORK", "Connection problem", `storage read returned ${got} of ${want} bytes`);

/** One field of a multipart form: text, or a whole file that streams from storage as the request sends it. */
export type FormPart = { name: string; value: string } | { name: string; file: MediaContext; filename: string };

/** A plain type/subtype: anything else (a stray line break, say) would write its own header into the form. */
const MIME = /^[\w.+-]+\/[\w.+-]+$/;

/** Quotes inside a part's header, as browsers write them. */
const quoted = (s: string) => s.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");

/**
 * A multipart/form-data body whose files stream from storage. Node's FormData reads a file-backed Blob into memory
 * as fast as the disk gives it (measured: a 200 MB file cost 230 MB at the peak), so the form is written out by hand
 * and holds a few chunks at a time whatever the files weigh. Spread `init` into a fetch with `headers`.
 */
export class StreamedForm {
  readonly headers: Record<string, string>;
  readonly init: StreamedBody;
  /** A file that failed to come from storage mid-send: the request went out cut short, so the platform has nothing. */
  cut: Error | null = null;

  constructor(parts: FormPart[]) {
    const boundary = `----outlly${randomBytes(12).toString("hex")}`;
    const heads = parts.map((p) =>
      Buffer.from(
        "value" in p
          ? `--${boundary}\r\ncontent-disposition: form-data; name="${quoted(p.name)}"\r\n\r\n`
          : `--${boundary}\r\ncontent-disposition: form-data; name="${quoted(p.name)}"; filename="${quoted(p.filename)}"\r\ncontent-type: ${MIME.test(p.file.mimeType) ? p.file.mimeType : "application/octet-stream"}\r\n\r\n`,
      ),
    );
    const values = parts.map((p) => ("value" in p ? Buffer.from(p.value) : null));
    const end = Buffer.from(`--${boundary}--\r\n`);
    const crlf = Buffer.from("\r\n");
    let length = end.length;
    parts.forEach((p, i) => (length += heads[i].length + ("value" in p ? values[i]!.length : p.file.size) + crlf.length));
    this.headers = { "content-type": `multipart/form-data; boundary=${boundary}`, "content-length": String(length) };
    const form = this;
    async function* bytes() {
      for (const [i, p] of parts.entries()) {
        yield heads[i];
        if ("value" in p) yield values[i]!;
        else
          try {
            yield* whole(p.file);
          } catch (e) {
            form.cut = e as Error;
            throw e;
          }
        yield crlf;
      }
      yield end;
    }
    this.init = { body: pulled(bytes), duplex: "half", redirect: "error" };
  }
}

/** A whole file from storage, chunk by chunk, checked against the size the form promised. */
async function* whole(media: MediaContext): AsyncGenerator<Buffer> {
  if (!media.openRange) {
    const all = await media.readAll();
    if (all.length !== media.size) throw short(all.length, media.size);
    yield all;
    return;
  }
  let got = 0;
  for await (const c of (await media.openRange(0, media.size)) as AsyncIterable<Buffer>) {
    got += c.length;
    if (got > media.size) throw short(got, media.size);
    yield c;
  }
  if (got !== media.size) throw short(got, media.size);
}
