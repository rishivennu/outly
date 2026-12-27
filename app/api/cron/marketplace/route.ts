import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { marketplaceSweep } from "@/lib/marketplace/transfers";
import { generateStatements } from "@/lib/marketplace/statements";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** R1597 daily marketplace sweep (KYC poll, transfers read back, lost checkouts) and closed-month statements. */
export async function GET(req: NextRequest) {
  if (!env.CRON_SECRET) return NextResponse.json({ error: "Set CRON_SECRET to enable the marketplace sweep." }, { status: 503 });
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${env.CRON_SECRET}`)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const sweep = await marketplaceSweep();
  const statements = await generateStatements();
  return NextResponse.json({ sweep, statements });
}
