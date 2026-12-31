import { HttpError, route } from "@/lib/http";
import { hasPlace, join } from "@/lib/live-counts/rooms";
import { sawWatcher } from "@/lib/live-counts/watch";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A comment line every 20 s keeps the connection open through the proxy and tells the sync somebody still watches. */
const BEAT_MS = 20_000;
/** The stream ends itself after this; the page opens the next one with the board it has. */
const RENEW_MS = 10 * 60_000;

/**
 * R1629 Outlly Live: the board as server-sent events. `board` once (unless ?rev= is already what the room has), then a
 * `patch` whenever the sync stored a number of this creator. It asks no platform anything: it only tells what was read.
 */
export const GET = route(
  async (req, { user }) => {
    if (!hasPlace(user)) throw new HttpError(503, "Live updates are busy. The page keeps refreshing on its own.", "LIVE_BUSY");
    const post = req.nextUrl.searchParams.get("post")?.slice(0, 40) || null;
    const rev = req.nextUrl.searchParams.get("rev")?.slice(0, 40) || null;
    sawWatcher(user.id, post);
    const enc = new TextEncoder();
    let leave: (() => void) | null = null;
    let timers: ReturnType<typeof setTimeout>[] = [];
    let open = true;
    const body = new ReadableStream<Uint8Array>({
      async start(c) {
        const close = () => {
          if (!open) return;
          open = false;
          timers.forEach(clearTimeout);
          timers = [];
          leave?.();
          try {
            c.close();
          } catch {
            /* already closed */
          }
        };
        const write = (s: string) => {
          if (!open) return;
          try {
            c.enqueue(enc.encode(s));
          } catch {
            close(); // the page went away
          }
        };
        const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        req.signal.addEventListener("abort", close);
        write("retry: 5000\n\n");
        const beat = () => {
          sawWatcher(user.id, post);
          write(": beat\n\n");
          if (open) timers.push(setTimeout(beat, BEAT_MS));
        };
        timers.push(setTimeout(beat, BEAT_MS));
        timers.push(
          setTimeout(() => {
            send("renew", {});
            close();
          }, RENEW_MS),
        );
        try {
          const out = await join(user, { board: (b) => send("board", b), patch: (p) => send("patch", p) }, rev);
          if (open) leave = out;
          else out();
        } catch {
          send("retry", {});
          close();
        }
      },
      cancel() {
        open = false;
        timers.forEach(clearTimeout);
        leave?.();
      },
    });
    // no-transform: the server's compression would hold the events back until the stream ends.
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
  },
  { limit: [20, 60_000] },
);
