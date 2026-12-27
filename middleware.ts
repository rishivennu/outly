import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { SRC_COOKIE, SRC_DAYS, sourceFromParams } from "./lib/growth/core";
import { APP_SOURCE } from "./lib/app-mode";
import { buildCsp, CSP_REPORT_PATH, newNonce } from "./lib/csp";
import { REF_COOKIE, REF_DAYS, REF_VISITOR, isCode } from "./lib/referral-core";
import { middlewareTiming, type FlagSource } from "./lib/server-timing";
import { hostOf, routeHost } from "./lib/hosts";
import { bioRoute } from "./lib/bio/core";
import { VIEW_AS_COOKIE, VIEW_AS_HEADER, isConsolePath, readViewAs, viewAsBlock } from "./lib/view-as-core";
import { retryAfterSeconds, wantsHtml, wrapHeaders } from "./lib/maintenance/respond";

const AUTH_PAGES = ["/login", "/signup"];
// Marketing pages anyone can read. /delete-account (R1340) is the public account-deletion page Google Play requires;
// it must open signed out, in waitlist mode and in maintenance (the page is static text; the action itself needs a session).
// R1355: /partners, /blog and the /guides how-tos are marketing pages too. They were missing here, so waitlist mode
// sent them to /waitlist and Search Console listed every one as "Page with redirect"; Google had nothing to index.
// R1358: /compare (Outlly vs Buffer and so on) is open the same way, signed out and in waitlist mode.
// R1367: the product pages (/features and each feature, /for/<audience>, /pricing, /integrations, /about) are real
// pages now and open the same way. The list of pages is lib/marketing/page-registry.ts; a test keeps the two in step.
const OPEN = ["/", "/sell-terms", "/privacy", "/terms", "/contact", "/help", "/changelog", "/status", "/security", "/waitlist", "/maintenance", "/unsubscribe", "/account-deleted", "/delete-account", "/app-auth", "/verify-invoice", "/workshops", "/partners", "/blog", "/guides", "/compare", "/features", "/pricing", "/integrations", "/about", "/store"];
// A review link is its own credential: the reviewer has no account here.
// A share link (/r/code) and a team invite must work before the visitor has an account.
const OPEN_PREFIX = ["/review/", "/r/", "/l/", "/team/accept", "/workshops/", "/blog/", "/guides/", "/compare/", "/features/", "/for/", "/store/"];
// Pages that need a session. Anything not listed here and not public is either a real public file
// (og image, icons) or a typo, and a typo deserves the 404 page, not a sign-in wall.
const STUDIO = ["/home", "/link-in-bio", "/create", "/content", "/calendar", "/analytics", "/intelligence", "/clipper", "/editor", "/profile-review", "/inbox", "/auto-replies", "/approvals", "/agent", "/live", "/accounts", "/billing", "/settings", "/support", "/mascot", "/share-target", "/app-share", "/dashboard", "/sell"];
const needsSession = (p: string) => STUDIO.some((s) => p === s || p.startsWith(s + "/"));
// 1143: pages that must never show up in Google. robots.txt used to block them, but a blocked URL can still be
// indexed from a link ("Indexed, though blocked by robots.txt", /home, Search Console 11-06) and Google never sees a
// noindex it may not fetch. So robots.txt now lets them be crawled and every answer here says noindex, the
// sign-in and waitlist redirects included. Public pages (/, legal, help, contact, waitlist) are not in this list.
const NOINDEX = [...STUDIO, ...AUTH_PAGES, "/admin", "/review", "/r", "/l", "/team", "/maintenance", "/unsubscribe", "/account-deleted", "/app-auth", "/verify-invoice", "/store/order", "/store/access", "/store/recover"];
export const noIndex = (p: string) => NOINDEX.some((s) => p === s || p.startsWith(s + "/"));
// Old or guessed marketing URLs that point at a section of the home page.
// R1367: /pricing and /features were here; they are pages of their own now, so a search engine has a URL to rank
// for "Outlly pricing" instead of a redirect to an anchor.
const SECTION_ALIASES: Record<string, string> = { "/faq": "/#faq" };

