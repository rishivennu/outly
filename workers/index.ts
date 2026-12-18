/**
 * Standalone BullMQ workers: `REDIS_URL=redis://... bun run worker`
 * One Worker per queue → Instagram / YouTube / X progress independently.
 * R1513: `bun run worker` passes --conditions=react-server, as Next does for server code: without it the first
 * `import "server-only"` threw and the worker never started. Sends that carry a file still go two at a time across
 * all queues (lib/queue/send-gate.ts, SEND_CONCURRENCY), so a 512 MB worker holds what the web process did.
 */
import { Worker } from "bullmq";
import IORedis from "ioredis";
import { QUEUE_NAMES, type JobName } from "../lib/queue/jobs";
import { requeueStuckTargets, runJob, sweepDuePosts } from "../lib/queue/handlers";
import { recordSweep } from "../lib/queue/health";
import { installErrorCapture } from "../lib/errors/server";

installErrorCapture(); // R1460: the workers' tagged error lines show in Admin, Errors too

const url = process.env.REDIS_URL;
if (!url) throw new Error("REDIS_URL is required for the worker process");
const connection = new IORedis(url, { maxRetriesPerRequest: null });

const concurrency: Record<string, number> = { media: 2, system: 4, "social-instagram": 3, "social-youtube": 2, "social-x": 4 };

for (const q of QUEUE_NAMES) {
  const w = new Worker(q, async (job) => runJob(job.name as JobName, job.data), { connection, concurrency: concurrency[q] ?? 2 });
  w.on("failed", (job, err) => console.error(`[${q}] ${job?.name} failed`, err));
  console.log(`[worker] listening on ${q}`);
}

// Due posts plus lost-work recovery (which the worker never ran before 1028), and a heartbeat for the admin panel.
const sweep = async () => {
  await sweepDuePosts();
  await requeueStuckTargets();
  await recordSweep("worker");
};
setInterval(() => sweep().catch((e) => console.error("[sweeper]", e)), 15_000);
