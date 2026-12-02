// R1349: the outside monitor docs/DEPLOYMENT.md asks for (R1298). Runs as a Render cron job (`outly-monitor`, every
// 10 minutes, start command `node scripts/monitor-sweeper.mjs`), so it lives outside the web service it watches. Each
// URL must answer 200 within 20 s; anything else makes the run exit 1, and Render emails the workspace on a failed cron
// run (notification level "Only failure notifications", the default). The dead-man URL answers 503 once the minute
// sweep has been quiet for 3 minutes, so a dead sweep reaches a human inside ~13 minutes.
const DEFAULT = ["https://www.outlly.com/api/health?sweeper=1", "https://www.outlly.com/"];
export const urls = (process.env.MONITOR_URLS || DEFAULT.join(",")).split(",").map((s) => s.trim()).filter(Boolean);

export async function check(url, fetchFn = fetch) {
  const t = Date.now();
  try {
    const r = await fetchFn(url, { redirect: "manual", cache: "no-store", headers: { "user-agent": "outlly-monitor/1" }, signal: AbortSignal.timeout(20_000) });
    const body = (await r.text().catch(() => "")).slice(0, 200).replace(/\s+/g, " ");
    return { url, ok: r.status === 200, status: r.status, ms: Date.now() - t, body };
  } catch (e) {
    return { url, ok: false, status: 0, ms: Date.now() - t, body: e instanceof Error ? e.message : String(e) };
  }
}

if (import.meta.main ?? process.argv[1]?.endsWith("monitor-sweeper.mjs")) {
  const results = await Promise.all(urls.map((u) => check(u)));
  for (const r of results) console.log(`[monitor] ${r.ok ? "ok  " : "FAIL"} ${r.status} ${String(r.ms).padStart(5)}ms ${r.url} ${r.body}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
