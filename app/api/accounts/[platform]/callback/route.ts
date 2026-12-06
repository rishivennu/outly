import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser, isHandoffSession } from "@/lib/auth";
import { APP_CH_COOKIE, APP_RETURN_PATH, appErrorLink, handoffActive, holdConnect, validChallenge } from "@/lib/app-handoff";
import { saveConnectedAccount } from "@/lib/accounts";
import { holdChoice, holdPick, knownAccounts, resolveConnect } from "@/lib/connect-choice";
import { googleMayLink } from "@/lib/connect-decision";
import { entitlements } from "@/lib/billing/entitlements";
import { isMultiAccount } from "@/lib/billing/plan-rules";
import { env } from "@/lib/env";
import { isPlatform } from "@/lib/domain";
import { getPublisher, loadKeys } from "@/lib/social/registry";
import { takeOAuthState } from "@/lib/oauth-state";
import { invalidateDashboards } from "@/lib/live";
import { beginSignIn } from "@/lib/otp/two-factor";
import { signInWithGoogle } from "@/lib/auth-provider";
import { HttpError, clientIp } from "@/lib/http";
import { attachReferral } from "@/lib/referral";
import { attachSource } from "@/lib/growth/source";
import { captureSignal } from "@/lib/subscriptions/signals";
import { YouTubePublisher, googleIdentity } from "@/lib/social/youtube";
import { connectDetail, connectReason } from "@/lib/social/connect-reason";

export const dynamic = "force-dynamic";

/** Step 2: verify state (CSRF), exchange code, store tokens encrypted. */
export async function GET(req: NextRequest, props: { params: Promise<{ platform: string }> }) {
  const params = await props.params;
  if (!isPlatform(params.platform)) return NextResponse.json({ error: "Unknown platform" }, { status: 404 });
  const p = params.platform;
  await loadKeys();
  const pending = await takeOAuthState(p, req.nextUrl.searchParams.get("state"));
  if (pending?.mode === "login" && p === "youtube") return googleSignIn(req, pending.returnTo, pending.remember);
  const user = await getCurrentUser();
  // A Google sign-in whose state cookie is gone (other tab, expired after 10 min, or started on another
  // domain than APP_URL) used to drop the visitor on /login with no word of what happened. Say it.
  if (!user && !pending && p === "youtube") return NextResponse.redirect(new URL(`/login?google_error=${req.nextUrl.searchParams.get("error") === "access_denied" ? "access_denied" : "state"}`, env.APP_URL));
  if (!user) return NextResponse.redirect(handoffActive(req) ? appErrorLink("expired", "state") : new URL("/login", env.APP_URL));
  const back = (q: string) => NextResponse.redirect(new URL(`${pending?.returnTo ?? "/accounts"}${(pending?.returnTo ?? "").includes("?") ? "&" : "?"}${q}`, env.APP_URL));
  // R1402: only the Accounts page can ask "which account?". A connect started on Inbox, Analytics or Create came
  // back with ?choose= to a page that can't read it, and the sign-in was silently lost. Every question goes there.
  const ask = (choose: string, notice: string) => NextResponse.redirect(new URL(`/accounts?choose=${choose}${notice}`, env.APP_URL));
  if (!pending) return back(`connect_error=${p}&reason=state`);
  if (user.role !== "owner") return back(`connect_error=${p}&reason=owner_only`);
  // 1086: a browser signed in by an app start link may only connect through the app's own flow, which holds
  // the account until the app that started it finishes. A link someone sent can't attach an account to them.
  const fromApp = pending.returnTo.startsWith(APP_RETURN_PATH);
  const ch = req.cookies.get(APP_CH_COOKIE)?.value;
  if ((await isHandoffSession()) && (!fromApp || !validChallenge(ch))) return back(`connect_error=${p}&reason=state`);
  const code = req.nextUrl.searchParams.get("code");
  if (!code) return back(`connect_error=${p}&reason=${encodeURIComponent(req.nextUrl.searchParams.get("error") ?? "denied")}`);
  try {
    const raw = await getPublisher(p).completeConnect(code, `${env.APP_URL}/api/accounts/${p}/callback`, pending.verifier, pending.kind ? { kind: pending.kind } : undefined);
    const notice = raw.declined?.length ? "&notice=dm_scope" : "";
    const intent = pending.intent ?? "auto";
    // R1401: a sign-in that runs several Facebook Pages or LinkedIn company pages lets the creator pick one. A Reconnect
    // on one account already named it, and the app's own finish step still picks by the 1095 rules.
    if (raw.alternatives?.length && !(intent === "reconnect" && pending.expect) && !(fromApp && validChallenge(ch))) {
      return ask(await holdPick({ uid: user.id, platform: p, raw, intent }), notice);
    }
    // 1095: which account came back, and whether it may be saved without asking. An account seen here before,
    // or one that would replace the current account, waits for the creator's answer on the Accounts page.
    const { prof, decision } = await resolveConnect(user.id, p, raw, intent, pending.expect);
    if (fromApp && validChallenge(ch)) {
      // The app's own finish step decides again (and asks the same question) once the app holds the verifier.
      const hold = await holdConnect({ uid: user.id, ch, platform: p, prof, intent, expect: pending.expect ?? null });
      return back(`connected=${p}${notice}&hold=${hold}`);
    }
    if (decision.kind !== "save") {
      const choose = await holdChoice({ uid: user.id, platform: p, prof, decision });
      return ask(choose, notice);
    }
    try {
      await saveConnectedAccount(user.id, p, prof);
    } catch (e) {
      // Another account landed on this platform between the decision and the save: ask, don't fail.
      if (!(e instanceof HttpError && e.code === "REPLACE_NEEDED")) throw e;
      const again = await resolveConnect(user.id, p, prof, intent, pending.expect);
      if (again.decision.kind === "save") throw e;
      return ask(await holdChoice({ uid: user.id, platform: p, prof: again.prof, decision: again.decision }), notice);
    }
    invalidateDashboards(user.id);
    return back(`connected=${p}${notice}`);
  } catch (e) {
    console.error("[oauth callback]", p, e, (e as { technical?: string }).technical ?? "");
    const res = back(`connect_error=${p}&reason=${connectReason(e)}`);
    // The exact step and the platform's own words, for the Accounts page (1031e). A cookie, not the URL,
    // so a crafted link can't put words in our mouth; it lives two minutes and the page deletes it.
    res.cookies.set("outlly-connect-detail", connectDetail(e), { path: "/", maxAge: 120, sameSite: "lax", secure: env.APP_URL.startsWith("https"), httpOnly: false });
    return res;
  }
}

