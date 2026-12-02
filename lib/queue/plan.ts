/**
 * R1297: which parts of the minute sweep run on a given minute.
 *
 * The sweep is called every minute (Vercel Cron, or an external pinger) and used to run every one of its ~16
 * sub-sweeps each time, so an idle site still paid ~160 ms of CPU a minute, half of the whole deployment's compute.
 * Only the creator-facing steps need the minute: a scheduled post going out, a stuck upload handed back, the
 * notification events (a failed post, a payment failure), push retries, the "goes out in N minutes" reminder.
 * Everything else is housekeeping with its own idempotency window (campaign batches, trial expiry, greetings,
 * digests, storage cleanup, metric sync cooldowns), so it runs on a slot and does exactly the same work, later by
 * at most a few minutes. Slots are spread so no minute carries two heavy steps.
 *
 * The plan is a pure function of the clock so tests can pin it, and `full` (the `?full=1` query, for a manual run
 * after a deploy) runs everything at once.
 *
 * R1351: housekeeping sat on `min % 5 === 1`, so every housekeeping minute also carried the health cycle (even minutes)
 * or the metrics sync (odd ones). On Render every sweep shares the web process's heap, and the 08:46 UTC 12-02 crash
 * ("JavaScript heap out of memory") was a housekeeping + health minute. Housekeeping now takes :x1 and :x5 (odd, still
 * 12 an hour, still clear of :x4 outcomes, :x7 backfill and the blog minutes) and that minute's metrics sync waits for
 * the next odd minute (4 minutes at most). The health cycle keeps every even minute, so the Watchdog's 5 minute
 * staleness margin is untouched.
 */
export type SweepPlan = {
  /** Every minute: due posts, stuck targets, heartbeat, push outbox, reminders, notification events. */
  core: true;
  /** Watchdog health cycle: even minutes. Its 60 s services are checked every 2 minutes, the rest on their own interval. */
  health: boolean;
  /** Analytics background sync: odd minutes (alternates with the health cycle so neither waits on the other). */
  metrics: boolean;
  /** Storage cleanup, abandoned uploads, greetings and digests, partner deadlines, campaigns, comment re-subscribe. */
  housekeeping: boolean;
  /** Blog work kick (its own invocation): every 5 minutes. */
  blog: boolean;
};

/** R1351: minute % 10. Both odd, so housekeeping never meets the health cycle. */
export const HOUSEKEEPING_SLOTS: readonly number[] = [1, 5];
export const BLOG_SLOT = 3;

export function sweepPlan(now: Date, full = false): SweepPlan {
  if (full) return { core: true, health: true, metrics: true, housekeeping: true, blog: true };
  const min = now.getMinutes();
  const housekeeping = HOUSEKEEPING_SLOTS.includes(min % 10);
  return {
    core: true,
    health: min % 2 === 0,
    metrics: min % 2 === 1 && !housekeeping,
    housekeeping,
    blog: min % 5 === BLOG_SLOT,
  };
}

/**
 * R1351: load shedding. Past this share of the V8 heap limit, the sweep keeps only its creator-facing core (due posts,
 * stuck uploads, reminders, push, notification events, trials) and every optional step waits for the next minute,
 * so background work never pushes the web process over its limit while people are using the site.
 */
export const SHED_AT = 0.85;

export type HeapReading = { heap: number; limit: number; rss: number };

/** True when the heap is at or past SHED_AT of its limit. No reading (or a nonsense one) never sheds. */
export const underPressure = (m: HeapReading | null) => !!m && m.limit > 0 && m.heap / m.limit >= SHED_AT;

/** The plan with every optional step off: what runs on a minute the heap is under pressure. `core` always stays. */
export const shedPlan = (p: SweepPlan): SweepPlan => ({ ...p, health: false, metrics: false, housekeeping: false, blog: false });

/** The `?full=1` switch: only a true-ish value counts, so a pinger that appends junk never forces the full run. */
export const wantsFull = (url: URL) => ["1", "true", "yes"].includes(url.searchParams.get("full") ?? "");
