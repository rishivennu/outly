import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { isCredentialPlatform, isPlatform } from "@/lib/domain";
import { formConnectAllowed, getPublisher, hasCredentials, loadKeys, practiceAllowed } from "@/lib/social/registry";
import { fbCommentsOn, fbInsightsOn, insightsOn, instagramIdLooksLikeMetaAppId, linkedinPagesReady } from "@/lib/social/keys";
import { isOrgAccount } from "@/lib/social/linkedin";
import { db } from "@/lib/db";
import { getAdmin } from "@/lib/admin/auth";
import { safeReturnTo, saveOAuthState } from "@/lib/oauth-state";
import { isNativeUA } from "@/lib/app-mode";
import { APP_AUTH_PAGE, appErrorLink, handoffActive } from "@/lib/app-handoff";
import { ACCOUNT_ID, parseIntent } from "@/lib/connect-decision";

export const dynamic = "force-dynamic";

/** Step 1 of OAuth 2.0: we redirect to the platform. We never see the creator's password. */
export async function GET(req: NextRequest, props: { params: Promise<{ platform: string }> }) {
  const params = await props.params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(handoffActive(req) ? appErrorLink("expired", "state") : new URL("/login", env.APP_URL));
  if (!isPlatform(params.platform)) return NextResponse.json({ error: "Unknown platform" }, { status: 404 });
  // Inside a teammate's workspace `user` is the OWNER, so connecting here would replace the owner's
  // channel with the teammate's. Only the owner manages connected accounts.
  if (user.role !== "owner") {
    const back = new URL(safeReturnTo(req.nextUrl.searchParams.get("returnTo")), env.APP_URL);
    back.searchParams.set("connect_error", params.platform);
    back.searchParams.set("reason", "owner_only");
    return NextResponse.redirect(back);
  }
  await loadKeys();
  // R1426/R1427: Bluesky and Telegram connect with a form on the Accounts page. Rehearsal mode doesn't open a switched-off one.
  if (isCredentialPlatform(params.platform)) {
    if (!formConnectAllowed(params.platform, (await getAdmin())?.role === "super")) {
      const back = new URL(safeReturnTo(req.nextUrl.searchParams.get("returnTo")), env.APP_URL);
      back.searchParams.set("connect_error", params.platform);
      back.searchParams.set("reason", "not_configured");
      return NextResponse.redirect(back);
    }
    const form = new URL("/accounts", env.APP_URL);
    form.searchParams.set("connect", params.platform);
    return NextResponse.redirect(form);
  }
  // No keys and not in rehearsal mode: say so plainly instead of handing out a pretend account.
  if (!hasCredentials(params.platform) && !practiceAllowed()) {
    const back = new URL(safeReturnTo(req.nextUrl.searchParams.get("returnTo")), env.APP_URL);
    back.searchParams.set("connect_error", params.platform);
    back.searchParams.set("reason", "not_configured");
    return NextResponse.redirect(back);
  }
  // Sending the creator to instagram.com with the Meta App ID only ends on "Invalid platform app". Say why instead.
  if (params.platform === "instagram" && instagramIdLooksLikeMetaAppId()) {
    const back = new URL(safeReturnTo(req.nextUrl.searchParams.get("returnTo")), env.APP_URL);
    back.searchParams.set("connect_error", "instagram");
    back.searchParams.set("reason", "wrong_app_id");
    return NextResponse.redirect(back);
  }
  // In the Android app: Meta, Google and others refuse to sign in inside a WebView. Finish this in a Custom Tab.
  if (isNativeUA(req.headers.get("user-agent"))) {
    const to = new URL(APP_AUTH_PAGE, env.APP_URL);
    to.searchParams.set("to", req.nextUrl.pathname + req.nextUrl.search);
    return NextResponse.redirect(to);
  }
  const redirectUri = `${env.APP_URL}/api/accounts/${params.platform}/callback`;
  // 1095: ?intent=reconnect&expect=<account id> (the Reconnect button on one account), ?intent=new or ?add=1
  // ("Connect a different account": ask for a fresh sign-in where the platform can), else "auto".
  const sp = req.nextUrl.searchParams;
  const intent = parseIntent(sp.get("intent"), sp.get("add"));
  const expect = intent === "reconnect" && ACCOUNT_ID.test(sp.get("expect") ?? "") ? sp.get("expect") : null;
  // R1401: company pages sign in through the second LinkedIn app, and so does a Reconnect on a page account.
  const pageAccount = params.platform === "linkedin" && !!expect && isOrgAccount((await db.socialAccount.findFirst({ where: { id: expect, userId: user.id }, select: { platformUserId: true } }))?.platformUserId ?? "");
  const kind = params.platform === "linkedin" && (sp.get("kind") === "page" || pageAccount) ? ("page" as const) : undefined;
  if (kind && !linkedinPagesReady()) {
    const back = new URL(safeReturnTo(sp.get("returnTo")), env.APP_URL);
    back.searchParams.set("connect_error", "linkedin");
    back.searchParams.set("reason", "not_configured");
    return NextResponse.redirect(back);
  }
  // R1401: Instagram otherwise continues as whoever is signed in, so a Reconnect on one account lands on another.
  const fresh = intent === "new" || sp.get("fresh") === "1" || (params.platform === "instagram" && !!expect);
  // R1199: while the insights switch is off, a signed-in super admin is still asked for Instagram insights. Their own
  // account has a role on the Meta app, so the login works for them, and nobody else's login changes.
  // R1463: never for LinkedIn. It has no app roles: a scope it has not approved fails every sign-in, a super admin's too.
  const insights = params.platform === "instagram" && !insightsOn() && (await getAdmin())?.role === "super";
  // R1462: the same for Facebook Page comments while their switch is off.
  const comments = params.platform === "facebook" && !fbCommentsOn() && (await getAdmin())?.role === "super";
  // R1481: and for Facebook Page insights (read_insights), so the review recording can show them.
  const fbInsights = params.platform === "facebook" && !fbInsightsOn() && (await getAdmin())?.role === "super";
  const start = await getPublisher(params.platform).connect(redirectUri, { fresh, ...(insights ? { insights: true } : {}), ...(fbInsights ? { insights: true } : {}), ...(comments ? { comments: true } : {}), ...(kind ? { kind } : {}) });
  await saveOAuthState(params.platform, { state: start.state, verifier: start.codeVerifier, returnTo: safeReturnTo(sp.get("returnTo")), intent, expect, ...(kind ? { kind } : {}) });
  return NextResponse.redirect(start.url);
}
