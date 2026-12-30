import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { requeueStuckTargets, sweepDirectUploads, sweepDuePosts, sweepStuckMedia } from "@/lib/queue/handlers";
import { inprocState, rehydrateJournal, settle } from "@/lib/queue";
import { lastSweepAt, recordSweep, SWEEP_DEDUPE_MS } from "@/lib/queue/health";
import { runCleanups } from "@/lib/account-cleanup";
import { sweepReminders } from "@/lib/retention/reminders";
import { cleanupSubs, drainOutbox } from "@/lib/push/webpush";
import { shedPlan, sweepPlan, underPressure, wantsFull } from "@/lib/queue/plan";
import { readHeap } from "@/lib/queue/heap";
import { sendGateState } from "@/lib/queue/send-gate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The minute sweeper. On a serverless host nothing stays running, so scheduled posts only go out when
 * something calls this every minute: Vercel Cron (vercel.json, Pro plan; R1297) or an external pinger such as
 * cron-job.org (Hobby only allows daily crons). It picks up posts whose time has come and re-queues platform uploads
 * that got stuck, and is safe to call as often as you like. Needs CRON_SECRET as a bearer token (Vercel Cron sends it
 * once the env var is set). GET and POST behave the same, so any pinger can drive it. `?full=1` runs every step at once.
 */
