// R1521: who may talk to the app server directly. Every visitor reaches Outlly through Cloudflare, so a request
// whose last hop is not a Cloudflare address went around it, straight to the Render origin. Such a request could
// type its own cf-connecting-ip and pose as any visitor (rate limits are per IP), so the lock refuses it.
// Pure: scripts/origin-lock.mjs installs it in the server, tests/round-1521-hardening.test.ts checks it.
import { BlockList, isIP } from "node:net";
import { timingSafeEqual } from "node:crypto";

// https://api.cloudflare.com/client/v4/ips as of 2026-12-18. The server also refreshes this list once a day and only
// ever adds to it, so a Cloudflare range that is new after this date is accepted without a deploy.
export const CF_V4 = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
export const CF_V6 = ["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"];

/** Paths any caller may reach: the platform's own health check comes from inside Render, not through Cloudflare. */
export const OPEN_PATHS = ["/api/health"];

const CIDR = /^[0-9a-f.:]+\/\d{1,3}$/i;
export function cfList(v4 = CF_V4, v6 = CF_V6) {
  const b = new BlockList();
  for (const [list, fam] of [[v4, "ipv4"], [v6, "ipv6"]]) {
    for (const c of list) {
      if (!CIDR.test(String(c))) continue;
      const [net, bits] = String(c).split("/");
      if (isIP(net) !== (fam === "ipv4" ? 4 : 6) || Number(bits) > (fam === "ipv4" ? 32 : 128)) continue;
      b.addSubnet(net, Number(bits), fam);
    }
  }
  return b;
}

const unmap = (ip) => {
  const s = String(ip ?? "").trim();
  return s.toLowerCase().startsWith("::ffff:") && isIP(s.slice(7)) === 4 ? s.slice(7) : s;
};
export const isLoopback = (ip) => {
  const a = unmap(ip);
  return a === "::1" || (isIP(a) === 4 && a.startsWith("127."));
};
/** The address that connected to Render's proxy: the proxy appends it, so it is the one entry a client can't write. */
export function lastHop(xff) {
  const hops = String(Array.isArray(xff) ? xff.join(",") : (xff ?? "")).split(",").map((s) => s.trim()).filter(Boolean);
  return hops.length ? unmap(hops[hops.length - 1]) : "";
}

/** The hosting platform's own hostnames: reachable only around Cloudflare, so never a real visitor. */
const PLATFORM_HOST = /(^|\.)onrender\.com$/;

const sameSecret = (a, b) => {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

/**
 * "ok", or why the request is refused.
 * - xffLines: how many separate X-Forwarded-For header lines came in. Cloudflare sends one and the platform proxy
 *   appends to it; a second line is a client writing its own, which could put a Cloudflare address last.
 * - edgeSecret/edge: optional. When ORIGIN_EDGE_SECRET is set, a Cloudflare Transform Rule on our zone adds it as the
 *   x-outlly-edge header, which also shuts out another Cloudflare account pointed at the origin.
 */
export function decide({ remote, host, path, xff, xffLines = 1, edge, edgeSecret }, list) {
  // Inside the container (the cron scheduler, the Docker health check): a loopback caller that no proxy forwarded.
  if (isLoopback(remote) && !lastHop(xff)) return "ok";
  const p = String(path ?? "/").split("?")[0];
  if (OPEN_PATHS.includes(p)) return "ok";
  const h = String(host ?? "").toLowerCase().replace(/:\d+$/, "").replace(/\.+$/, "");
  if (PLATFORM_HOST.test(h)) return "render-host";
  if (xffLines > 1) return "multi-xff";
  const ip = lastHop(xff);
  const fam = isIP(ip);
  if (!fam) return "no-hop";
  if (!list.check(ip, fam === 4 ? "ipv4" : "ipv6")) return "not-cloudflare";
  if (edgeSecret && !sameSecret(edge, edgeSecret)) return "no-edge-secret";
  return "ok";
}

export function lockMode(v) {
  const m = String(v ?? "").trim().toLowerCase();
  return m === "on" || m === "report" ? m : "off";
}