// R1465: Search Console listed /$ and /& as pages. They are not links: React's streaming script holds the text
// "/$" and "/&", and Google reads them as addresses. No route has these characters, so they answer a plain 404
// instead of the waitlist redirect (which Google reported as a redirect and a noindex page).
export const JUNK_PATH = /[$&<>{}|\\^`"]/;

const HINT = "outlly_in";
// Readable "waitlist is on" hint, so cached marketing pages can relabel their signup buttons.
const WL_HINT = "outlly_wl";
// Readable list of landing sections the admin hid ("how.pricing"), so the nav and footer can drop those links.
const LH_HINT = "outlly_lh";
// Waitlist on (1137, replaces 10-12g): the full landing page stays up so visitors can see what Outlly does before
// they join; its sign-up buttons scroll to the waitlist form on the page. Open: the landing page, help and contact,
// the waitlist page itself, the legal pages its form links to, and links that are their own credential
// (emailed invites, team invites, client review links, share links). Sign-up and the studio stay closed.
const WAITLIST_OPEN = ["/", "/help", "/contact", "/changelog", "/status", "/security", "/waitlist", "/privacy", "/terms", "/unsubscribe", "/account-deleted", "/delete-account", "/app-auth", "/verify-invoice", "/workshops", "/partners", "/blog", "/guides", "/compare", "/features", "/pricing", "/integrations", "/about", "/store"];
// Maintenance on: strangers only reach these. /login lets members back in; nobody can sign up.
// /unsubscribe: leaving a mailing list must work whatever mode the site is in.
const MAINTENANCE_OPEN = ["/maintenance", "/status", "/login", "/privacy", "/terms", "/unsubscribe", "/account-deleted", "/delete-account", "/app-auth", "/verify-invoice"];
const WAITLIST_PREFIX = ["/review/", "/r/", "/l/", "/team/accept", "/workshops/", "/blog/", "/guides/", "/compare/", "/features/", "/for/", "/store/"];

function sync(req: NextRequest, res: NextResponse, name: string, on: boolean, maxAge: number | undefined) {
  const has = req.cookies.get(name)?.value === "1";
  if (on && !has) res.cookies.set(name, "1", { path: "/", sameSite: "lax", secure: req.nextUrl.protocol === "https:", maxAge });
  if (!on && has) res.cookies.delete(name);
}

/**
 * Keep the readable hints (not credentials) in step with the real session and the waitlist switch, so public pages can stay cached.
 * `flags` null: this request answered without knowing the switches (the status API was slow), so the switch hints stay as they are.
 */
function syncHints(req: NextRequest, res: NextResponse, authed: boolean, flags: Flags | null, remember = true) {
  // R1520: a sign-in that is not remembered gets a hint that ends with the browser too, so the offline worker
  // (public/sw.js) stops serving kept studio pages once the session cookie is gone.
  sync(req, res, HINT, authed, remember ? 60 * 60 * 24 * 30 : undefined);
  if (!flags) return res;
  sync(req, res, WL_HINT, !!flags.waitlist, 60 * 60 * 24);
  const want = flags.hide ?? "";
  const has = req.cookies.get(LH_HINT)?.value ?? "";
  if (want && want !== has) res.cookies.set(LH_HINT, want, { path: "/", sameSite: "lax", secure: req.nextUrl.protocol === "https:", maxAge: 60 * 60 * 24 });
  if (!want && has) res.cookies.delete(LH_HINT);
  return res;
}

// Maintenance and waitlist flags, read through the public status API (edge middleware can't open the
// database). Cached per instance for a few seconds so a busy site doesn't call it on every page view.
type Flags = { at: number; maintenance: boolean; waitlist: boolean; hide: string; endsAt?: string };
let status: Flags | null = null;
let warned = false;
let refreshing: Promise<Flags> | null = null;
/** Perf (startup): the longest a page ever waits on the status API. */
export const FLAG_WAIT_MS = 250;
/**
 * 1113: stale-while-revalidate. Within a minute of the last read, answer from memory at once and refresh in the
 * background (waitUntil), so a page no longer waits on a second trip to the function region before it renders.
 * Only a cold instance (or one idle for over a minute) waits. A maintenance switch reaches every instance within
 * about 105 s (60 s here + 15 s CDN + 30 s stale on /api/maintenance). 1150: fresh window 5 s -> 15 s, so a quiet
 * site no longer pays a second function call for most page views.
 *
 * Perf (startup): a cold edge instance (or one idle for over a minute) used to wait up to 1.5 s on that trip to the
 * function region before any page. Now it waits at most FLAG_WAIT_MS. Past that the page answers with the last known
 * switches, or on a brand new instance with maintenance off and the waitlist as the visitor's own readable hint
 * cookie last said, and the read finishes in the background (waitUntil) for the next request. Trade-off: a cold
 * instance may show one ordinary page during a maintenance window. Signed-in members are still sent to the
 * maintenance page by the studio layout (its own site check), and /api/maintenance is edge cached (s-maxage=15),
 * so the read that follows is quick. `use` decides routing; `sure` is the same switches when they were actually
 * read, null when `use` is a guess (the hint cookies are then left alone).
 */
async function siteFlags(req: NextRequest, ev?: NextFetchEvent): Promise<{ use: Flags; sure: Flags | null; src: FlagSource }> {
  if (status && Date.now() - status.at < 15_000) return { use: status, sure: status, src: "hit" };
  if (status && ev && Date.now() - status.at < 60_000) {
    ev.waitUntil(refresh(req));
    return { use: status, sure: status, src: "stale" };
  }
  const read = refresh(req);
  ev?.waitUntil(read);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), FLAG_WAIT_MS)));
  const got = await Promise.race([read, late]);
  clearTimeout(timer);
  if (got) return { use: got, sure: got, src: "miss" };
  if (status) return { use: status, sure: status, src: "timeout" };
  // A brand new instance with nothing to go on: a member's page may answer with a guess (the studio layout still
  // enforces maintenance for them, and the waitlist never applies to them), but a stranger waits for the real
  // switches, so a cold edge never lets anyone past maintenance or the waitlist.
  if (!req.cookies.has("studio_session")) {
    const sure = await read;
    return { use: sure, sure, src: "miss" };
  }
  return { use: guessFlags(req), sure: null, src: "timeout" };
}

/** One status read at a time per instance; every request that needs it shares it. */
function refresh(req: NextRequest) {
  return (refreshing ??= readFlags(req).finally(() => (refreshing = null)));
}

/** Tests only: back to a brand new instance. */
export function __resetFlags() {
  status = null;
  refreshing = null;
  page = null;
}

/** A brand new instance that could not read the switches in time: maintenance off, waitlist as the hint cookie says. */
export function guessFlags(req: NextRequest): Flags {
  return { at: 0, maintenance: false, waitlist: req.cookies.get(WL_HINT)?.value === "1", hide: "" };
}

async function readFlags(req: NextRequest): Promise<Flags> {
  let maintenance = status?.maintenance ?? false;
  let waitlist = status?.waitlist ?? false;
  let hide = status?.hide ?? "";
  let endsAt = status?.endsAt ?? "";
  try {
    const base = siteBase(req);
    if (!base) {
      if (!warned) console.error("[middleware] APP_URL is not set: maintenance and waitlist flags cannot be read");
      warned = true;
      throw new Error("APP_URL not set");
    }
    // R1378: on Render the status API is this same server, so ask it over loopback first. The public address goes
    // out to the CDN and back (165 to 250 ms measured, and it is not edge cached there), which a quiet site paid on
    // nearly every page load, because the last answer is usually over a minute old. Loopback answers in about 10 ms.
    // Anything but a clean answer falls through to the public address, exactly as before.
    const near = loopbackBase();
    const local = near ? await fetch(new URL("/api/maintenance", near), { cache: "no-store", signal: AbortSignal.timeout(400) }).catch(() => null) : null;
    const r = local?.ok ? local : await fetch(new URL("/api/maintenance", base), { cache: "no-store", signal: AbortSignal.timeout(1_500) });
    if (r.ok) {
      const j = await r.json();
      maintenance = !!j.maintenance;
      waitlist = !!j.waitlist;
      // Only plain anchor names get into the cookie.
      hide = Array.isArray(j.hide) ? j.hide.filter((x: unknown) => typeof x === "string" && /^[a-z]{1,20}$/.test(x)).slice(0, 20).join(".") : "";
      endsAt = typeof j.endsAt === "string" ? j.endsAt : "";
    }
  } catch {
    /* status API unreachable: keep the last known state rather than flapping */
  }
  status = { at: Date.now(), maintenance, waitlist, hide, endsAt };
  return status;
}

/** R1378: this server's own address, only where one long-lived process serves both the pages and the API (Render). */
export function loopbackBase(env: Record<string, string | undefined> = process.env) {
  return env.RENDER && /^\d{2,5}$/.test(env.PORT ?? "") ? `http://127.0.0.1:${env.PORT}` : "";
}