async function sweep(req: NextRequest) {
  const startedAt = Date.now();
  if (!env.CRON_SECRET) return NextResponse.json({ error: "Set CRON_SECRET to enable the sweeper." }, { status: 503 });
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${env.CRON_SECRET}`)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const now = new Date(startedAt);
  const full = wantsFull(req.nextUrl);
  // R1297: a second caller inside the same minute (Vercel Cron and an external pinger both pointed here) would run
  // every step twice. The heartbeat says when the last sweep started; under SWEEP_DEDUPE_MS ago, this call answers
  // at once. ?full=1 always runs. An unreadable heartbeat never stops a sweep.
  if (!full) {
    const last = await lastSweepAt("cron");
    if (last !== null && startedAt - last < SWEEP_DEDUPE_MS) return NextResponse.json({ ok: true, skipped: "recent", lastAt: last }, { headers: { "cache-control": "no-store" } });
  }
  // The creator-facing steps run every minute; housekeeping runs on its slot (lib/queue/plan.ts).
  // R1351: on Render this runs inside the web process, so it reads the heap first. Past SHED_AT of the limit only the
  // core runs and every optional step waits for the next minute (a 12-02 housekeeping + health minute ran it out of heap).
  const mem = readHeap();
  const shed = underPressure(mem);
  if (shed && mem) console.warn(`[sweep] heap ${mem.heap}/${mem.limit} MB, rss ${mem.rss} MB: optional steps wait for the next minute`);
  const plan = shed ? shedPlan(sweepPlan(now, full)) : sweepPlan(now, full);
  // R1297: under Vercel Cron the request's Host is whatever URL the scheduler used (deployment or domain), so the
  // self-requests below (blog kick, watchdog probes) go to the public origin instead. Elsewhere the request origin is it.
  // R1312: on Render the scheduler calls 127.0.0.1, so the public origin is APP_URL there as well.
  const origin = process.env.VERCEL || process.env.RENDER ? env.APP_URL : req.nextUrl.origin;
  // No maintenance skip: members keep posting while maintenance is on, so their schedule must still run.
  await sweepDuePosts();
  // R1619 (switch journal): journalled jobs a restart dropped, or whose runner died, go back to the queue. Never fatal.
  const rehydrated = await rehydrateJournal().catch((e) => (console.error("[sweep] journal", e), 0));
  const requeued = await requeueStuckTargets();
  // Heartbeat after the work, so a sweep that throws every minute still trips the admin warning.
  await recordSweep("cron");
  // Abandoned or oversized browser-to-bucket uploads (1031g). Never let cleanup break the post sweep.
  const cleaned = plan.housekeeping ? await sweepDirectUploads().catch(() => 0) : 0;
  // R1619: videos a lost job left "processing" are processed again (or let through after 2 hours). Never fatal.
  const stuckMedia = plan.housekeeping ? await sweepStuckMedia().catch((e) => (console.error("[sweep] stuck media", e), 0)) : 0;
  // R1558: recent videos still without a picture get a server thumbnail job, two per housekeeping run (never fatal).
  const thumbs = plan.housekeeping ? await import("@/lib/media/thumb-server").then((m) => m.backfillThumbnails(now)).catch((e) => (console.error("[sweep] thumbnails", e), null)) : null;
  // R1573 account pictures: Meta signs its picture links to expire after a few days, so up to 10 connected Instagram,
  // Facebook and Threads accounts whose link has expired or will within 2 days get a new one, on the housekeeping slot (never fatal).
  const avatars = plan.housekeeping ? await import("@/lib/social/avatars").then((m) => m.refreshAvatars(now)).catch((e) => (console.error("[sweep] avatars", e), null)) : null;
  // R1365 support chat photos: uploads never attached to a message are removed on the housekeeping slot (never fatal).
  if (plan.housekeeping) await import("@/lib/support/attachments").then((m) => m.sweepSupportPhotos({ limit: 50 })).catch((e) => console.error("[sweep] support photos", e));
  // Files from deleted accounts (1053): retried with backoff until gone. Bounded, and never fatal.
  const files = plan.housekeeping ? await runCleanups({ budgetMs: 10_000 }).catch(() => ({ removed: 0, failed: 0 })) : null;
  // Notifications (1118): upcoming-post reminders, pushes a push service asked us to retry, lapsed devices.
  const reminders = await sweepReminders(now).catch((e) => (console.error("[sweep] reminders", e), null));
  const push = await drainOutbox(now).catch((e) => (console.error("[sweep] push", e), null));
  // R1623 admin pushes: whatever the request that raised them did not get to send, and retries that are due (never fatal).
  const adminPush = await import("@/lib/admin/notify").then((m) => m.drainAdminPushes(now)).catch((e) => (console.error("[sweep] admin push", e), null));
  if (plan.housekeeping) await import("@/lib/admin/notify").then((m) => m.pruneDeliveries(now)).catch((e) => console.error("[sweep] push log", e));
  // R1623 operational alerts Watchdog does not raise: failure spikes, rate limits, refused sign-ins, storage (never fatal).
  if (plan.housekeeping && !shed) await import("@/lib/admin/ops-sweep").then((m) => m.sweepOps(now)).catch((e) => console.error("[sweep] ops alerts", e));
  // 1141 event queue every minute (a failed post must not wait); greetings, inactivity, digests, partner deadlines on the slot.
  const assist = await import("@/lib/retention/sweep-notify").then((m) => m.sweepNotify(now, plan.housekeeping)).catch((e) => (console.error("[sweep] notify", e), null));
  // R1594 store: purchase emails due a retry, and pending orders whose webhook is late or lost (checked with Dodo). Never fatal.
  const store = await import("@/lib/store/orders").then((m) => m.storeSweep()).catch((e) => (console.error("[sweep] store", e), null));
  // 1142: the one-time waitlist update email. Fixes its cutoff on the first housekeeping sweep after deploy; sends a short batch once launched.
  const campaign = plan.housekeeping ? await import("@/lib/campaigns").then((m) => m.sweepCampaigns()).catch((e) => (console.error("[sweep] campaign", e), null)) : null;
  // R1242: outcomes of posts made from recommendations, every 10 minutes, at most 10 owners a run (never fatal).
  const outcomes = !shed && new Date().getMinutes() % 10 === 4 ? await import("@/lib/intelligence/outcome").then((m) => m.sweepOutcomes({ maxOwners: 10 })).catch((e) => (console.error("[sweep] outcomes", e), null)) : null;
  // R1247: Content Memory backfill of the last 180 days, every 10 minutes (slot 7), at most 5 owners and 100 posts each (never fatal).
  const backfill = !shed && new Date().getMinutes() % 10 === 7
    ? await import("@/lib/intelligence/memory").then((m) => m.sweepBackfill({ maxOwners: 5, batch: 100 })).then((r) => ({ owners: r.owners, items: r.items })).catch((e) => (console.error("[sweep] backfill", e), null))
    : null;
  if (now.getMinutes() === 7) await cleanupSubs().catch(() => 0);
  // R1318 Personal Intelligence: features and creator profiles, every 10 minutes (slot 2), at most 5 owners a run (never fatal).
  // R1337: every run (and every failure) is logged as IntelligenceJobRun `personal`, so Admin > AI Management shows measured rates.
  // The job log is bookkeeping: if its module cannot load, the sweeps still run, just unlogged (never fatal).
  const jobs = await import("@/lib/intelligence/jobs").catch((e) => (console.error("[sweep] jobs", e), null)) ?? {
    runJob: <T,>(_job: unknown, _trigger: unknown, fn: () => Promise<T>) => fn(),
    pruneJobRuns: async () => 0,
  };
  const personal = !shed && new Date().getMinutes() % 10 === 2 ? await jobs.runJob("personal", "sweep", () => import("@/lib/intelligence/profile").then((m) => m.sweepPersonal({ maxOwners: 5 }))).catch((e) => (console.error("[sweep] personal", e), null)) : null;
  // R1324 shared learning: the anonymised cohort baselines, rebuilt once the stored document is an hour old (one cheap
  // read on every tick, so the refresh does not depend on the pinger landing on one minute), never fatal.
  // R1337: a tick that rebuilt (or failed) is logged as IntelligenceJobRun `shared`; a tick with nothing due leaves no row.
  const shared = shed ? null : await jobs.runJob("shared", "sweep", () => import("@/lib/intelligence/shared").then((m) => m.sweepShared(now)), { skip: (r) => r === null }).catch((e) => (console.error("[sweep] shared", e), null));
  if (plan.housekeeping) await jobs.pruneJobRuns(now).catch((e) => console.error("[sweep] job log", e));
  // R1326 clipper housekeeping on the housekeeping slot: abandoned running jobs closed after 7 days, transcripts pruned
  // 90 days and spare candidates 30 days after a job closes, 500 rows per table a run (never fatal).
  const clipper = plan.housekeeping ? await import("@/lib/clipper/retention").then((m) => m.sweepClipper(now)).catch((e) => (console.error("[sweep] clipper", e), null)) : null;
  // R1361 clipper renders every tick: lost or stalled server renders re-queued (3 attempts), finished render stages moved on (never fatal).
  const clipRenders = await import("@/lib/clipper/render-sweep").then((m) => m.sweepRenders(now)).catch((e) => (console.error("[sweep] clip renders", e), null));
  // R1564 Editor exports and working copies every tick: stalled ones re-queued (3 attempts, then failed with minutes given back), queued ones get a worker.
  const editorExports = await import("@/lib/editor/export").then((m) => m.sweepExports(now)).catch((e) => (console.error("[sweep] editor exports", e), null));
  // R1511: YouTube fetches: a stalled one goes back in line (3 times, then it fails in words), queued ones get a worker.
  const clipFetches = await import("@/lib/clipper/youtube").then((m) => m.sweepFetches(now)).catch((e) => (console.error("[sweep] clip fetches", e), null));
  // R1424 webhooks every tick: due retries sent (25 a run); the 30-day delivery log pruned on the housekeeping slot (never fatal).
  const webhooks = await import("@/lib/webhooks").then((m) => m.sweepWebhooks(now, { prune: plan.housekeeping })).catch((e) => (console.error("[sweep] webhooks", e), null));
  // R1446 Threads threads every tick: a part left waiting by a lost job goes again once the part before it is live (never fatal).
  const threadParts = await import("@/lib/posts/thread-chain").then((m) => m.sweepThreadParts(now.getTime())).catch((e) => (console.error("[sweep] thread parts", e), null));
  // R1495 Content Vault imports every tick: a run that lost its worker or finished a cooldown goes on from its cursor (never fatal).
  const vaultImports = await import("@/lib/vault/sync").then((m) => m.sweepVaultSyncs(now)).catch((e) => (console.error("[sweep] vault imports", e), null));
  // R1410 Outlly Agent: a few due agent runs (at most agent:config maxRunsPerTick within sweepBudgetMs); skipped when shed (never fatal).
  const agents = shed ? null : await import("@/lib/agent/engine").then((m) => m.sweepAgents(now)).catch((e) => (console.error("[sweep] agents", e), null));
  // R1569 agent tasks: an Editor or lookup task left in "executing" by a server that stopped is closed and its agent task given back, on the housekeeping slot (never fatal).
  if (plan.housekeeping) await import("@/lib/agent/task-sweep").then((m) => m.sweepStuckTasks(now)).catch((e) => console.error("[sweep] agent tasks", e));
  // R1455 keyword auto-replies every tick: queued and retried messages and public replies, then the 15-minute backup read of
  // each rule's posts (8 s budget); skipped when shed (never fatal). Two small queries when no rule is due.
  const autoReplies = shed ? null : await import("@/lib/auto-replies/engine").then((m) => m.sweepAutoReplies(now)).catch((e) => (console.error("[sweep] auto-replies", e), null));
  // R1481 Threads auto hide every tick: each account with the rule on is read at most every 3 minutes (3 newest posts,
  // 5 accounts, 8 s budget), because Threads webhooks are not delivered while the app is unpublished. Skipped when shed (never fatal).
  const autoHide = shed ? null : await import("@/lib/threads/auto-hide").then((m) => m.sweepAutoHide(now)).catch((e) => (console.error("[sweep] auto hide", e), null));
  // R1447 automatic reposting: due repeats booked into the next free queue slot (20 a run, 15 s budget) and old finished
  // rules pruned, on the housekeeping slot, so never when the heap is shed (never fatal). One query when nothing is due.
  const repeats = plan.housekeeping ? await import("@/lib/recycle/run").then((m) => m.runDueRecycles(now, { prune: true })).catch((e) => (console.error("[sweep] repeats", e), null)) : null;
  // R1329 app crash reports: rows older than 90 days pruned on the housekeeping slot (never fatal).
  const crashes = plan.housekeeping ? await import("@/lib/crash/server").then((m) => m.sweepCrashes(now)).catch((e) => (console.error("[sweep] crashes", e), null)) : null;
  // R1619: finished journal rows after 3 days, failed ones after 14, attempt history after 180, on the housekeeping slot (never fatal).
  if (plan.housekeeping) await import("@/lib/queue/journal").then((m) => m.prune(now.getTime())).catch((e) => console.error("[sweep] journal prune", e));
  // R1460 Admin, Errors: occurrences after 14 days, day counts after 30, rows not seen for 90, on the housekeeping slot (never fatal).
  if (plan.housekeeping) await import("@/lib/errors/admin").then((m) => m.sweepErrors(now)).catch((e) => console.error("[sweep] errors", e));
  // R1309 workshops: the 24 h reminder emails and marking finished sessions completed, on the housekeeping slot (never fatal).
  if (plan.housekeeping) await import("@/lib/workshops/server").then((m) => m.sweepWorkshops(now)).catch((e) => console.error("[sweep] workshops", e));
  // R1314 Infrastructure & Costs: book due renewals, warn a week ahead, raise budget steps once a month (never fatal).
  if (plan.housekeeping) await import("@/lib/costs/manual").then((m) => m.sweepCosts(now)).catch((e) => console.error("[sweep] costs", e));
  const subs = await sweepSubscriptions(now); // 1147: trials, old signals, offer ledger + month rollover (never fatal)
  if (plan.housekeeping) await import("@/lib/accounts").then((m) => m.resubscribeCommentsOnce()).catch((e) => console.error("[sweep] comment subs", e)); // 1141b, runs once
  if (plan.metrics) await import("@/lib/analytics/sync").then((m) => m.syncMetrics({ budgetMs: 8_000 })).catch((e) => console.error("[sweep] metrics", e)); // 1140 analytics background sync, odd minutes
  // R1308 App Analytics: the daily rollups (today, yesterday, a few back-filled days) every 10 minutes on the metrics slot; raw rows pruned once a day. Never fatal.
  const rollup = plan.metrics && now.getMinutes() % 10 === 3 ? await import("@/lib/analytics/rollup").then((m) => m.sweepRollup(now)).catch((e) => (console.error("[sweep] rollup", e), null)) : null;
  if (plan.blog) await import("@/lib/blog/schedule").then((m) => m.kickBlogTick(origin)).catch((e) => console.error("[sweep] blog", e)); // R1178: due blog work runs in its own /api/cron/blog invocation
  // R1195 Watchdog: the health cycle rides the sweep (no always-on worker here). Budgeted, after the creator-facing
  // work, never fatal: monitoring must not delay a scheduled post. Services that do not fit stay due for the next cycle.
  // R1297: even minutes only (a 60 s service is checked every 2 minutes); the cycle's module graph is the heaviest import here.
  const health = plan.health
    ? await import("@/lib/health/engine")
        .then((m) => m.runHealthCycle({ origin: m.originOf(origin), budgetMs: Math.max(6_000, Math.min(22_000, 46_000 - (Date.now() - startedAt))), source: "sweep" }))
        .catch((e) => (console.error("[sweep] health", e), null))
    : null;
  // Without Redis the jobs above are timers in this invocation: let them run before the response ends it
  // (1027). Budget = what is left of maxDuration minus 10 s of headroom; whatever is still running then is
  // held by waitUntil or picked up by the next sweep.
  // R1604: only jobs due inside the budget are waited for; one booked for later no longer holds every sweep for 50 s.
  const running = await settle(Math.max(0, 50_000 - (Date.now() - startedAt)));
  // R1351: `mem` leads the body so scripts/cron-scheduler.mjs (which logs its first 160 characters) shows the heap each minute.
  const after = readHeap();
  // R1513: the send gate (slots, sends running and waiting), so a queue of uploads shows in the cron log line too.
  const sends = sendGateState();
  return NextResponse.json({ mem: mem ? { ...mem, after: after?.heap ?? null } : null, sends, shed, ok: true, plan, requeued, cleaned, thumbs, avatars, files, reminders, push, adminPush, assist, store, campaign, outcomes, backfill, subs, health, autoReplies, autoHide, rollup, personal, running, shared, clipper, crashes, clipRenders, editorExports, clipFetches, webhooks, threadParts, vaultImports, agents, repeats, queue: inprocState(), rehydrated, stuckMedia }, { headers: { "cache-control": "no-store" } });
}

/** 1147: trials every 5 minutes (expiry + reminders); signal pruning and the ledger/month sweep once an hour. */
async function sweepSubscriptions(now: Date) {
  const min = now.getMinutes();
  const trials = min % 5 === 0 ? await import("@/lib/subscriptions/trial").then((m) => m.sweepTrials(now)).catch((e) => (console.error("[sweep] trials", e), null)) : null;
  if (min !== 23) return { trials };
  const signals = await import("@/lib/subscriptions/signals").then((m) => m.pruneSignals(now)).catch((e) => (console.error("[sweep] signals", e), null));
  const ledger = await import("@/lib/subscriptions/lifecycle").then((m) => m.sweepExpired(now)).catch((e) => (console.error("[sweep] subscriptions", e), null));
  return { trials, signals, ledger };
}

export const GET = sweep;
export const POST = sweep;
