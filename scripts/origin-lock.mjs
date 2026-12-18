// R1521: loaded with `node --import` in front of `next start` (scripts/render-start.sh), so it sees every request
// before Next does, API routes and static files included. ORIGIN_LOCK decides what it does:
//   off (or unset)  nothing at all, the server runs exactly as before;
//   report          every request passes, the ones that did not come through Cloudflare are logged ("would block");
//   on              those get a plain 403.
// Rollback: set ORIGIN_LOCK=off on the service (or remove it) and redeploy. Turning the Cloudflare proxy off
// (cf-proxy.mjs --off) needs ORIGIN_LOCK=off first, or every visitor is refused.
import http from "node:http";
import { CF_V4, CF_V6, cfList, decide, isLoopback, lastHop, lockMode } from "./origin-lock-core.mjs";

const mode = lockMode(process.env.ORIGIN_LOCK);
const edgeSecret = process.env.ORIGIN_EDGE_SECRET?.trim() || undefined;
if (mode !== "off") {
  let list = cfList();
  const refresh = async () => {
    try {
      const r = await fetch("https://api.cloudflare.com/client/v4/ips", { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (j?.success && Array.isArray(j.result?.ipv4_cidrs) && Array.isArray(j.result?.ipv6_cidrs))
        list = cfList([...new Set([...CF_V4, ...j.result.ipv4_cidrs])], [...new Set([...CF_V6, ...j.result.ipv6_cidrs])]);
    } catch {
      /* keep the list we have */
    }
  };
  refresh();
  setInterval(refresh, 86_400_000).unref();

  let samples = 0;
  let misses = 0;
  let lastLog = 0;
  const line = (req) => `host=${String(req.headers.host ?? "-").slice(0, 60)} path=${String(req.url ?? "/").split("?")[0].slice(0, 80)} remote=${req.socket?.remoteAddress ?? "-"} last=${lastHop(req.headers["x-forwarded-for"]) || "-"} xffLines=${lines(req)}`;
  const verdict = (req) =>
    decide({ remote: req.socket?.remoteAddress, host: req.headers.host, path: req.url, xff: req.headers["x-forwarded-for"], xffLines: lines(req), edge: req.headers["x-outlly-edge"], edgeSecret }, list);
  const note = (why, req) => {
    misses++;
    const now = Date.now();
    if (now - lastLog < 10_000) return;
    lastLog = now;
    console.warn(`[origin] ${mode === "on" ? "blocked" : "would block"} ${why} ${line(req)} (${misses} since start)`);
  };

  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, res) {
    if (event !== "request" && event !== "upgrade") return emit.apply(this, arguments);
    const why = verdict(req);
    if (samples < 3 && !isLoopback(req.socket?.remoteAddress)) {
      samples++;
      console.log(`[origin] sample ${why} ${line(req)}`);
    }
    if (why === "ok") return emit.apply(this, arguments);
    note(why, req);
    if (mode !== "on") return emit.apply(this, arguments);
    if (event === "upgrade") {
      res?.destroy?.(); // for "upgrade" the second argument is the socket
      return true;
    }
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", connection: "close" });
    res.end("Forbidden. Open https://www.outlly.com instead.\n");
    return true;
  };
  console.log(`[origin] lock ${mode}${edgeSecret ? " (edge secret required)" : ""}`);
}

/** Separate X-Forwarded-For lines as sent (Node joins repeats into one string in req.headers). */
function lines(req) {
  let n = 0;
  const raw = req.rawHeaders ?? [];
  for (let i = 0; i < raw.length; i += 2) if (String(raw[i]).toLowerCase() === "x-forwarded-for") n++;
  return n;
}