// Never build this URL from the request: the Host header is the visitor's to choose, and the answer
// is cached for everyone on this instance. APP_URL is ours; fall back to the request only in dev.
function siteBase(req: NextRequest) {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return process.env.APP_URL || (vercel ? `https://${vercel}` : "") || process.env.RENDER_EXTERNAL_URL || (process.env.NODE_ENV === "production" ? "" : req.nextUrl.origin);
}

/*
 * R1264: strangers must get the maintenance page with a 503, and a rewrite cannot change the rewritten page's status
 * (the render's 200 wins), so middleware fetches the page and answers with it. Cached per instance for 30 s so a busy
 * site does not render it per request. The page's own headers come with it, its CSP included: the HTML carries that
 * nonce. null: fall back to the plain rewrite (200) rather than ever break the maintenance page.
 */
type Page = { at: number; text: string; headers: Headers };
let page: Page | null = null;
async function maintenancePage(req: NextRequest): Promise<Page | null> {
  if (page && Date.now() - page.at < 30_000) return page;
  try {
    const base = siteBase(req);
    if (!base) return null;
    const fwd = new Headers();
    for (const h of ["accept-language", "user-agent"]) {
      const v = req.headers.get(h);
      if (v) fwd.set(h, v);
    }
    // manual: the page redirects to / once maintenance is off, and the home page must never go out as a 503.
    const r = await fetch(new URL("/maintenance", base), { cache: "no-store", redirect: "manual", headers: fwd, signal: AbortSignal.timeout(3_000) });
    if (r.status !== 200 || !(r.headers.get("content-type") ?? "").includes("text/html")) return null;
    page = { at: Date.now(), text: await r.text(), headers: new Headers(r.headers) };
    return page;
  } catch {
    return null;
  }
}

