"use client";
import { fmtHandle } from "@/lib/handle";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { ArrowLeftRight, ArrowRight, BarChart3, Building2, Check, CircleAlert, History, KeyRound, Lock, RefreshCw, Unplug } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PLATFORM_HALO } from "@/components/shared/PlatformIcon";
import { Collectible, useTilt } from "@/components/shared/Collectible";
import { useToast } from "@/components/shared/Toast";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Icon3D, type IconName } from "@/components/brand/Icon3D";
import { api, ApiError } from "@/lib/client/api";
import { EXTRA_PLATFORMS, isCredentialPlatform, PLATFORM_META, PLATFORMS, type Platform } from "@/lib/domain";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { cn } from "@/lib/utils";
import type { AccountView } from "@/lib/services";
import type { ChoiceView } from "@/lib/connect-choice";
import { connectHref, SWITCH_HELP } from "@/lib/social/switch-help";
import { REVOCABLE_PLATFORMS } from "@/lib/social/revocable";
import { connectFailLine, NOT_PROFESSIONAL_COPY } from "@/lib/social/connect-reason";
import type { PlatformAvailability } from "@/lib/marketing/product";
import { ConnectChoiceDialog, SwitchGuideDialog } from "./ConnectChoiceDialog";
import { CredentialConnect } from "./CredentialConnect";
import { AccountAvatar } from "./AccountAvatar";

/** A disconnected account (1095): only its name, so the page can offer to bring it back. */
export interface PreviousAccount {
  id: string;
  platform: Platform;
  username: string;
}

const RIM: Record<Platform, string> = { instagram: "330 90% 66%", youtube: "2 95% 64%", x: "222 95% 66%", tiktok: "178 85% 55%", threads: "0 0% 80%", facebook: "214 95% 64%", linkedin: "201 85% 58%", bluesky: "211 95% 64%", telegram: "200 80% 58%" };

/** The 3D marker shows the connection at a glance; the badge next to it states the exact status. */
const STATE_ICON: Record<"connected" | "needs_reconnect" | "disconnected", IconName> = { connected: "connected", needs_reconnect: "reconnect", disconnected: "disconnected" };

const BLURB: Record<Platform, string> = {
  instagram: "Connect an Instagram Business or Creator account. Switching is free in the Instagram app.",
  youtube: "Connect a YouTube channel to publish Shorts.",
  x: "Publish text, photos or video.",
  tiktok: "Vertical video publishing requires platform approval.",
  threads: "Connect a Threads profile.",
  facebook: "Connect a Facebook Page you manage. Personal profiles aren’t supported.",
  linkedin: "Connect your personal LinkedIn profile.",
  bluesky: "Posts up to 300 characters, with photos or video.",
  telegram: "Posts straight to your Telegram channel.",
};

/** R1401: "Threads' own page", not "Threads's". */
export const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/** R1426/R1427: `form` = this platform connects by typing credentials (Bluesky, Telegram), not by an OAuth sign-in. */
export type ConnectSetup = Record<Platform, { oauth: boolean; token: boolean; form?: boolean; practice?: boolean }>;

