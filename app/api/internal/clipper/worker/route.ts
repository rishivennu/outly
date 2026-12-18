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
  const [fetched, r] = await Promise.all([drainFetches(deadline).catch((e) => (console.error("[clip-worker] fetches", String((e as Error)?.message ?? e).slice(0, 300)), 0)), drainQueue()]);
  return NextResponse.json({ ...r, fetched, idle: r.idle && fetched === 0 }, { headers: noStore });
}