/** 1150: paths no Outlly page uses but vulnerability scanners try all day (Outlly has no PHP, WordPress or dotfiles). */
const SCANNER = /\.(?:php\d?|asp|aspx|jsp|cgi|env|ini|sql|bak|old|swp|yml|yaml|config)$|^\/(?:wp-|wordpress|xmlrpc|cgi-bin|phpmyadmin|pma\/|vendor\/|\.git|\.env|\.aws|\.ssh|\.svn|\.ds_store)/i;
export function isScannerPath(path: string) {
  return SCANNER.test(path);
}

/** A real, signed admin session (not just a cookie being present) bypasses maintenance. */
async function isAdmin(req: NextRequest) {
  const t = req.cookies.get("outly_admin")?.value;
  if (!t) return false;
  try {
    await jwtVerify(t, new TextEncoder().encode((process.env.AUTH_SECRET ?? "") + ":admin"), { algorithms: ["HS256"] });
    return true;
  } catch {
    return false;
  }
}

/** The Android app launches with ?source=twa; carry it through sign-in redirects so the first page that renders knows it's the app. */
export function keepAppSource(req: NextRequest, to: URL) {
  if (req.nextUrl.searchParams.get("source") === APP_SOURCE) to.searchParams.set("source", APP_SOURCE);
  return to;
}

const NOINDEX_HEADER = "noindex, nofollow";

/**
 * 1185: subdomain entry points (lib/hosts.ts). Redirect hosts, api, webhooks and the static hosts answer here, before
 * any site switch is read (API routes and files skip the page pipeline on www too, by the matcher). null: carry on with the normal pipeline (www, apex, previews, localhost, admin pages).
 */
export function hostResponse(req: NextRequest, headers: Headers = req.headers): NextResponse | null {
  const r = routeHost(hostOf(req.headers.get("host") ?? req.nextUrl.host), req.nextUrl.pathname, req.nextUrl.search, {
    APP_URL: process.env.APP_URL,
    ADMIN_HOST: process.env.ADMIN_HOST,
  });
  const noindex = { "x-robots-tag": NOINDEX_HEADER };
  switch (r.kind) {
    case "pass":
    case "serve":
      return null;
    case "redirect":
      return NextResponse.redirect(r.to, 307);
    case "json":
      return NextResponse.json(r.body, { headers: noindex });
    case "notFound":
      return new NextResponse(null, { status: 404, headers: { ...noindex, "cache-control": "public, max-age=300" } });
    case "next": {
      const res = NextResponse.next({ request: { headers } });
      res.headers.set("X-Robots-Tag", NOINDEX_HEADER);
      return res;
    }
    case "rewrite": {
      // r.path always starts with "/api/" (fixed table), so this stays on this deployment.
      const res = NextResponse.rewrite(new URL(r.path + req.nextUrl.search, req.url), { request: { headers } });
      res.headers.set("X-Robots-Tag", NOINDEX_HEADER);
      return res;
    }
  }
}

