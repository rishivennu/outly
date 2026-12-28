"use client";
import { fmtHandle } from "@/lib/handle";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import * as Switch from "@radix-ui/react-switch";
import { AlertCircle, Check, ChevronDown, CircleAlert, CircleCheck, CircleMinus, Clock, ImageIcon, Link2, MessageSquarePlus, Pencil, RefreshCw, RotateCcw, Sparkles, Unplug, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Counter, Input, Label, Textarea } from "@/components/ui/field";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { blocking, bodyCount, checksFor, countHashtags, HASHTAG_CAP, type Check as DeckCheck, type CheckField } from "@/lib/client/checks";
import { PLATFORM_META, PLATFORMS, platformLength, type Platform } from "@/lib/domain";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { cn } from "@/lib/utils";
import { SnippetBar } from "./SnippetBar";
import { PlatformPreview } from "./PlatformPreview";
import { SuggestionCard } from "./SuggestionCard";
import { TrackLinks } from "./TrackLinks";
import { focusOptionProblem, TargetOptions } from "./TargetOptions";
import { ThreadParts } from "./ThreadParts";
import { useFeatures } from "@/components/shell/Features";
import { supportsThread } from "@/lib/thread-parts";
import { bodyKey, bodyRoom, clipTo, fieldsFor, nextIndex, normalizeTags, previewDraft, previewNote, type FieldKey } from "./deck-logic";
import { enabledPlatforms, everywhereAsk, everywhereLine, launchGate, originalEverywhere } from "./publish";
import { useToast } from "@/components/shared/Toast";
import type { Proposal, Undo } from "./proposal";
import type { AccountView, Draft, PlatformCopy } from "./types";
import { copyKey, type AdaptTone } from "@/lib/ai/adapt-core";
import { CaptionCards, CARD_ICON, CARD_LABEL, cardKind, type CardKind } from "./CaptionCards";
import { APPROVE, REVIEW_LABEL, reviewKind } from "./review-state";
import { ease, T } from "@/lib/motion/tokens";
import { hasOptions, optionLabels, optionProblems } from "@/lib/target-options";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";

interface Props {
  drafts: Record<Platform, Draft>;
  onDraft: (p: Platform, patch: Partial<Draft>) => void;
  accounts: Partial<Record<Platform, AccountView>>;
  /** 1162: platforms with more than one connected account to choose from (the pick is kept on the draft as accountId). */
  options?: Partial<Record<Platform, AccountView[]>>;
  media: { src: string | null; poster: string | null; duration?: number | null; width?: number | null; height?: number | null };
  /** Places whose copy is still being written (each one unlocks as soon as its own copy lands). */
  writing: Platform[];
  rewriting: Platform | null;
  onRewrite: (p: Platform) => void;
  onConnect: (p: Platform) => void;
  hook: string;
  onHook: (h: string) => void;
  /** Rewrites and connecting need the network; off with a reason while offline. */
  online?: boolean;
  proposals: Partial<Record<Platform, Proposal>>;
  undo: Partial<Record<Platform, Undo>>;
  onAccept: (p: Platform) => void;
  onReject: (p: Platform) => void;
  onRevert: (p: Platform) => void;
  /** R1198: tells the page which platform is open in the editor (null when folded), so Pip works on that one. */
  onActive?: (p: Platform | null) => void;
  /** R1206: the creator's one caption from Your caption, read-only here. It is written in exactly one place. */
  story?: string;
  /** R1206: take the creator back to Your caption, the only place the caption is written. */
  onEditSource?: () => void;
  /** R1206: the platform to open first, when Launch sent the creator here to fix that one. */
  open?: Platform | null;
  /** R1209: what Pip last wrote for each place, so "Restore Pip's version" is one tap away. */
  adapted?: Partial<Record<Platform, PlatformCopy>>;
  /** R1209: Pip writes this place again from the main caption. A place the creator edited gets a suggestion. */
  onRegenerate?: (p: Platform) => void;
  onRegenerateAll?: (tone?: AdaptTone) => void;
  /** R1209: the direction Pip last wrote every place in. */
  tone?: AdaptTone | null;
  onRestore?: (p: Platform) => void;
  /** R1209: set only while Pip writes the platform captions. */
  onStopWriting?: () => void;
  /** R1533: what needs the creator first (a reconnect, the last post's accounts), above the platform cards. */
  top?: ReactNode;
  /** R1600: which caption version this place is written from (Telugu / English / Both), above its editor. */
  publishPick?: (p: Platform) => ReactNode;
}

/** R1484: one publish switch look for the platform cards and the editor. */
const SWITCH = "relative h-7 w-12 shrink-0 rounded-full bg-secondary transition-colors duration-press hairline motion-reduce:transition-none data-[state=checked]:bg-lime data-[state=checked]:shadow-[0_0_0_1px_hsl(var(--lime)/0.5)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground";
const THUMB = "block h-5 w-5 translate-x-1 rounded-full bg-muted-foreground shadow transition-transform duration-press motion-reduce:transition-none data-[state=checked]:translate-x-6 data-[state=checked]:bg-[hsl(var(--lime-foreground))]";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground";
const fieldDom = (id: string, k: FieldKey) => `${id}-${k}`;

