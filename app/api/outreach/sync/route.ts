import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { clientIp } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { ingest } from "@/lib/outreach/ingest";
import { readBatch } from "@/lib/outreach/shape";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "cache-control": "no-store" };
/** A batch is at most 500 leads and 500 messages of 20 KB: anything past 12 MB is not ours. */
const MAX_BYTES = 12_000_000;

/**
 * R1498: the founder's outreach job (on his own computer) posts what changed after each run, so /admin/outreach
 * shows every email and reply in one place. Bearer OUTREACH_SYNC_SECRET; unset or shorter than 24 characters = off.
 */
export async function POST(req: NextRequest) {
  const secret = env.OUTREACH_SYNC_SECRET;
  if (secret.length < 24) return NextResponse.json({ error: "Outreach sync is off." }, { status: 503, headers: NO_STORE });
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  const rl = rateLimit(`outreach-sync:${clientIp(req)}`, 30, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: NO_STORE });
  const size = Number(req.headers.get("content-length") ?? 0);
  if (size > MAX_BYTES) return NextResponse.json({ error: "Batch too large." }, { status: 413, headers: NO_STORE });
  try {
    const batch = readBatch(await req.json());
    return NextResponse.json({ ok: true, ...(await ingest(batch)), rejected: batch.rejected }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid batch", path: e.issues[0]?.path.join(".") }, { status: 400, headers: NO_STORE });
    if (e instanceof SyntaxError) return NextResponse.json({ error: "Not JSON." }, { status: 400, headers: NO_STORE });
    console.error("[outreach-sync]", e);
    return NextResponse.json({ error: "Something went wrong. Nothing more was saved." }, { status: 500, headers: NO_STORE });
  }
}