export async function middleware(req: NextRequest, ev?: NextFetchEvent) {
  // 1150: bots probing for WordPress, PHP and dotfiles get a bare 404 here, before any function (and its CPU) runs.
  if (isScannerPath(req.nextUrl.pathname)) return new NextResponse(null, { status: 404, headers: { "cache-control": "public, max-age=3600" } });
  // R1459: while an admin views as a creator, nothing may be changed. The matcher sends /api here only when that
  // cookie is set (nobody else pays for it). Its mere presence is enough to refuse: a stale or forged one is refused too.
  // The header tells lib/view-as-guard.ts to refuse database writes for this request (the admin console is never marked).
  const viewing = !!req.cookies.get(VIEW_AS_COOKIE);
  if (viewing) {
    const no = viewAsBlock(req.method, req.nextUrl.pathname);
    if (no) return NextResponse.json({ error: no, code: "VIEW_AS" }, { status: 403, headers: { "cache-control": "no-store" } });
    if (req.nextUrl.pathname.startsWith("/api/")) {
      const api = new Headers(req.headers);
      api.delete(VIEW_AS_HEADER);
      if (!isConsolePath(req.nextUrl.pathname)) api.set(VIEW_AS_HEADER, "1");
      // The cdn, media and webhooks hosts keep their own rules (1185): a cookie must not open what they close.
      return hostResponse(req, api) ?? NextResponse.next({ request: { headers: api } });
    }
  }
  // Per-request nonce (1033). Next reads it from the request's CSP header and stamps it on its own inline
  // scripts; the root layout reads x-nonce for ours. Every page answer, rewrites included, carries the policy.
  const nonce = newNonce();
  const csp = buildCsp(nonce);
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.delete(VIEW_AS_HEADER);
  if (viewing && !isConsolePath(req.nextUrl.pathname)) headers.set(VIEW_AS_HEADER, "1");
  headers.set("x-path", req.nextUrl.pathname + req.nextUrl.search); // where a stale session should return to after signing in (1042)
  headers.set("content-security-policy", csp);
  const hosted = hostResponse(req, headers);
  if (hosted) return hosted;
  const t0 = Date.now();
  const seen: { flags: FlagSource } = { flags: "skip" };
  const res = await route(req, headers, ev, seen);
  // Perf: measurable live (devtools, curl -I): time spent here and how the site switches were read.
  res.headers.set("Server-Timing", middlewareTiming(Date.now() - t0, seen.flags));
  // R1264: the served maintenance page keeps its own policy, whose nonce its HTML carries.
  if (!res.headers.has("Content-Security-Policy")) res.headers.set("Content-Security-Policy", csp);
  // R1593: the site's own address, never the request's: behind the proxy that was the container's https://0.0.0.0:10000.
  res.headers.set("Reporting-Endpoints", `csp="${(siteBase(req) || req.nextUrl.origin).replace(/\/+$/, "")}${CSP_REPORT_PATH}"`); // must be absolute
  if (noIndex(req.nextUrl.pathname)) res.headers.set("X-Robots-Tag", NOINDEX_HEADER);
  // The old admin-only notice bar is gone; clear its cookie from browsers that still have it.
  if (req.cookies.get("outlly_af")) res.cookies.delete("outlly_af");
  // Campaign links (Growth page): remember the FIRST utm link a visitor arrived on, for 30 days,
  // so signup can credit the channel. Never overwritten by a later link.
  const src = req.cookies.get(SRC_COOKIE) ? null : sourceFromParams(req.nextUrl.searchParams);
  if (src) res.cookies.set(SRC_COOKIE, src, { path: "/", httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", maxAge: 60 * 60 * 24 * SRC_DAYS });
  // 1147: random first-party device id (DEVICE_COOKIE in lib/subscriptions/signals.ts) so a free trial is once per person.
  // Readable (not httpOnly) so the page can mirror it to localStorage; only its hash is ever stored.
  if (!req.cookies.get("oly_did")) res.cookies.set("oly_did", crypto.randomUUID(), { path: "/", httpOnly: false, sameSite: "lax", secure: req.nextUrl.protocol === "https:", maxAge: 60 * 60 * 24 * 730 });
  // Refer & Earn (1052): a share link is /signup?ref=CODE. Remember the FIRST link for 30 days (a later one
  // never takes the credit), plus a random visitor id so the opened link becomes the friend's row at signup.
  const ref = req.nextUrl.searchParams.get("ref")?.toLowerCase();
  if (ref && isCode(ref) && !req.cookies.get(REF_COOKIE)) {
    const opts = { path: "/", httpOnly: true, sameSite: "lax" as const, secure: req.nextUrl.protocol === "https:", maxAge: 60 * 60 * 24 * REF_DAYS };
    res.cookies.set(REF_COOKIE, ref, opts);
    res.cookies.set(REF_VISITOR, crypto.randomUUID(), opts);
  }
  return res;
}

/*
 * A Google sign-in started in the Android app runs in a Custom Tab. When it ends on an error page
 * (/login?google_error, or the waitlist) instead of the usual way back, send it to the app anyway, so the
 * creator isn't left in the browser. Mirrors APP_CH_COOKIE / APP_RETURN_PATH in lib/app-handoff.ts.
 */
export function appBounce(req: NextRequest) {
  if (!req.cookies.get("ol_app_ch")?.value) return null;
  const { pathname, searchParams } = req.nextUrl;
  const stuck = ((pathname === "/login" || pathname === "/signup") && searchParams.has("google_error")) || (pathname === "/waitlist" && searchParams.get("from") === "google");
  if (!stuck) return null;
  const u = new URL("/api/app/return", req.url);
  u.searchParams.set("next", pathname + req.nextUrl.search);
  return NextResponse.redirect(u);
}

async function route(req: NextRequest, headers: Headers, ev: NextFetchEvent | undefined, seen: { flags: FlagSource }) {
  const { pathname } = req.nextUrl;
  const pass = () => NextResponse.next({ request: { headers } });
  const bounce = appBounce(req);
  if (bounce) return bounce;
  if (JUNK_PATH.test(pathname)) return pass();
  const alias = SECTION_ALIASES[pathname];
  if (alias) return NextResponse.redirect(new URL(alias, req.url), 308);
  const adminArea = pathname === "/admin" || pathname.startsWith("/admin/");
  const read = adminArea ? null : await siteFlags(req, ev);
  if (read) seen.flags = read.src;
  const flags = read?.use ?? null;
  let remember = true;
  const hint = (q: NextRequest, res: NextResponse, a: boolean) => syncHints(q, res, a, read ? read.sure : status, remember);
  const token = req.cookies.get("studio_session")?.value;
  let authed = false;
  if (token) {
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(process.env.AUTH_SECRET ?? ""), { algorithms: ["HS256"] });
      authed = payload.p === undefined; // R1520: a purpose-bound token (2FA halfway) is not a session
      remember = payload.rm !== 0;
    } catch {
      authed = false;
    }
  }
  // R1459: an admin viewing as a creator reaches the studio without a sign-in cookie of their own (the studio checks the rest).
  if (!authed && (await readViewAs(req.cookies.get(VIEW_AS_COOKIE)?.value, process.env.AUTH_SECRET ?? ""))) authed = true;
  // Maintenance on (10-13): members keep using the whole site and keep posting. Everyone else sees the
  // maintenance page, except sign-in (so a member can get back in) and the legal pages it links to.
  // No account can be created while it is on, and the APIs re-check the member's join date.
  // R1458: a short link (/l/<code>) in a published post keeps working; if the database is away it goes to the home page.
  if (flags?.maintenance && !authed && !MAINTENANCE_OPEN.includes(pathname) && !pathname.startsWith("/l/") && !(await isAdmin(req))) {
    const seconds = retryAfterSeconds(flags.endsAt);
    if (!wantsHtml(req.method, req.headers.get("accept"))) {
      return NextResponse.json({ error: "maintenance" }, { status: 503, headers: { "retry-after": String(seconds), "cache-control": "no-store" } });
    }
    const p = await maintenancePage(req);
    if (p) return new NextResponse(req.method === "HEAD" ? null : p.text, { status: 503, headers: wrapHeaders(p.headers, seconds) });
    const res = NextResponse.rewrite(new URL("/maintenance", req.url), { request: { headers } });
    res.headers.set("cache-control", "no-store");
    return res;
  }
  if (flags?.maintenance && authed && pathname === "/maintenance" && !req.nextUrl.searchParams.has("preview")) return hint(req, NextResponse.redirect(new URL("/home", req.url)), authed);
  // R1457: a creator's link-in-bio page, /@handle, is public in waitlist mode too (it is their page, not a sign-up
  // page). Served by app/bio/[handle]; a typed /bio/<handle> or /@Name goes to the one lowercase /@handle address.
  const bio = bioRoute(pathname);
  if (bio?.kind === "redirect") return NextResponse.redirect(new URL(bio.to + req.nextUrl.search, req.url), 308);
  if (bio) return NextResponse.rewrite(new URL(bio.to + req.nextUrl.search, req.url), { request: { headers } });
  // Waitlist on: any other public page sends signed-out visitors to the waitlist. People who already
  // have an account keep working: /login stays open, and a signed-in creator is never bounced out
  // of the studio (the signup API still refuses strangers on its own).
  if (flags?.waitlist && !authed && pathname !== "/login" && !WAITLIST_OPEN.includes(pathname) && !WAITLIST_PREFIX.some((p) => pathname.startsWith(p))) {
    const invited = pathname === "/signup" && (req.nextUrl.searchParams.has("invite") || (req.nextUrl.searchParams.get("next") ?? "").startsWith("/team/accept"));
    if (!invited) return hint(req, NextResponse.redirect(new URL("/waitlist", req.url)), authed);
  }
  // Admin has its own session. Middleware only checks the cookie is there; every admin page
  // and API re-verifies the signature, the role and the password fingerprint on the server.
  if (pathname === "/admin/login") return pass();
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    if (req.cookies.get("outly_admin")?.value) return pass();
    const u = new URL("/admin/login", req.url);
    // R1207: the query goes with it, so tapping a support push while signed out still lands on that conversation
    // (/admin/live-assist?s=<request>) after signing in.
    if (pathname !== "/admin") u.searchParams.set("next", pathname + (req.nextUrl.search || ""));
    return NextResponse.redirect(u);
  }
  if (OPEN.includes(pathname) || OPEN_PREFIX.some((p) => pathname.startsWith(p))) return hint(req, pass(), authed);
  // Waitlist on: the signup page becomes the waitlist. Emailed invitees (?invite), teammates
  // accepting an invite and admins still reach it; the signup API re-checks every one of them.
  if (!authed && pathname === "/signup" && flags?.waitlist) {
    const sp = req.nextUrl.searchParams;
    const through = sp.has("invite") || (sp.get("next") ?? "").startsWith("/team/accept") || (await isAdmin(req));
    if (!through) return hint(req, NextResponse.redirect(new URL("/waitlist", req.url)), authed);
  }
  if (!authed && !AUTH_PAGES.includes(pathname) && needsSession(pathname)) {
    const u = new URL("/login", req.url);
    u.searchParams.set("next", pathname + req.nextUrl.search);
    return hint(req, NextResponse.redirect(keepAppSource(req, u)), authed);
  }
  if (authed && AUTH_PAGES.includes(pathname)) return hint(req, NextResponse.redirect(keepAppSource(req, new URL("/home", req.url))), authed);
  return hint(req, pass(), authed);
}

export const config = {
  // Pages only. API routes do their own auth and return JSON 401s.
  // 1143: opengraph-image / twitter-image are generated share images with no file extension. Waitlist mode sent
  // them to /waitlist, so shared links had no preview picture and Search Console listed the image as a page.
  // 1185: on the api, webhooks and static hosts every path runs the middleware (lib/hosts.ts ALL_PATH_HOSTS), so
  // cdn.outlly.com/api/files is a 404 and webhooks.outlly.com/meta reaches its route. Literals only: Next reads this statically.
  matcher: [
    "/((?!api|ingest|_next/static|_next/image|favicon.ico|opengraph-image|twitter-image|\\.well-known|.*\\.(?:svg|png|jpg|gif|webp|ico|txt|xml|js|css|woff2?|html|webmanifest)$).*)",
    { source: "/:path*", has: [{ type: "host", value: "(?:api|webhooks|media|cdn)\\.outlly\\.com" }] },
    // R1459: the API too, but only for a browser carrying an admin's View as cookie (writes are refused there).
    { source: "/api/:path*", has: [{ type: "cookie", key: "outly_viewas" }] },
  ],
};
