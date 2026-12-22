import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { drainQueue, farewell, isWorkerProcess } from "@/lib/clipper/worker";
import { drainFetches } from "@/lib/clipper/youtube";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/**
 * R1366: the clip worker's own loop (scripts/clip-worker.sh) calls this on 127.0.0.1. It exists only in the worker
 * process (CLIPPER_WORKER=1): on the web service it is a 404, so nothing there can be made to render. Renders every
 * queued clip, then answers. `?bye=1` clears the heartbeat as the worker leaves.
 * R1511: YouTube fetches run beside the renders (one is network, the other CPU), each line one at a time, and a fetch
 * starts only while the script's 40 minutes leave room for a whole download. `idle` stays true only when neither had work.
 */
const LOOP_MS = 40 * 60_000;
export async function POST(req: NextRequest) {
  if (!isWorkerProcess()) return new NextResponse(null, { status: 404 });
  if (!env.CRON_SECRET || !safeEqual(req.headers.get("authorization") ?? "", `Bearer ${env.CRON_SECRET}`)) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: noStore });
  if (req.nextUrl.searchParams.get("bye") === "1") return NextResponse.json({ ok: true, cleared: await farewell() }, { headers: noStore });
  const deadline = Date.now() - process.uptime() * 1000 + LOOP_MS;
  // R1564: Editor working copies and exports run after the clips, in the same CPU line (one ffmpeg at a time).
  const [fetched, r] = await Promise.all([drainFetches(deadline).catch((e) => (console.error("[clip-worker] fetches", String((e as Error)?.message ?? e).slice(0, 300)), 0)), drainQueue()]);
  const ed = await import("@/lib/editor/export").then((m) => m.drainEditor(deadline)).catch((e) => (console.error("[clip-worker] editor", String((e as Error)?.message ?? e).slice(0, 300)), { proxies: 0, done: 0, failed: 0, held: false }));
  const editor = ed.proxies + ed.done + ed.failed;
  // An export that no longer fits in this worker's time stays queued (`held`). That is not idle: the script reads
  // `"held":true` and leaves at once, so the sweep starts a fresh worker with a whole 40 minutes for it.
  return NextResponse.json({ ...r, fetched, editor: ed, idle: r.idle && fetched === 0 && editor === 0 && !ed.held }, { headers: noStore });
}