const ERRORS: Record<string, (name: string) => string> = {
  not_configured: (n) => `${n} isn't set up on this server yet, so there's nothing to connect to.`,
  access_denied: (n) => `${n} didn't give access. Try again and allow everything Outlly asks for: it needs each one to post for you.`,
  state: () => "That sign-in took too long or came from another tab. Let's start it again.",
  exchange: (n) => `${n} signed you in, but the last step failed. What ${n} said is shown on this page.`,
  config: (n) => `${n} turned this server away: its app ID or secret doesn't match the ${n} app. Ask the admin to check both in Admin > Social platforms.`,
  redirect: (n) => `${n} doesn't know this site's return address yet. The admin needs to copy the callback URL from Admin > Social platforms into the ${n} app's OAuth redirect URIs, exactly as shown.`,
  server: () => "You signed in fine, but we couldn't save the connection on our side. Give it a minute and try again.",
  no_channel: () => "That Google account doesn't have a YouTube channel yet. Create one on youtube.com (it takes a minute), then connect again.",
  wrong_app_id: () => "Instagram login isn't set up right on this server yet (it has the Facebook app ID, not the Instagram one). Connect with a token below for now, or ask the admin to fix it in Admin > Social platforms.",
  account_limit: () => "Your plan's connected accounts are all in use. Disconnect one, or upgrade in Billing to add more.",
  platform_limit: () => "Your plan connects a set number of platforms and they're all in use. Disconnect one, or upgrade in Billing to post everywhere.",
  brand_limit: (n) => `Your plan's brands are all in use on ${n}. Disconnect one, add a brand pack, or upgrade in Billing.`,
  owner_only: (n) => `Only the workspace owner can connect ${n}. Ask them to connect it, or switch to your own studio.`,
  replace_needed: (n) => `Another ${n} account is connected, and your plan has room for one. Nothing was replaced. Connect again and choose Replace if that's what you want.`,
  denied: (n) => `You closed the ${n} sign-in before it finished, so nothing changed.`,
  no_org: () => "That LinkedIn login isn't an admin of any company page. Ask a page admin to add you, or sign in with the admin's account.",
  yt_scopes: () => "Google connected, but the YouTube boxes were left unticked, so Outlly can't post. Connect again and tick the YouTube permissions.",
  not_professional: () => NOT_PROFESSIONAL_COPY,
};

