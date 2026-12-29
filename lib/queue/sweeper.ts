import "server-only";

const g = globalThis as unknown as { __sweeper?: NodeJS.Timeout };

export function startSweeper(intervalMs = 15_000) {
  if (g.__sweeper) return;
  const tick = async () => {
    try {
      const { requeueStuckTargets, sweepDuePosts } = await import("./handlers");
      await sweepDuePosts();
      // R1619: journalled jobs a restart dropped come back first (the switch decides; off, this does nothing).
      await import("./index").then((m) => m.rehydrateJournal()).catch((e) => console.error("[sweeper] journal", e));
      // Lost work and parked retries come back here too (claims are conditional, so parallel sweepers act once).
      await requeueStuckTargets();
      // R1361 cycle 4: a clip left "rendering" by a process that died is re-queued on the first tick after a restart,
      // not only when the outside cron calls /api/cron/sweep (local dev has no cron).
      await import("../clipper/render-sweep").then((m) => m.sweepRenders()).catch((e) => console.error("[sweeper] clip renders", e));
      // R1564: Editor exports and working copies left running by a process that died go back in line.
      await import("../editor/export").then((m) => m.sweepExports()).catch((e) => console.error("[sweeper] editor exports", e));
      // R1511: a YouTube fetch whose worker went quiet goes back in line; queued fetches are handed out again.
      await import("../clipper/youtube").then((m) => m.sweepFetches()).catch((e) => console.error("[sweeper] clip fetches", e));
      // R1424: webhook retries further out than the in-process queue holds a timer.
      await import("../webhooks").then((m) => m.sweepWebhooks()).catch((e) => console.error("[sweeper] webhooks", e));
      // R1446: a Threads thread part left waiting by a lost job or a restart goes again once the part before it is live.
      await import("../posts/thread-chain").then((m) => m.sweepThreadParts()).catch((e) => console.error("[sweeper] thread parts", e));
      // R1495: a Content Vault import whose worker died, or whose cooldown is over, goes on from where it stopped.
      await import("../vault/sync").then((m) => m.sweepVaultSyncs()).catch((e) => console.error("[sweeper] vault imports", e));
      const { recordSweep } = await import("./health");
      await recordSweep("inproc");
      const { maybeSendWeeklyReports } = await import("../reports/weekly");
      await maybeSendWeeklyReports();
      const { maybeRunRetention } = await import("../retention/sweep");
      await maybeRunRetention();
    } catch (e) {
      console.error("[sweeper]", e);
    }
  };
  g.__sweeper = setInterval(tick, intervalMs);
  void tick();
}