/** Continue with Google: sign in (or create the studio), then link the YouTube channel if there is one. */
async function googleSignIn(req: NextRequest, returnTo: string, remember?: boolean) {
  const fail = (reason: string) => NextResponse.redirect(new URL(`/login?google_error=${encodeURIComponent(reason)}`, env.APP_URL));
  const code = req.nextUrl.searchParams.get("code");
  if (!code) return fail(req.nextUrl.searchParams.get("error") ?? "denied");
  const yt = new YouTubePublisher();
  try {
    const tok = await yt.exchange(code, `${env.APP_URL}/api/accounts/youtube/callback`);
    const who = await googleIdentity(tok.access_token);
    if (!who.email || who.email_verified === false) return fail("unverified");
    const user = await signInWithGoogle({ email: who.email, name: who.name, picture: who.picture }, { adult: req.cookies.get("outlly_adult")?.value === "1" });
    if (user.created) await attachReferral(user.id, clientIp(req)).catch((e) => console.error("[referral] attach", e));
    if (user.created) await attachSource(user.id).catch((e) => console.error("[growth] source", e));
    if (user.created) await captureSignal({ req, userId: user.id, event: "signup" }).catch((e) => console.error("[subs] signup signal", e)); // 1147
    // Authenticator on: Google was the first step only. No session (and no channel link) until the app code.
    if ((await beginSignIn(user.id, "other", { remember })).twoFactor) {
      const half = new URL("/login", env.APP_URL);
      half.searchParams.set("step", "2fa");
      if (returnTo && returnTo !== "/home") half.searchParams.set("next", returnTo);
      return NextResponse.redirect(half);
    }
    const channel = await yt.channelProfile(tok).catch((e) => {
      console.error("[google sign-in] channel", e);
      return undefined;
    });
    // 1095: signing in links the channel only when nothing needs asking. A channel the creator disconnected
    // stays disconnected, and a different channel never replaces the one already connected.
    const link = channel ? googleMayLink(await knownAccounts(user.id, "youtube"), channel.platformUserId, isMultiAccount(await entitlements(user.id))) : false;
    if (channel && link) {
      await saveConnectedAccount(user.id, "youtube", channel);
      invalidateDashboards(user.id);
    }
    const dest = new URL(returnTo, env.APP_URL);
    if (user.created) dest.searchParams.set("welcome", "1");
    if (channel && link) dest.searchParams.set("connected", "youtube");
    else if (!channel) dest.searchParams.set("notice", channel === null ? "no_channel" : "channel_later");
    return NextResponse.redirect(dest);
  } catch (e) {
    // Waitlist on and this Google account has no invite yet: send them to join the line.
    if (e instanceof HttpError && e.code === "waitlist") return NextResponse.redirect(new URL("/waitlist?from=google", env.APP_URL));
    // Maintenance: members still get in (they already have an account), but no new account is made.
    if (e instanceof HttpError && e.code === "maintenance") return fail("maintenance");
    // New account without the 18+ box ticked: back to signup, where the box is.
    if (e instanceof HttpError && e.code === "age") return NextResponse.redirect(new URL("/signup?google_error=age", env.APP_URL));
    console.error("[google sign-in]", e, (e as { technical?: string }).technical ?? "");
    return fail(googleReason(e));
  }
}

/**
 * Turn Google's token-endpoint answer into a reason the login page can explain, so the screen says
 * which setting is wrong instead of a generic "couldn't finish the handshake".
 */
function googleReason(e: unknown) {
  const t = `${(e as { technical?: string })?.technical ?? ""} ${(e as Error)?.message ?? ""}`;
  if (/invalid_client|unauthorized_client/i.test(t)) return "config"; // client ID / secret pair wrong or for another project
  if (/redirect_uri_mismatch/i.test(t)) return "redirect";
  if (/invalid_grant/i.test(t)) return "state"; // code already used or expired: start again
  if (/prisma|database|ECONNREFUSED|P10\d\d|P20\d\d/i.test(t)) return "server";
  return "exchange";
}

