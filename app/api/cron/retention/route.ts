import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { getConfig } from "@/lib/settings";
import { sweepAccountHealth } from "@/lib/retention/notices";
import { sendGoalNudges } from "@/lib/retention/sweep";
import { pruneOldData } from "@/lib/retention/prune";
import { sweepSpikes } from "@/lib/retention/alerts";
import { backfillCreditNotes } from "@/lib/billing/credit-note";
import { sendRenewalReminders } from "@/lib/billing/autorenew";
import { reconcilePending } from "@/lib/billing/service";
import { closeUsageCycles } from "@/lib/storage/lifecycle";
import { runStorageMonitor } from "@/lib/storage/monitor";
import { reconcileStorage } from "@/lib/storage/reconcile";
import { supabaseKeepAlive } from "@/lib/supabase/keepalive";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Serverless hosts have no always-on sweeper, so Vercel Cron calls this once a day (see vercel.json):
 * expiring-token warnings, reconnect reminders and the Friday goal nudge. Needs CRON_SECRET.
 */
export async function GET(req: NextRequest) {
  if (!env.CRON_SECRET) return NextResponse.json({ error: "Set CRON_SECRET to enable scheduled reminders." }, { status: 503 });
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${env.CRON_SECRET}`)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if ((await getConfig("site")).maintenance) return NextResponse.json({ skipped: "maintenance" });
  const [accounts, nudges] = [await sweepAccountHealth(), await sendGoalNudges()];
  const spikes = await sweepSpikes().catch((e) => (console.error("[retention] spikes", e), null));
  const creditNotes = await backfillCreditNotes().catch((e) => (console.error("[retention] credit notes", e), null));
  const renewals = await sendRenewalReminders().catch((e) => (console.error("[retention] renewal reminders", e), null));
  // R1386: checkouts whose Razorpay webhook never arrived get settled from Razorpay's own record.
  const reconciled = await reconcilePending().catch((e) => (console.error("[retention] reconcile", e), null));
  const pruned = await pruneOldData();
  // R1209: write the monthly cycle that just ended into history (idempotent; a new cycle needs no reset step).
  const usageCycles = await closeUsageCycles().catch((e) => (console.error("[retention] usage cycles", e), null));
  // R1477: storage nearly full or full on plans that measure stored bytes (bounded; the next run carries on).
  const storageNotices = await runStorageMonitor(new Date(), { budgetMs: 15_000 }).catch((e) => (console.error("[retention] storage monitor", e), null));
  // R1508: bucket vs database: files no row owns, rows whose file is gone, sizes that disagree (bounded, resumable).
  const storageReconcile = await reconcileStorage(new Date(), { budgetMs: 10_000 }).catch((e) => (console.error("[retention] storage reconcile", e), null));
  // R1349: one Storage call a day keeps the Free Supabase project from pausing (lib/supabase/keepalive.ts).
  const supabase = await supabaseKeepAlive().catch((e) => (console.error("[retention] supabase keep-alive", e), null));
  return NextResponse.json({ accounts, nudges, spikes, creditNotes, renewals, reconciled, pruned, storageNotices, storageReconcile, usageCycles, supabase });
}