export function PlatformDeck(p: Props) {
  const enabled = enabledPlatforms(p.drafts);
  const live = useLivePlatforms();
  /** 1182: connected accounts first, as cards you can open to edit; everything else is a compact Not connected row. */
  const linked = live.filter((pl) => p.accounts[pl]?.status === "connected");
  const off = live.filter((pl) => p.accounts[pl]?.status !== "connected");
  const [picked, setActive] = useState<Platform>(() => (p.open && linked.includes(p.open) ? p.open : null) ?? enabled.find((pl) => p.accounts[pl]?.status === "connected") ?? enabled[0] ?? "instagram");
  const active = linked.includes(picked) ? picked : (linked[0] ?? picked);
  /** A second tap on the open card folds its editor; picking another card opens that one. */
  const [shut, setShut] = useState(false);
  const onActive = p.onActive;
  useEffect(() => {
    onActive?.(linked.length && !shut ? active : null);
  }, [active, shut, linked.length, onActive]);
  const offRef = useRef<HTMLElement>(null);
  const reduce = useReducedMotion();
  // Sent here from Launch to fix one platform: its editor is the one in view, with focus on its card.
  const sentTo = useRef(p.open && linked.includes(p.open) ? p.open : null);
  useEffect(() => {
    const pl = sentTo.current;
    if (!pl) return;
    const t = setTimeout(() => {
      document.getElementById(`panel-${pl}`)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      // R1438: held by a platform setting, the cursor goes to that field (its message shows right under it).
      if (!focusOptionProblem(pl)) cards.current[pl]?.focus({ preventScroll: true });
    }, 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toOff = () => {
    const el = offRef.current;
    if (!el) return;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    el.querySelector<HTMLButtonElement>("button[data-connect]:not([disabled])")?.focus({ preventScroll: true });
  };
  const mainId = useId();
  const cards = useRef<Partial<Record<Platform, HTMLButtonElement | null>>>({});
  const toast = useToast();
  const [groups, setGroups] = useState<Partial<Record<string, boolean>>>({});
  const onGroup = (pl: Platform, k: GroupKey, v: boolean) => setGroups((g) => ({ ...g, [`${pl}:${k}`]: v }));
  const latest = useRef(p.drafts);
  latest.current = p.drafts;
  /** R1480: every place switched on and connected. While Pip still writes one, the button waits, so nothing is written twice. */
  const everyPlace = linked.filter((pl) => p.drafts[pl].enabled);
  const allWriting = everyPlace.some((pl) => p.writing.includes(pl));
  const planAll = () => originalEverywhere(p.story ?? "", latest.current, everyPlace);
  const applyAll = () => {
    const story = p.story ?? "";
    const r = planAll();
    for (const pl of r.changed) p.onDraft(pl, r.patches[pl]!);
    const back = () => {
      // Only a place still holding the caption goes back; one typed in since keeps the new words.
      for (const pl of r.changed) if (latest.current[pl][bodyKey(pl)] === story) p.onDraft(pl, r.undo[pl]!);
    };
    toast(everywhereLine(r), r.changed.length ? "ok" : "info", r.changed.length ? { action: { label: "Undo", onClick: back } } : undefined);
  };

  const status = useMemo(() => {
    const out = {} as Record<Platform, { checks: DeckCheck[]; blocked: boolean; label: string; tone: "ok" | "warn" | "off" | "done" }>;
    for (const pl of PLATFORMS) {
      const d = p.drafts[pl];
      const acct = p.accounts[pl];
      const checks = checksFor(pl, d, p.media);
      const blocked = blocking(checks);
      const connected = acct?.status === "connected";
      out[pl] = {
        checks,
        blocked: blocked || !connected,
        // R1209: the same three words as the caption cards: Needs review, Edited, Approved.
        label: !d.enabled ? (connected ? "Not sending" : acct ? "Needs a reconnect" : "Not connected") : !connected ? (acct ? "Needs a reconnect" : "Not connected yet") : blocked ? "Needs a hand" : p.proposals[pl] ? "Suggestion waiting" : REVIEW_LABEL[reviewKind(d)],
        tone: !d.enabled ? "off" : !connected || blocked ? "warn" : d.reviewed ? "done" : "ok",
      };
    }
    return out;
  }, [p.drafts, p.accounts, p.media, p.proposals]);

  // Skipped platforms are not in the gate at all, so switching one off can never hold up the launch.
  const { pending, ready } = launchGate(p.drafts, p.accounts, p.media, Object.keys(p.proposals) as Platform[]);

  const markReviewed = (pl: Platform) => {
    p.onDraft(pl, APPROVE);
    const next = enabled.find((x) => x !== pl && !p.drafts[x].reviewed && linked.includes(x));
    if (next) setTimeout(() => (setActive(next), setShut(false)), 350);
  };

  // A place with no live account can still be judged: its preview shows the copy it would get, and nothing more.
  const previewOnly = p.accounts[active]?.status !== "connected" && !p.drafts[active].enabled;
  const look = previewOnly ? previewDraft(active, p.drafts, p.hook) : { draft: p.drafts[active], source: "own" as const };

  /** R1209: Edit on a caption card opens this platform in the editor below, with the cursor in its words. */
  const editOne = (pl: Platform) => {
    setActive(pl);
    setShut(false);
    onGroup(pl, "caption", true);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const panel = document.getElementById(`panel-${pl}`);
        panel?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
        panel?.querySelector<HTMLElement>("[data-body]")?.focus({ preventScroll: true });
      }),
    );
  };

  const onCardKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = linked.indexOf(active);
    const n = nextIndex(e.key, i, linked.length);
    if (n < 0 || !(e.target instanceof HTMLButtonElement) || !e.target.dataset.card) return;
    e.preventDefault();
    const pl = linked[n];
    setActive(pl);
    cards.current[pl]?.focus();
  };

  /* 1182: one editor for the picked connected account. R1484: editor and live preview are two bento cards, side by
     side (7 + 5 of 12) from 940px of the step's own width, stacked under it. */
  const editor = linked.length ? (
      <motion.div
        key={active}
        role="region"
        id={`panel-${active}`}
        aria-labelledby={`tab-${active}`}
        data-testid="bento-editor"
        initial={reduce ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={T.card}
        className="bento-grid scroll-mt-24"
      >
        <div className="glass bento-card b-7" data-testid="bento-editor-form">
          {p.publishPick?.(active)}
          <PlatformStage
            {...p}
            platform={active}
            checks={status[active].checks}
            onReviewed={() => markReviewed(active)}
            groups={groups}
            onGroup={onGroup}
          />
        </div>
        <div className="eb-prev b-5" data-testid="bento-preview">
          <PlatformPreview platform={active} draft={look.draft} media={p.media} account={p.accounts[active]} writing={p.writing.includes(active)} previewOnly={previewOnly ? previewNote(active, look.source) : undefined} />
        </div>
      </motion.div>
  ) : null;

  return (
    <div className="bento w-full min-w-0" data-testid="everywhere-bento">
      <header className="mb-5">
        <p className="eyebrow mb-2">03 · Everywhere</p>
        <h2 className="display text-[clamp(1.9rem,3.6vw,2.8rem)]">
          Now let&apos;s make it <span className="energy-text">fit everywhere.</span>
        </h2>
        <p className="mt-2 max-w-[60ch] text-pretty text-[15px] leading-relaxed text-muted-foreground">Review each platform&apos;s version. Make your final edits before publishing.</p>
        {p.story?.trim() && (
          <SourceCaption
            story={p.story}
            onEditSource={p.onEditSource}
            active={linked.length && !shut ? active : null}
            activeWords={p.drafts[active][bodyKey(active)]}
            onUse={(text) => p.onDraft(active, { [bodyKey(active)]: clipTo(text, bodyRoom(active, p.drafts[active]), active), custom: true })}
            all={everyPlace.length > 1 ? { writing: allWriting, plan: planAll, run: applyAll } : undefined}
          />
        )}
      </header>

      <div className="bento-grid">
      {p.top}
      <section id="deck-platforms" tabIndex={-1} aria-labelledby={`${mainId}-dest`} data-testid="bento-platforms" className="glass bento-card scroll-mt-24 focus:outline-none">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h3 id={`${mainId}-dest`} className="bento-title">Your platforms</h3>
          <p className="tabular-nums text-[13px] text-muted-foreground">{linked.length === 0 ? "None yet" : enabled.length === 0 ? "Pick at least one" : `${enabled.length} selected`}</p>
        </div>
        {linked.length === 0 ? (
          <p className="rounded-2xl bg-secondary/30 px-4 py-3 text-[13px] leading-relaxed text-muted-foreground hairline">
            No accounts connected yet, so there is nowhere to send this post. Connect one under Connect more platforms; your draft and its copy stay as they are.
          </p>
        ) : (
          /* R1198: selecting a card picks the one platform you edit (a second tap folds it); the switch under it decides
             if it is sent. Siblings, never nested. Only connected accounts get a card. R1484: a row that scrolls sideways
             under 700px of the step's width, an even grid of same height cards from there (globals.css R1484b). */
          <div role="group" aria-label="Destinations" onKeyDown={onCardKeys} className="eb-cards">
            {linked.map((pl) => {
              const s = status[pl];
              const on = active === pl;
              const open = on && !shut;
              const d = p.drafts[pl];
              const acct = p.accounts[pl];
              const connected = acct?.status === "connected";
              const who = acct ? `${fmtHandle(acct.username)}${acct.mock ? " (practice)" : ""}` : "No account yet";
              const choice = connected && acct ? p.options?.[pl] : undefined;
              // Two separate facts: where its caption stands (approval) and whether it goes out (publishing).
              const kind = cardKind({ busy: p.writing.includes(pl), proposal: !!p.proposals[pl], draft: d });
              const KindIcon = CARD_ICON[kind];
              const send = sendState(d.enabled, !!d.reviewed, s.blocked);
              return (
                <div
                  key={pl}
                  data-testid={`platform-card-${pl}`}
                  data-selected={d.enabled ? "true" : "false"}
                  className={cn(
                    "relative flex min-w-0 flex-col rounded-2xl border transition-[background-color,border-color] duration-nav ease-out motion-reduce:transition-none",
                    open ? "border-foreground/35" : "border-border/60",
                    d.enabled ? "bg-lime/[0.05] shadow-[inset_3px_0_0_hsl(var(--lime))]" : "bg-secondary/20",
                  )}
                >
                  <button
                    type="button"
                    id={`tab-${pl}`}
                    data-card="1"
                    ref={(el) => {
                      cards.current[pl] = el;
                    }}
                    tabIndex={on ? 0 : -1}
                    aria-expanded={open}
                    aria-controls={open ? `panel-${pl}` : undefined}
                    aria-label={`Edit ${PLATFORM_META[pl].name}. ${who}. ${CARD_LABEL[kind]}. ${send.label}.`}
                    onClick={() => (on ? setShut((v) => !v) : (setActive(pl), setShut(false)))}
                    className={cn("relative flex min-w-0 flex-1 items-start gap-2.5 rounded-t-2xl p-3 pr-9 text-left transition-[background-color] duration-hover ease-out motion-reduce:transition-none", open && "pr-[76px]", FOCUS, !on && "[@media(hover:hover)]:hover:bg-secondary/40")}
                  >
                    <PlatformOrb platform={pl} size={32} className={d.enabled ? undefined : "opacity-70"} />
                    <span className="min-w-0 flex-1" aria-hidden="true">
                      <span className="flex min-w-0 items-baseline gap-1.5 text-sm font-semibold">
                        <span className="truncate">{PLATFORM_META[pl].name}</span>
                        <span className="shrink-0 text-[13px] font-normal text-muted-foreground">{PLATFORM_META[pl].format}</span>
                      </span>
                      <span className="block truncate text-[13px] text-muted-foreground" title={who}>{who}</span>
                      <span className={cn("mt-1.5 flex min-w-0 items-center gap-1.5 text-xs font-medium", KIND_INK[kind])}>
                        <KindIcon className={cn("h-3.5 w-3.5 shrink-0", kind === "writing" && "motion-safe:animate-pulse")} />
                        <span className="truncate">{CARD_LABEL[kind]}</span>
                      </span>
                      <span className={cn("mt-0.5 flex min-w-0 items-center gap-1.5 text-xs font-medium", send.ink)}>
                        <send.Icon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{send.label}</span>
                      </span>
                    </span>
                    {open && <span className="absolute right-3 top-3 rounded-full bg-foreground px-2 py-0.5 text-xs font-semibold text-background" aria-hidden="true">Editing</span>}
                    <ChevronDown className={cn("absolute bottom-3.5 right-3 h-4 w-4 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
                  </button>
                  <div className="flex min-h-11 items-center justify-between gap-2 border-t border-border/60 pl-3 pr-1.5">
                    <label htmlFor={`send-${pl}`} className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-[13px] font-semibold">
                      <Switch.Root id={`send-${pl}`} checked={d.enabled} onCheckedChange={(v) => p.onDraft(pl, { enabled: v })} className={SWITCH}>
                        <Switch.Thumb className={THUMB} />
                      </Switch.Root>
                      <span className={d.enabled ? "text-foreground" : "text-muted-foreground"}>
                        Publish <span className="sr-only">to {PLATFORM_META[pl].name}</span>
                      </span>
                    </label>
                    {/* 1162: several accounts on this platform: which one. A native select, so it works the same on a phone.
                        R1492: once two or more are picked on Launch, this says how many; they are changed on Launch. */}
                    {choice && acct && d.enabled && (d.accountIds?.length ?? 0) > 1 ? (
                      <span className="flex h-11 max-w-[52%] shrink-0 items-center truncate rounded-full bg-secondary px-3 text-[13px] font-semibold text-foreground hairline" title="Change which accounts on Launch">
                        {d.accountIds!.length} accounts<span className="sr-only"> on {PLATFORM_META[pl].name}. Change which ones on Launch.</span>
                      </span>
                    ) : choice && acct && (
                      <span className="relative flex h-11 max-w-[52%] shrink-0 items-center">
                        <select
                          aria-label={`Which ${PLATFORM_META[pl].name} account`}
                          value={acct.id}
                          onChange={(e) => p.onDraft(pl, { accountId: e.target.value, ...(d.accountIds ? { accountIds: [e.target.value] } : {}) })}
                          className={cn("h-9 touch:h-11 w-full cursor-pointer appearance-none truncate rounded-full bg-secondary pl-3 pr-7 text-[13px] font-semibold text-foreground hairline", FOCUS, "[@media(hover:hover)]:hover:bg-secondary/70")}
                        >
                          {choice.map((a) => (
                            <option key={a.id} value={a.id}>
                              {fmtHandle(a.username)}{a.mock ? " (practice)" : ""}
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {enabled.length === 0 ? "Pick at least one place to send it." : ready ? "All set. Nothing goes out until you publish." : pendingLine(pending, linked)}
          </p>
          {off.length > 0 && (
            <button type="button" onClick={toOff} className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-full px-1 text-[13px] font-semibold text-muted-foreground underline-offset-4 transition-[color] duration-hover ease-out motion-reduce:transition-none [@media(hover:hover)]:hover:text-foreground [@media(hover:hover)]:hover:underline", FOCUS)}>
              <Link2 className="h-4 w-4" aria-hidden="true" /> Connect more platforms
            </button>
          )}
        </div>
      </section>

      {linked.length > 0 && (
        <CaptionCards
          places={linked.filter((pl) => p.drafts[pl].enabled)}
          drafts={p.drafts}
          status={status}
          writing={p.writing}
          proposals={p.proposals}
          online={p.online}
          editing={!shut ? active : null}
          onDraft={p.onDraft}
          onEdit={editOne}
          onRegenerate={p.onRegenerate}
          onRegenerateAll={p.onRegenerateAll}
          tone={p.tone}
          onStop={p.onStopWriting}
        />
      )}

      {!shut && editor}

      {/* 1182: places with no live account are one compact row each: what it is, that it is not connected, and Connect.
          No card, no empty preview, muted so it never reads as a destination. A place still switched on from an older
          draft can be left out right here. Connect only ever runs on a tap. */}
      {off.length > 0 && (
        <section ref={offRef} aria-labelledby={`${mainId}-off`} data-testid="bento-connect" className="glass bento-card scroll-mt-24">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h3 id={`${mainId}-off`} className="bento-title">Connect more platforms</h3>
            <p className="text-[13px] text-muted-foreground">Preview only until you connect. Nothing is sent there.</p>
          </div>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-2">
            {off.map((pl) => {
              const d = p.drafts[pl];
              const acct = p.accounts[pl];
              const name = PLATFORM_META[pl].name;
              const format = PLATFORM_META[pl].format;
              return (
                <li key={pl} data-testid={`connect-row-${pl}`} className="flex min-h-16 max-h-[76px] min-w-0 items-center gap-3 rounded-2xl border border-border/60 bg-secondary/20 py-2 pl-3 pr-1.5">
                  <span className="shrink-0 opacity-60">
                    <PlatformOrb platform={pl} size={36} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {name}
                      {format && <span className="font-normal text-muted-foreground"> · {format}</span>}
                    </span>
                    <span className={cn("flex min-w-0 items-center gap-1.5 text-[13px]", d.enabled ? "text-warning-ink" : "text-muted-foreground")}>
                      <Unplug className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {acct ? "Needs a reconnect" : "Not connected"}
                        {d.enabled ? ", still switched on" : ""}
                      </span>
                    </span>
                  </span>
                  {d.enabled && (
                    <Button size="sm" variant="ghost" className="h-11 shrink-0 px-2.5" onClick={() => p.onDraft(pl, { enabled: false })}>
                      Leave out <span className="sr-only">{name}</span>
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" data-connect="" className="h-11 shrink-0 rounded-full px-3 hairline" onClick={() => p.onConnect(pl)} disabled={p.online === false} title={p.online === false ? "Connecting needs a connection." : undefined}>
                    <Link2 className="h-4 w-4" aria-hidden="true" /> {acct ? "Reconnect" : "Connect"} <span className="sr-only">{name} to send</span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      </div>
    </div>
  );
}

/** R1484: whether a place goes out, said in words with its own icon. Approval is the caption card's fact, not this one. */
function sendState(enabled: boolean, reviewed: boolean, blocked: boolean): { label: string; Icon: LucideIcon; ink: string } {
  if (!enabled) return { label: "Not selected", Icon: CircleMinus, ink: "text-muted-foreground" };
  if (blocked) return { label: "Needs a fix", Icon: AlertCircle, ink: "text-warning-ink" };
  if (!reviewed) return { label: "Approval required", Icon: Clock, ink: "text-warning-ink" };
  return { label: "Ready to publish", Icon: CircleCheck, ink: "text-success-ink" };
}

const KIND_INK: Record<CardKind, string> = {
  writing: "text-muted-foreground",
  proposal: "text-accent",
  empty: "text-muted-foreground",
  "needs-review": "text-warning-ink",
  edited: "text-foreground",
  approved: "text-success-ink",
};

/**
 * R1206: the one caption the creator wrote on Your caption, folded by default and read-only here. It can be viewed,
 * put on the open platform as it is, or changed, which takes them back to the single editor. There is no second
 * writer: a caption is written in exactly one place, and nothing here changes a platform's words unasked.
 */
function SourceCaption(p: {
  story: string;
  active: Platform | null;
  activeWords: string;
  onUse: (text: string) => void;
  onEditSource?: () => void;
  /** R1480: "Use on all platforms", shown with two or more places switched on. */
  all?: { writing: boolean; plan: () => ReturnType<typeof originalEverywhere>; run: () => void };
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<"use" | "all" | null>(null);
  const [allAsk, setAllAsk] = useState("");
  const askAll = () => {
    if (!p.all) return;
    const r = p.all.plan();
    if (!r.handEdited.length) return p.all.run();
    setAllAsk(everywhereAsk(r));
    setAsk("all");
  };
  const name = p.active ? PLATFORM_META[p.active].name : "";
  const use = () => (p.activeWords.trim() && p.activeWords.trim() !== p.story.trim() ? setAsk("use") : p.onUse(p.story));
  return (
    <section aria-labelledby={`${id}-h`} className="mt-4 max-w-3xl rounded-2xl bg-secondary/30 hairline">
      <h3 id={`${id}-h`} className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen((v) => !v)}
          className={cn("flex min-h-12 w-full items-center gap-2 rounded-2xl px-3.5 text-left text-sm font-semibold", FOCUS)}
        >
          <span className="min-w-0 flex-1">
            Original caption
            <span className="ml-2 font-normal text-muted-foreground">{open ? "" : "View original"}</span>
          </span>
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
        </button>
      </h3>
      <div id={`${id}-body`} hidden={!open} className="px-3.5 pb-3.5">
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl bg-card px-3 py-2.5 text-[13px] leading-relaxed hairline" dir="auto">
          {p.story}
        </p>
        <p className="mt-2 text-[13px] text-muted-foreground">Your caption is the one place it is written. Change it there and ask Pip again, and every platform follows.</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {p.onEditSource && (
            <Button type="button" size="sm" variant="subtle" className="min-h-11 rounded-full px-3.5" onClick={p.onEditSource}>
              <Pencil className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Change your caption
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" className="min-h-11 rounded-full px-3.5" disabled={!p.active} onClick={use} title={p.active ? undefined : "Open a platform first."}>
            Use original caption{name ? <span className="sr-only"> for {name}</span> : null}
          </Button>
          {p.all && (
            <Button type="button" size="sm" variant="ghost" className="min-h-11 rounded-full px-3.5" disabled={p.all.writing} onClick={askAll} title={p.all.writing ? "Pip is still writing." : undefined}>
              Use on all platforms
            </Button>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={ask === "use"}
        onOpenChange={(o) => !o && setAsk(null)}
        title={`Use your original caption for ${name}?`}
        body={`${name}'s caption is replaced with your original words, trimmed to fit if needed. The other platforms stay as they are.`}
        confirmLabel="Use original caption"
        cancelLabel="Keep this one"
        tone="primary"
        onConfirm={() => {
          setAsk(null);
          p.onUse(p.story);
        }}
      />
      <ConfirmDialog
        open={ask === "all"}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Use your caption on every platform?"
        body={allAsk}
        confirmLabel="Use on all platforms"
        cancelLabel="Keep my edits"
        tone="primary"
        onConfirm={() => {
          setAsk(null);
          p.all?.run();
        }}
      />
    </section>
  );
}

/** 1182: connected places to look over first; places still switched on without an account get one short clause. */
function pendingLine(pending: readonly Platform[], linked: readonly Platform[]) {
  const names = (xs: readonly Platform[]) => xs.map((x) => PLATFORM_META[x].name).join(", ");
  const on = pending.filter((x) => linked.includes(x));
  const off = pending.filter((x) => !linked.includes(x));
  const parts = [on.length ? `${on.length} to approve: ${names(on)}` : "", off.length ? `Switched on but not connected: ${names(off)}. Connect or leave out` : ""];
  return parts.filter(Boolean).join(". ");
}

function FieldChecks({ checks, field, id }: { checks: DeckCheck[]; field: CheckField; id: string }) {
  const list = checks.filter((c) => c.field === field && c.level !== "ok");
  if (!list.length) return null;
  return (
    <ul id={id} className="mt-1.5 space-y-1">
      {list.map((c) => (
        <li key={c.text} className={cn("flex items-start gap-1.5 text-[13px]", c.level === "error" ? "text-destructive" : "text-warning-ink")}>
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="sr-only">{c.level === "warning" ? "Heads up: " : "Fix: "}</span>
          {c.text}
        </li>
      ))}
    </ul>
  );
}

type GroupKey = "caption" | "tags" | "comment" | "cover" | "options";
type StageProps = Props & {
  platform: Platform;
  checks: DeckCheck[];
  onReviewed: () => void;
  /** R1484: which editor groups the creator opened or closed, per platform, kept while they stay on the step. */
  groups: Partial<Record<string, boolean>>;
  onGroup: (pl: Platform, k: GroupKey, open: boolean) => void;
};

/** The field a suggestion or a check points at lives in this group, so that group opens to show it. */
const GROUP_OF: Record<FieldKey, GroupKey> = { title: "caption", caption: "caption", description: "caption", hashtags: "tags", firstComment: "comment" };

function PlatformStage(p: StageProps) {
  const pl = p.platform;
  const d = p.drafts[pl];
  const meta = PLATFORM_META[pl];
  const f = fieldsFor(pl);
  const acct = p.accounts[pl];
  const connected = acct?.status === "connected";
  const id = useId();
  const blocked = blocking(p.checks);
  const set = (patch: Partial<Draft>) => p.onDraft(pl, patch);
  const offline = p.online === false;
  const busy = p.writing.includes(pl);
  // Not connected and not switched on: only the preview and a way to connect. No fields, no review, nothing to send.
  const previewOnly = !connected && !d.enabled;
  const [flash, setFlash] = useState(false);
  const { threadChains } = useFeatures();
  const has = (field: CheckField) => p.checks.some((c) => c.field === field && c.level !== "ok");
  const bad = (field: CheckField) => p.checks.some((c) => c.field === field && c.level === "error");
  const thread = threadChains && supportsThread(pl);
  const options = hasOptions(pl);

  // The caption is open from the start; the rest opens by itself only when it holds words or something to fix.
  const opened: Record<GroupKey, boolean> = {
    caption: true,
    tags: has("hashtags"),
    comment: !!d.firstComment.trim() || !!d.thread?.length || has("firstComment") || has("thread"),
    cover: false,
    options: has("options") || optionProblems(pl, d.options).length > 0,
  };
  const isOpen = (k: GroupKey) => p.groups[`${pl}:${k}`] ?? opened[k];
  const toggle = (k: GroupKey) => p.onGroup(pl, k, !isOpen(k));

  useEffect(() => {
    if (!d.reviewed) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 900);
    return () => clearTimeout(t);
  }, [d.reviewed]);

  const bodyLen = bodyCount(pl, d); // the gate counts caption plus hashtags (Threads: emoji as bytes), so the counter has to as well
  const tagCount = countHashtags(d.hashtags);
  const cap = HASHTAG_CAP[pl];
  const general = p.checks.filter((c) => !c.field || c.field === "media" || c.field === "account");
  const optionWords = options ? optionLabels(pl, d.options, "video") : [];

  // R1209: the creator changed Pip's words here; Pip's last version is one tap away.
  const pip = p.adapted?.[pl];
  const restorable = !!pip && !!p.onRestore && copyKey(d) !== copyKey({ title: pip.title ?? "", caption: pip.caption, description: pip.description ?? "", hashtags: pip.hashtags });

  // R1206: there is no shared writer here any more, so typing in a place is always that place's own words.
  const editBody = (v: string) => set({ [f.body.key]: v, custom: true });

  const acceptThen = (field: FieldKey | null) => {
    const proposal = p.proposals[pl];
    p.onAccept(pl);
    // An accepted caption is this place's own now, so the main caption leaves it alone.
    if (proposal && typeof proposal.patch[f.body.key] === "string" && proposal.patch[f.body.key] !== d[f.body.key]) set({ custom: true });
    if (!field) return;
    p.onGroup(pl, GROUP_OF[field], true);
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(fieldDom(id, field))?.focus()));
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <PlatformOrb platform={pl} size={36} />
          <div className="min-w-0">
            <h3 className="truncate text-lg font-semibold tracking-tight">
              {meta.name} {meta.format}
            </h3>
            <p className="truncate text-[13px] text-muted-foreground" title={fmtHandle(acct?.username)}>
              {acct ? `as ${fmtHandle(acct.username)}` : "No account connected"}
            </p>
          </div>
        </div>
        {/* 1182: no Preview only pill; the Connect line below already says why nothing is sent. */}
        {previewOnly ? null : (
        <label className="flex min-h-11 items-center gap-3 text-sm text-muted-foreground">
          <span>{d.enabled ? "Sending here" : "Not sending"}</span>
          <Switch.Root
            checked={d.enabled}
            onCheckedChange={(v) => set({ enabled: v })}
            aria-label={`Send to ${meta.name}`}
            className={SWITCH}
          >
            <Switch.Thumb className={THUMB} />
          </Switch.Root>
        </label>
        )}
      </div>

      {d.note && d.enabled && (
        <div className="flex items-start gap-2.5 rounded-2xl bg-accent/10 px-4 py-3 text-[15px]">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>
            {pl === "youtube" ? "YouTube wants a stronger title. I wrote one that people actually search for." : pl === "x" ? "Let's make this impossible to ignore. Short, sharp, no hashtags." : pl === "instagram" ? "Instagram is ready. A hook up front, one ask, and tags that travel." : `${d.note.replace(/\.$/, "")}. Written to its rules.`}
            {d.why && <span className="mt-1 block text-[13px] text-muted-foreground">{d.why}</span>}
          </span>
        </div>
      )}

      {!connected && (
        <div className={cn("flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3", d.enabled ? "bg-warning/10" : "bg-secondary/50 hairline")}>
          <span className="flex items-center gap-2 text-sm">
            <CircleAlert className={cn("h-4 w-4 shrink-0", d.enabled ? "text-warning-ink" : "text-muted-foreground")} aria-hidden="true" />
            {acct ? `${meta.name} needs you to reconnect.` : d.enabled ? `Connect ${meta.name} to send it here.` : `Connect ${meta.name} to send. Until then the preview shows how it would look.`}
          </span>
          <Button size="md" variant="primary" onClick={() => p.onConnect(pl)} disabled={offline} title={offline ? "Connecting needs a connection." : undefined}>
            <Link2 className="h-4 w-4" /> {acct ? "Reconnect" : "Connect account"}
          </Button>
        </div>
      )}

      {previewOnly ? null : (
      <>
      <SuggestionCard
        platform={pl}
        draft={d}
        proposal={p.proposals[pl]}
        undo={p.undo[pl]}
        onAccept={() => acceptThen(null)}
        onEdit={acceptThen}
        onReject={() => p.onReject(pl)}
        onRevert={() => p.onRevert(pl)}
        disabled={!d.enabled}
      />

      <fieldset disabled={!d.enabled || busy} className="min-w-0 disabled:opacity-50">
        <legend className="sr-only">{meta.name} copy</legend>
        {/* R1484: one framed list of groups. The caption is open; the rest fold away so Approve stays close. */}
        <div className="divide-y divide-border/60 rounded-2xl hairline" data-testid="editor-groups">
        <Group
          id={`${id}-g-caption`}
          title={f.title ? `${f.title.label.replace(" (optional)", "")} and ${f.body.label.toLowerCase()}` : f.body.label}
          summary={`${bodyLen.toLocaleString()} / ${f.body.limit.toLocaleString()}`}
          alert={bad("title") || bad("body")}
          open={isOpen("caption")}
          onToggle={() => toggle("caption")}
        >
        {f.title && (
          <div>
            <Label htmlFor={fieldDom(id, "title")}>
              {f.title.label} {f.title.limit ? <Counter value={d.title.length} max={f.title.limit} /> : <span className="tabular-nums text-xs text-muted-foreground">{d.title.length}</span>}
            </Label>
            <Input
              id={fieldDom(id, "title")}
              value={d.title}
              onChange={(e) => set({ title: e.target.value })}
              placeholder={f.title.placeholder}
              aria-invalid={bad("title") || undefined}
              aria-describedby={has("title") ? `${id}-title-c` : undefined}
            />
            <FieldChecks checks={p.checks} field="title" id={`${id}-title-c`} />
          </div>
        )}

        <div>
          {/* R1485: with no title the group heading already names this field, so its label is read, not shown twice. */}
          <Label htmlFor={fieldDom(id, f.body.key)} className={f.title ? undefined : "justify-end"}>
            <span className={f.title ? undefined : "sr-only"}>{f.body.label}</span> <Counter value={bodyLen} max={f.body.limit} />
          </Label>
          <Textarea
            id={fieldDom(id, f.body.key)}
            rows={pl === "x" ? 4 : 7}
            data-body=""
            value={d[f.body.key]}
            onChange={(e) => editBody(e.target.value)}
            placeholder={pl === "x" ? "Say it in one breath." : pl === "youtube" ? "What is it about, and why watch to the end?" : "Tell them why it matters."}
            aria-invalid={bad("body") || undefined}
            aria-describedby={`${id}-body-h${has("body") ? ` ${id}-body-c` : ""}`}
          />
          <p id={`${id}-body-h`} className="mt-1.5 text-[13px] text-muted-foreground">
            {f.hashtags && d.hashtags.trim() ? "The count includes your hashtags." : pl === "x" ? "X has no hashtag field. Put any tags in the post." : "Only this place gets these words."}
          </p>
          {/* R1458: swap the caption's https links for tracked short links (not on Instagram or TikTok, where links can't be tapped). */}
          <TrackLinks text={d[f.body.key]} platform={pl} onDone={(t) => editBody(t)} />
          <FieldChecks checks={p.checks} field="body" id={`${id}-body-c`} />
        </div>

        <SnippetBar
          caption={d[f.body.key]}
          hashtags={d.hashtags}
          showTags={f.hashtags}
          onCaption={(v) => editBody(v)}
          onTags={(v) => set({ hashtags: v })}
        />
        </Group>

        {f.hashtags && (
          <Group
            id={`${id}-g-tags`}
            title="Hashtags"
            summary={`${tagCount}${cap ? `/${cap.max}` : ""} ${tagCount === 1 ? "tag" : "tags"}`}
            alert={bad("hashtags")}
            open={isOpen("tags")}
            onToggle={() => toggle("tags")}
          >
          <div>
            <Label htmlFor={fieldDom(id, "hashtags")} className="justify-end">
              <span className="sr-only">Hashtags</span>
              <span className={cn("tabular-nums text-xs", cap && tagCount > cap.max ? "text-destructive" : "text-muted-foreground")}>
                {tagCount}
                {cap ? `/${cap.max}` : ""} <span className="sr-only">hashtags</span>
              </span>
            </Label>
            <Input
              id={fieldDom(id, "hashtags")}
              value={d.hashtags}
              onChange={(e) => set({ hashtags: e.target.value })}
              onBlur={(e) => {
                const clean = normalizeTags(e.target.value);
                // Tidying the tags is not an edit, so it never takes an approval back.
                if (clean !== d.hashtags) set({ hashtags: clean, reviewed: !!d.reviewed });
              }}
              placeholder="#oneidea #anotherone"
              aria-invalid={bad("hashtags") || undefined}
              aria-describedby={`${id}-tags-h${has("hashtags") ? ` ${id}-tags-c` : ""}`}
            />
            <p id={`${id}-tags-h`} className="mt-1.5 text-[13px] text-muted-foreground">
              Space between tags. We add the # and drop repeats{meta.hashtagStyle === "few" ? ". A few focused tags work best." : "."}
            </p>
            <FieldChecks checks={p.checks} field="hashtags" id={`${id}-tags-c`} />
          </div>
          </Group>
        )}

        {(f.firstComment || thread) && (
          <Group
            id={`${id}-g-comment`}
            title={[f.firstComment?.label, thread ? "Thread" : ""].filter(Boolean).join(" and ")}
            summary={d.firstComment.trim() || d.thread?.length ? "Added" : "None"}
            alert={bad("firstComment") || bad("thread")}
            open={isOpen("comment")}
            onToggle={() => toggle("comment")}
          >
          {f.firstComment && (
            <div>
              <Label htmlFor={fieldDom(id, "firstComment")}>
                {f.firstComment.label} (optional) <Counter value={platformLength(pl, d.firstComment)} max={f.firstComment.limit} />
              </Label>
              <Textarea
                id={fieldDom(id, "firstComment")}
                rows={2}
                value={d.firstComment}
                onChange={(e) => set({ firstComment: e.target.value })}
                aria-invalid={bad("firstComment") || undefined}
                aria-describedby={`${id}-fc-h${has("firstComment") ? ` ${id}-fc-c` : ""}`}
                placeholder={pl === "x" ? "A link, a source, or the next thought." : "Hashtags, a link, or a question."}
              />
              <FieldChecks checks={p.checks} field="firstComment" id={`${id}-fc-c`} />
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <p id={`${id}-fc-h`} className="text-[13px] text-muted-foreground">{f.firstComment.hint}</p>
                {f.hashtags && d.hashtags.trim() && (
                  <Button type="button" size="md" variant="subtle" onClick={() => set({ firstComment: [d.firstComment.trim(), d.hashtags.trim()].filter(Boolean).join("\n\n"), hashtags: "" })}>
                    <MessageSquarePlus className="h-4 w-4" aria-hidden="true" /> Move hashtags here
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* R1446: more of a Threads thread after the first reply (Admin, Social platforms, New post types). */}
          {threadChains && supportsThread(pl) && (
            <div>
              <ThreadParts platform={pl} parts={d.thread ?? []} firstReply={d.firstComment} onChange={(thread) => set({ thread })} />
              <FieldChecks checks={p.checks} field="thread" id={`${id}-th-c`} />
            </div>
          )}
          </Group>
        )}

        {f.cover !== "none" && (
          <Group
            id={`${id}-g-cover`}
            title="Cover and thumbnail"
            summary={f.cover === "upload" ? "Set on Launch" : "From your video"}
            open={isOpen("cover")}
            onToggle={() => toggle("cover")}
          >
            <p className="flex items-start gap-2 text-[13px] text-muted-foreground">
              <ImageIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {f.cover === "upload" ? `You can add a cover for ${meta.name} on the Launch step.` : `${meta.name} uses a frame from your video as the cover.`}
            </p>
          </Group>
        )}

        {options && (
          <Group
            id={`${id}-g-options`}
            title={`${meta.name} settings`}
            summary={optionWords.length ? optionWords.join(", ") : "Defaults"}
            alert={bad("options") || optionProblems(pl, d.options).length > 0}
            open={isOpen("options")}
            onToggle={() => toggle("options")}
          >
            <TargetOptions platform={pl} options={d.options} onChange={(options) => set({ options })} bare />
          </Group>
        )}
        </div>
      </fieldset>

      <ul className="space-y-1.5" aria-label="Checks">
        {general.map((c) => (
          <li key={c.text} className={cn("flex items-center gap-2 text-[14px]", c.level === "error" ? "text-destructive" : c.level === "warning" ? "text-warning-ink" : "text-success-ink")}>
            {c.level === "ok" ? <Check className="h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />}
            <span className="sr-only">{c.level === "ok" ? "Good: " : c.level === "warning" ? "Heads up: " : "Fix: "}</span>
            {c.text}
          </li>
        ))}
        {blocked && !general.some((c) => c.level === "error") && (
          <li className="flex items-center gap-2 text-[14px] text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" /> Fix the notes above to send it here.
          </li>
        )}
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={d.reviewed && !blocked ? "outline" : "primary"}
          onClick={() => (d.reviewed ? set({ reviewed: false }) : p.onReviewed())}
          disabled={!d.enabled || blocked || busy || !connected || (!d.reviewed && !!p.proposals[pl])}
          aria-pressed={d.reviewed}
        >
          <motion.span animate={flash ? { scale: [1, 1.2, 1] } : {}} transition={{ duration: 0.45, ease: ease("out") }} className="inline-flex motion-reduce:transform-none">
            <Check className="h-4 w-4" />
          </motion.span>
          {d.reviewed ? "Approved" : "Approve"}
        </Button>
        <Button variant="ghost" onClick={() => p.onRewrite(pl)} disabled={!d.enabled || p.rewriting === pl || busy || offline} aria-describedby={`${id}-rw`}>
          <RefreshCw className={cn("h-4 w-4", p.rewriting === pl && "animate-spin motion-reduce:animate-none")} /> Rewrite this one
        </Button>
        <span id={`${id}-rw`} className="sr-only">Pip suggests new words. Nothing changes until you accept.</span>
        {restorable && (
          <Button variant="ghost" onClick={() => p.onRestore?.(pl)} disabled={busy}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" /> Restore Pip&apos;s version
          </Button>
        )}
      </div>
      </>
      )}
      {offline && <p className="text-[13px] text-muted-foreground">You&apos;re offline. Rewrites and connecting come back when you reconnect. Your edits are kept on this device.</p>}
    </div>
  );
}

/** R1484: one fold in the editor. A real button with aria-expanded; the closed part stays in the page, hidden. */
function Group(p: { id: string; title: string; summary?: string; alert?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div data-group="">
      <h4 className="m-0">
        <button
          type="button"
          aria-expanded={p.open}
          aria-controls={`${p.id}-panel`}
          onClick={p.onToggle}
          className={cn("flex min-h-12 w-full min-w-0 items-center gap-3 rounded-2xl px-4 text-left transition-[background-color] duration-hover ease-out motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary/30", FOCUS)}
        >
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{p.title}</span>
          {p.alert ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-destructive">
              <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" /> Needs a fix
            </span>
          ) : p.summary && !p.open ? (
            // R1485: only while folded. Open, the field's own counter shows the same number (it was there twice).
            <span className="max-w-[45%] truncate text-[13px] tabular-nums text-muted-foreground">{p.summary}</span>
          ) : null}
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none", p.open && "rotate-180")} aria-hidden="true" />
        </button>
      </h4>
      <div id={`${p.id}-panel`} hidden={!p.open} className="space-y-4 px-4 pb-4 pt-1">
        {p.children}
      </div>
    </div>
  );
}
