import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { backupEnabled, runDbBackup } from "@/lib/backup/db";
import { redact } from "@/lib/health/core";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * R1349: nightly pg_dump to R2 (lib/backup/db.ts). Scheduled in vercel.json (21:30 UTC = 03:00 IST) and replayed on
 * Render by scripts/cron-scheduler.mjs. Needs CRON_SECRET. Not this deployment's job without RENDER + R2 (Vercel,
 * local dev), so the route says so instead of failing.
 */
export async function GET(req: NextRequest) {
  if (!env.CRON_SECRET) return NextResponse.json({ error: "Set CRON_SECRET to enable the nightly backup." }, { status: 503 });
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${env.CRON_SECRET}`)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!backupEnabled()) return NextResponse.json({ skipped: "backups run on Render with R2 configured" });
  try {
    const r = await runDbBackup();
    console.log(`[backup] ${r.key} ${r.bytes} bytes (${r.rawBytes} raw, ${r.parts || 1} part(s)) in ${r.ms} ms; pruned ${r.pruned}`);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    console.error("[backup] failed:", redact(e, 300));
    return NextResponse.json({ ok: false, error: redact(e, 200) }, { status: 500 });
  }
}