export function AccountsView({ initial, previous: initialPrevious = [], setup, accountLimit = 0, brands = 0, platformLimit = 0, linkedinPages = false, linkedinPagesNote, xPublishing = true, availability }: { initial: AccountView[]; previous?: PreviousAccount[]; setup: ConnectSetup; accountLimit?: number; brands?: number; platformLimit?: number; linkedinPages?: boolean; linkedinPagesNote: string; xPublishing?: boolean; availability: Record<Platform, PlatformAvailability> }) {
  const [accounts, setAccounts] = useState(initial);
  const [previous, setPrevious] = useState(initialPrevious);
  // 1095: the question after a sign-in that found a known account (or one that would replace the current one).
  const [choice, setChoice] = useState<ChoiceView | null>(null);
  const [choiceBusy, setChoiceBusy] = useState(false);
  // "Use a different account" on a platform with no account picker: say how first, then go.
  const [guide, setGuide] = useState<{ platform: Platform; href: string } | null>(null);
  // 1037: a plan with an account limit (Pro Multi-Account Manager) keeps several accounts per platform.
  const multi = accountLimit > 0 || brands > 1;
  const room = multi && (accountLimit === 0 || accounts.length < accountLimit);
  const [confirm, setConfirm] = useState<{ platform: Platform; id?: string; name: string } | null>(null);
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const [fail, setFail] = useState<{ name: string; detail: string } | null>(null);
  const errorReason = params.get("connect_error") === "youtube" ? params.get("reason") : null;
  const tilt = useTilt(12);
  const liveNow = useLivePlatforms();
  // R1426/R1427: a platform switched off is not live, but a super admin may still use its form, so its card shows.
  const live = PLATFORMS.filter((p) => liveNow.includes(p) || setup[p].form);
  const soon = EXTRA_PLATFORMS.filter((p) => !live.includes(p));
  const formPlatforms = live.filter((p) => setup[p].form);
  // R1426/R1427: which card has its connect form open. `?connect=<id>` (where the connect route sends these two) opens it.
  const [formOpen, setFormOpen] = useState<Platform | null>(() => {
    const c = params.get("connect");
    return c && isCredentialPlatform(c) ? c : null;
  });

  useEffect(() => {
    const c = params.get("connected");
    const e = params.get("connect_error");
    const ch = params.get("choose");
    if (ch && /^[0-9a-f-]{36}$/.test(ch)) {
      api<{ choice: ChoiceView }>(`/api/accounts/choice/${ch}`)
        .then((r) => setChoice(r.choice))
        .catch((x) => toast(x instanceof ApiError ? x.message : "That sign-in couldn't be finished. Connect again.", "info"));
    }
    if (c && (PLATFORMS as readonly string[]).includes(c)) {
      if (params.get("notice") === "dm_scope") toast(`${PLATFORM_META[c as Platform].name} is connected, but messages were left unticked, so DMs won't arrive in your Inbox. To get them, reconnect and keep "Manage messages" ticked.`, "info");
      else toast(`${PLATFORM_META[c as Platform].name} is connected. Ready to publish.`);
    }
    if (e) {
      const name = (PLATFORMS as readonly string[]).includes(e) ? PLATFORM_META[e as Platform].name : "The platform";
      const reason = params.get("reason") ?? "";
      toast(connectFailLine(e, reason, (ERRORS[reason] ?? (() => "That connection didn't go through. Let's try again."))(name), !!ERRORS[reason]), "info");
      const m = /(?:^|;\s*)outlly-connect-detail=([^;]*)/.exec(document.cookie);
      if (m) {
        // R1480: a personal Instagram account is not an app-key problem, so the "send this line" box stays shut.
        if (reason !== "not_professional") {
          try {
            setFail({ name, detail: decodeURIComponent(m[1]).slice(0, 240) });
          } catch {}
        }
        document.cookie = "outlly-connect-detail=; path=/; max-age=0";
      }
    }
    const f = params.get("connect");
    if (f && isCredentialPlatform(f)) document.getElementById(f)?.scrollIntoView({ block: "center" });
    if (c || e || ch || f) router.replace("/accounts");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [busy, setBusy] = useState(false);
  // Messages left unticked on a sign-in that waits for an answer: say so once the creator saves it.
  const [dmScope] = useState(() => params.get("choose") !== null && params.get("notice") === "dm_scope");
  const prev = (p: Platform) => previous.filter((x) => x.platform === p && !accounts.some((a) => a.id === x.id)).slice(-3);

  /** "Connect a different account": straight to the platform where it has a picker, through the guide where it doesn't. */
  const startDifferent = (p: Platform, o: { intent?: "new" | "reconnect"; expect?: string } = { intent: "new" }) => {
    const href = connectHref(p, { ...o, fresh: true });
    if (SWITCH_HELP[p].picker) window.location.assign(href);
    else setGuide({ platform: p, href });
  };

  const answer = async (body: { action: "save" | "discard" | "pick"; id?: string }) => {
    if (!choice) return null;
    setChoiceBusy(true);
    try {
      return await api<{ account?: AccountView; replaced?: string[]; choice?: ChoiceView }>(`/api/accounts/choice/${choice.id}`, { method: "POST", json: body });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : "Something got in the way. Connect again.", "error");
      return null;
    } finally {
      setChoiceBusy(false);
    }
  };
  // R1401: close the dialog in the same update that puts the saved account on its card, never before it.
  const onChoiceSave = async (pickId?: string) => {
    const r = await answer(pickId ? { action: "pick", id: pickId } : { action: "save" });
    if (r?.choice) return setChoice(r.choice); // something changed while the question was open: ask again
    setChoice(null);
    if (!r?.account) return;
    const acc = r.account;
    const gone = new Set(r.replaced ?? []);
    setPrevious((pv) => [...pv.filter((x) => x.id !== acc.id), ...accounts.filter((x) => gone.has(x.id)).map((x) => ({ id: x.id, platform: x.platform, username: x.username }))]);
    setAccounts((all) => [...all.filter((x) => x.id !== acc.id && !gone.has(x.id)), acc]);
    if (dmScope) toast(`${PLATFORM_META[acc.platform].name} ${fmtHandle(acc.username)} is connected, but messages were left unticked, so DMs won't arrive in your Inbox. To get them, reconnect and keep "Manage messages" ticked.`, "info");
    else toast(`${PLATFORM_META[acc.platform].name} ${fmtHandle(acc.username)} is connected. Ready to publish.`);
    router.refresh();
  };
  const onChoiceOther = async () => {
    const c = choice;
    if (!c) return;
    await answer({ action: "discard" });
    setChoice(null);
    const d = c.decision;
    if (d.kind === "replace") return toast(`Nothing changed. ${PLATFORM_META[c.platform].name} stays connected as before.`, "info");
    // Mismatch: they wanted the account they pressed Reconnect on. Otherwise: a different one.
    startDifferent(c.platform, d.kind === "mismatch" ? { intent: "reconnect", expect: d.expected.id } : { intent: "new" });
  };

  const disconnect = async ({ platform: p, id, name }: { platform: Platform; id?: string; name: string }) => {
    setBusy(true);
    try {
      await api(`/api/accounts/${p}${id ? `?id=${encodeURIComponent(id)}` : ""}`, { method: "DELETE" });
      const gone = accounts.filter((x) => (id ? x.id === id : x.platform === p));
      setAccounts((a) => a.filter((x) => (id ? x.id !== id : x.platform !== p)));
      setPrevious((pv) => [...pv.filter((x) => !gone.some((g) => g.id === x.id)), ...gone.map((x) => ({ id: x.id, platform: x.platform, username: x.username }))]);
      setConfirm(null);
      toast(`${name} is disconnected. Its keys are deleted; its posts and numbers stay.`, "info");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Something got in the way.", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-frame pb-16 pt-8 lg:pt-14">
      <p className="eyebrow mb-3 pwa:hidden">Connected accounts</p>
      <h1 className="display st-title max-w-3xl">Where should we send your content?</h1>
      <p className="mt-4 max-w-xl text-muted-foreground pwa:hidden">
        {formPlatforms.length ? (
          `You sign in on each platform's own page, so we never see your password. ${names(formPlatforms)} ${formPlatforms.length === 1 ? "works" : "work"} the other way round: you paste a key you made for Outlly and can revoke any time, never your password. Practice accounts do not publish to the platform.`
        ) : (
          <>You sign in on each platform&apos;s own page, so we never see your password. Practice accounts do not publish to the platform.</>
        )}
      </p>
      {multi && (
        <p className="mt-3 text-sm font-medium" aria-live="polite">
          {brands > 1 ? `${brands} brands on your plan: up to ${brands} accounts on each platform, ${accounts.length} connected.` : `${accounts.length} of ${accountLimit} accounts connected on your plan.`}
        </p>
      )}
      {platformLimit > 0 && (
        <p className="mt-3 text-sm font-medium" aria-live="polite">
          {`Your plan connects up to ${platformLimit} supported ${platformLimit === 1 ? "platform" : "platforms"}. ${new Set(accounts.filter((a) => a.status !== "disconnected").map((a) => a.platform)).size} in use.`}
        </p>
      )}

      {!accounts.some((a) => a.status === "connected") && <p className="mt-3 max-w-xl text-sm font-medium">Start with one platform. You can add the rest any time.</p>}

      {fail && (
        <div role="alert" className="mt-6 max-w-2xl rounded-2xl border border-destructive/30 bg-destructive/10 p-4 text-sm">
          <p className="font-medium">{fail.name} didn&apos;t connect. What {fail.name} told us:</p>
          <p className="mt-1 break-words font-mono text-[13px] text-foreground/85">{fail.detail}</p>
          <p className="mt-2 text-foreground/75">Send this line to whoever looks after the app keys. It holds no passwords or tokens.</p>
          <button type="button" onClick={() => setFail(null)} className="mt-2 min-h-11 underline underline-offset-2">
            Hide this
          </button>
        </div>
      )}

      <ul className="mt-10 grid gap-4 md:grid-cols-3">
        {live.map((p, i) => {
          const list = accounts.filter((x) => x.platform === p);
          const a = list.find((x) => x.status === "connected") ?? list[0];
          const ok = a?.status === "connected";
          const platformAccess = availability[p];
          const roomHere = room && (brands === 0 || list.length < brands);
          const slotMessage = !room ? `All ${accountLimit} account slots are in use.` : `Your plan allows ${brands} ${brands === 1 ? "account" : "accounts"} on this platform.`;
          const tokenReconnect = list.some((x) => x.status === "needs_reconnect");
          return (
            <motion.li key={p} id={p} data-guide={i === 0 ? "acct-first" : undefined} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }} {...tilt} className={cn("glass relative flex flex-col overflow-hidden rounded-[32px] p-6 md:max-lg:p-5", ok && "neon-rim")} style={{ ["--halo" as string]: PLATFORM_HALO[p], ["--rim" as string]: RIM[p] }}>
              <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full opacity-20 blur-3xl" style={{ background: PLATFORM_HALO[p] }} aria-hidden="true" />
              <div className="relative -ml-2 -mt-2 h-[150px]">
                <Collectible platform={p} size={112} state={ok ? "ready" : a ? "reconnect" : "sealed"} />
              </div>
              <div className="relative mt-5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-2xl font-semibold tracking-tight">{PLATFORM_META[p].name}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">{BLURB[p]}</p>
                  {p === "linkedin" && !linkedinPages && <p className="mt-1 text-xs text-muted-foreground">{linkedinPagesNote}</p>}
                  {p === "linkedin" && !linkedinPages && <p className="mt-1 text-xs text-muted-foreground">Meanwhile, open any LinkedIn post and choose Post to company page: it opens your Page&rsquo;s composer with the text ready.</p>}
                  {p === "x" && !xPublishing && <p className="mt-1 text-xs text-muted-foreground">X publishing isn’t on your current plan.</p>}
                  {(platformAccess.status === "limited" || platformAccess.status === "rolling-out") && (
                    <p className="mt-1 text-xs text-muted-foreground">{platformAccess.note}</p>
                  )}
                </div>
                <Icon3D name={STATE_ICON[ok ? "connected" : a ? "needs_reconnect" : "disconnected"]} size={52} className="shrink-0" />
              </div>
              <StatusBadge status={ok ? "connected" : a ? "needs_reconnect" : "disconnected"} className="relative mt-4 self-start" />

              <div className="mt-6 flex-1">
                {list.length > 0 && (
                  <ul className="space-y-2">
                    {list.map((x) => {
                      const xok = x.status === "connected";
                      return (
                        <li key={x.id} className="flex items-center gap-3 rounded-2xl bg-secondary/50 p-3">
                          <AccountAvatar src={x.avatar} name={x.username} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">
                              {fmtHandle(x.username)}
                              {x.companyPage && <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Company page</span>}
                            </p>
                            <p className={cn("flex items-center gap-1 text-xs", xok ? "text-success-ink" : "text-warning-ink")}>
                              {xok ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />}
                              {xok ? (x.mock ? "Practice account" : p === "x" && !xPublishing ? "Connected" : "Ready to publish") : `${PLATFORM_META[p].name} needs you to reconnect.`}
                            </p>
                          </div>
                          {!xok && setup[p].oauth && list.length > 1 && (
                            <a href={connectHref(p, { intent: "reconnect", expect: x.id })} className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" aria-label={`Reconnect ${fmtHandle(x.username)}`}>
                              <RefreshCw className="h-4 w-4" aria-hidden="true" />
                            </a>
                          )}
                          {list.length > 1 && (
                            <button type="button" onClick={() => setConfirm({ platform: p, id: x.id, name: fmtHandle(x.username) })} className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" aria-label={`Disconnect ${fmtHandle(x.username)}`}>
                              <Unplug className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {multi && ok && setup[p].oauth && (
                  roomHere ? (
                    <p className="mt-3 text-sm">
                      <button type="button" onClick={() => startDifferent(p)} className="inline-flex min-h-11 items-center gap-1 font-medium underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                        Add another {PLATFORM_META[p].name} account <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <span className="block text-xs text-muted-foreground">{SWITCH_HELP[p].how}</span>
                    </p>
                  ) : (
                    <p className="mt-3 text-xs text-muted-foreground">{slotMessage}</p>
                  )
                )}
              </div>

              {!a && setup[p].oauth && prev(p).length > 0 && (
                <div className="relative mt-4 rounded-2xl bg-secondary/40 px-4 py-3 text-sm">
                  <p className="flex items-center gap-2 text-muted-foreground">
                    <History className="h-4 w-4 shrink-0" aria-hidden="true" /> Previously connected
                  </p>
                  <ul className="mt-1">
                    {prev(p).map((x) => (
                      <li key={x.id} className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate font-medium">{fmtHandle(x.username)}</span>
                        <a href={connectHref(p, { intent: "reconnect", expect: x.id })} className="inline-flex min-h-11 shrink-0 items-center font-medium underline underline-offset-4" aria-label={`Reconnect ${fmtHandle(x.username)}`}>
                          Reconnect
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* R1426: a platform you connect with your own credentials needs neither app keys nor a key-less explanation. */}
              {!setup[p].form && (
                <>
                  {!ok && !setup[p].oauth && !setup[p].token && !setup[p].practice && (
                    <p className="relative mt-4 flex gap-2 rounded-2xl bg-secondary/40 px-4 py-3 text-sm text-muted-foreground">
                      <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>
                        {PLATFORM_META[p].name} connections are unavailable here.
                      </span>
                    </p>
                  )}
                  {!ok && !setup[p].oauth && setup[p].practice && (
                    <p className="relative mt-4 flex gap-2 rounded-2xl bg-secondary/40 px-4 py-3 text-sm text-muted-foreground">
                      <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>
                        {PLATFORM_META[p].name} has no app keys on this server, so Outlly can set up a practice account instead: everything works end to end and nothing is ever posted to {PLATFORM_META[p].name}.
                      </span>
                    </p>
                  )}
                </>
              )}
              {!ok && setup[p].oauth && (
                <p className="relative mt-4 flex gap-2 text-xs leading-relaxed text-muted-foreground">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {p === "youtube"
                    ? "You sign in on Google's own page and pick the channel. Outlly never sees your password."
                    : `You log in on ${possessive(PLATFORM_META[p].name)} own page. Outlly never sees your password.`}
                </p>
              )}
              {!ok && p === "instagram" && !setup.instagram.oauth && setup.instagram.token && (
                <p className="relative mt-4 flex gap-2 rounded-2xl bg-secondary/40 px-4 py-3 text-sm text-muted-foreground">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    &ldquo;Log in with Instagram&rdquo; switches on once an admin adds the Instagram app ID and secret in Admin &gt; Social platforms. Until then, connect with a token below.
                  </span>
                </p>
              )}

              {setup[p].form && isCredentialPlatform(p) && (
                <CredentialConnect
                  platform={p}
                  open={formOpen === p}
                  onConnected={(acc) => {
                    setAccounts((all) => (multi ? [...all.filter((x) => x.id !== acc.id), acc] : [...all.filter((x) => x.platform !== p), acc]));
                    setPrevious((pv) => pv.filter((x) => x.id !== acc.id));
                    setFormOpen(null);
                    router.refresh();
                  }}
                />
              )}
              {setup[p].token && (!ok || (multi && !setup[p].oauth && (roomHere || tokenReconnect))) && <TokenConnect
                    defaultOpen={!setup[p].oauth && !ok}
                    label={ok ? (roomHere ? "Add another Instagram account with a token" : "Reconnect with an access token") : undefined}
                    onConnected={(acc) => {
                    setAccounts((all) => (multi ? [...all.filter((x) => x.id !== acc.id), acc] : [...all.filter((x) => x.platform !== p), acc]));
                    setPrevious((pv) => pv.filter((x) => x.id !== acc.id));
                    router.refresh();
                  }} />}

              <div className="mt-6 flex flex-wrap gap-2">
                {setup[p].form && (!ok || !multi || roomHere) && (
                  <Button
                    variant={ok ? "ghost" : a ? "primary" : "lime"}
                    className={ok ? undefined : "flex-1"}
                    aria-expanded={formOpen === p}
                    onClick={() => setFormOpen(formOpen === p ? null : p)}
                  >
                    {ok ? (
                      <>
                        <ArrowLeftRight className="h-4 w-4" /> {multi ? `Add another ${PLATFORM_META[p].name} account` : "Switch account"}
                      </>
                    ) : (
                      <>
                        {a ? "Reconnect" : `Connect ${PLATFORM_META[p].name}`} <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </Button>
                )}
                {!ok && (setup[p].oauth || setup[p].practice) && (
                  <Button asChild variant={a ? "primary" : "lime"} className="flex-1">
                    <a href={a ? connectHref(p, { intent: "reconnect", expect: a.id }) : connectHref(p)}>
                      {a ? "Reconnect" : !setup[p].oauth ? "Set up a practice account" : p === "youtube" ? "Sign in with Google" : `Log in with ${PLATFORM_META[p].name}`} <ArrowRight className="h-4 w-4" />
                    </a>
                  </Button>
                )}
                {!ok && !a && setup[p].oauth && prev(p).length > 0 && (
                  <Button variant="ghost" onClick={() => startDifferent(p)}>
                    <ArrowLeftRight className="h-4 w-4" /> Use a different account
                  </Button>
                )}
                {ok && !multi && setup[p].oauth && (
                  <Button variant="ghost" onClick={() => startDifferent(p)} aria-label={`Switch to a different ${PLATFORM_META[p].name} account`}>
                    <ArrowLeftRight className="h-4 w-4" /> Switch account
                  </Button>
                )}
                {ok && (
                  <Button asChild variant="primary" className="flex-1">
                    <Link href={`/analytics/${p}`}>
                      <BarChart3 className="h-4 w-4" /> Open dashboard
                    </Link>
                  </Button>
                )}
                {p === "linkedin" && linkedinPages && setup.linkedin.oauth && (
                  <Button asChild variant="ghost">
                    <a href={connectHref("linkedin", { kind: "page" })}>
                      <Building2 className="h-4 w-4" /> Connect a company page
                    </a>
                  </Button>
                )}
                {a && list.length === 1 && (
                  <Button variant="ghost" onClick={() => setConfirm({ platform: p, id: a.id, name: PLATFORM_META[p].name })}>
                    <Unplug className="h-4 w-4" /> Disconnect
                  </Button>
                )}
              </div>
            </motion.li>
          );
        })}
      </ul>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm ? `Disconnect ${confirm.name}?` : ""}
        body={
          confirm
            ? `We delete the keys we hold for it${REVOCABLE_PLATFORMS.includes(confirm.platform) ? ` and ask ${PLATFORM_META[confirm.platform].name} to revoke Outlly's access` : ""}. Published posts, their numbers and your messages stay. Scheduled posts for it stop going out until you reconnect.`
            : ""
        }
        confirmLabel={confirm ? `Disconnect ${confirm.name}` : "Disconnect"}
        busy={busy}
        onConfirm={() => confirm && disconnect(confirm)}
      />

      <ConnectChoiceDialog
        choice={choice}
        busy={choiceBusy}
        onSave={() => void onChoiceSave()}
        onOther={onChoiceOther}
        onPick={(id) => void onChoiceSave(id)}
        onClose={() => {
          void answer({ action: "discard" });
          setChoice(null);
        }}
      />
      <SwitchGuideDialog platform={guide?.platform ?? null} href={guide?.href ?? "#"} onClose={() => setGuide(null)} />

      {soon.length > 0 && (
        <section className="mt-12" aria-labelledby="soon">
          <h2 id="soon" className="eyebrow mb-4">
            Connections not available here
          </h2>
          <ul className="flex flex-wrap gap-2">
            {soon.map((p) => (
              <li key={p} className="inline-flex items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-sm text-muted-foreground hairline">
                <PlatformOrb platform={p} size={26} /> {PLATFORM_META[p].name}<span className="text-xs">· {availability[p].status === "supported" ? "Unavailable here" : availability[p].label}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Paste a long-lived Instagram token from the Meta app dashboard. The token is sent once and stored encrypted. */
function TokenConnect({ onConnected, defaultOpen, label }: { onConnected: (a: AccountView) => void; defaultOpen?: boolean; label?: string }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ account: AccountView }>("/api/accounts/instagram/token", { method: "POST", json: { token } });
      setToken("");
      onConnected(r.account);
      toast(`Instagram ${fmtHandle(r.account.username)} is connected for real. Your live dashboard is ready.`);
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : "That token didn't work.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details open={defaultOpen} className="group relative mt-4 rounded-2xl bg-secondary/40 px-4 py-3 text-sm">
      <summary className="flex min-h-[28px] cursor-pointer list-none items-center gap-2 text-muted-foreground hover:text-foreground">
        <KeyRound className="h-4 w-4" aria-hidden="true" /> {label ?? (defaultOpen ? "Connect with an access token" : "Have an access token?")}
      </summary>
      <form onSubmit={submit} className="mt-3 space-y-2">
        <label htmlFor="ig-token" className="text-xs text-muted-foreground">
          Meta app dashboard → Instagram → API setup with Instagram login → Generate token
        </label>
        <input
          id="ig-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="IGAA…"
          className="h-11 w-full rounded-xl bg-background px-3 font-mono text-xs outline-none hairline focus-visible:ring-2 focus-visible:ring-lime"
        />
        {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
        <Button type="submit" variant="primary" size="sm" disabled={busy || token.trim().length < 40} className="w-full">
          {busy ? "Checking with Instagram…" : "Connect with token"}
        </Button>
      </form>
    </details>
  );
}

const names = (ps: Platform[]) => ps.map((p) => PLATFORM_META[p].name).join(ps.length === 2 ? " and " : ", ");

