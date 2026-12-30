import net from "node:net";
import { startSweeper } from "./lib/queue/sweeper";
import { installErrorCapture } from "./lib/errors/server";

// R1626: when a host has an IPv4 and an IPv6 address, Node gives the first 250 ms to connect and then tries the other.
// A server without IPv6 has no other, so a host about 250 ms away failed at random (Telegram on half of the tries, some
// push services too) and looked like an outage. Two seconds is far under every caller's own time limit.
net.setDefaultAutoSelectFamilyAttemptTimeout?.(2_000);

// R1460: tagged console.error lines are also saved for Admin, Errors (not under tests; ERRORS_CAPTURE=0 turns it off).
if (process.env.NODE_ENV !== "test") installErrorCapture();

// A promise nobody awaited, or a throw outside any request, would otherwise vanish without a trace.
const tagged = globalThis as { __outllyErrHooks?: boolean };
if (!tagged.__outllyErrHooks) {
  tagged.__outllyErrHooks = true;
  // Name, message and stack only (never the raw object: SDK errors can carry keys or signed URLs in their
  // config/cause), with anything that looks like a secret masked.
  const safe = (e: unknown) => {
    const text = e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ""}` : String(e);
    return text
      .replace(/(bearer\s+)[\w.\-~+/]+=*/gi, "$1[redacted]")
      .replace(/((?:key|token|secret|password|signature|x-amz-[a-z-]+)=)[^&\s"']+/gi, "$1[redacted]")
      .replace(/\b(sk|pk|re|rk)_[A-Za-z0-9_]{12,}/g, "[redacted]")
      .slice(0, 4000);
  };
  process.on("unhandledRejection", (reason) => console.error("[unhandled-rejection]", safe(reason)));
  process.on("uncaughtExceptionMonitor", (err, origin) => console.error("[uncaught-exception]", origin, safe(err)));
}

// With Redis, `bun run worker` owns the queues and the sweeper. Without it, run them in-process for dev.
// Never on Vercel (1040): every instance ran its own 15 s sweep (posts, reports, retention) on boot and
// shared its database connection with visitors, so a request landing there waited 10-20 s. There the
// external pinger (/api/cron/sweep, every minute) and the vercel.json crons already do this work.
// R1312: on Render the same crons run through scripts/cron-scheduler.mjs (the sidecar started by
// scripts/render-start.sh), so the timer stays off there too and nothing runs twice.
// R1366: the clip worker job (CLIPPER_WORKER=1, scripts/clip-worker.sh) renders clips and nothing else.
if (!process.env.REDIS_URL && !process.env.VERCEL && !process.env.RENDER && process.env.CLIPPER_WORKER !== "1") {
  startSweeper();
  console.log("[studio] in-process queue + scheduler running (set REDIS_URL to use BullMQ workers)");
}
