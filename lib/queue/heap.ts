import { getHeapStatistics } from "node:v8";
import type { HeapReading } from "./plan";

const MB = 1024 * 1024;

/**
 * R1351: one reading of this process's memory, in whole MB. `heap` is V8's used heap, `limit` its ceiling (Node's
 * default, or --max-old-space-size from NODE_OPTIONS), `rss` the whole process. The sweep sheds its optional steps
 * past lib/queue/plan.ts SHED_AT and puts the reading first in its response, so the cron log line shows the heap
 * every minute. A runtime without the stats answers null, which never sheds.
 */
export function readHeap(): HeapReading | null {
  try {
    const h = getHeapStatistics();
    if (!h || !(h.heap_size_limit > 0)) return null;
    return { heap: Math.round(h.used_heap_size / MB), limit: Math.round(h.heap_size_limit / MB), rss: Math.round(process.memoryUsage.rss() / MB) };
  } catch {
    return null;
  }
}
