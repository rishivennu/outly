"use client";
import { whyLine } from "@/lib/ai/caption-engine";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { motion } from "framer-motion";
import Link from "next/link";
import { ChevronDown, PanelRightClose, PanelRightOpen, RotateCcw, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PostKindSwitch } from "./PostKindSwitch";
import { useToast } from "@/components/shared/Toast";
import { beginTurn } from "@/components/glass/turn";
import { defaultSchedule } from "@/components/shared/DateTimePicker";
import { api, ApiError, offerUpgrade, streamApi } from "@/lib/client/api";
import { track } from "@/lib/analytics/track";
import { limitsProblem, loadUploadLimits, upgradeFor, type UploadLimits } from "@/lib/client/upload";
import { uploads, type UploadSource } from "@/lib/client/upload-manager";
import { useOnline } from "@/lib/client/use-online";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { deletedLine, flashNext, StartOverDialog, takeFlash, type StartOverBusy } from "./StartOverDialog";
import type { CaptionTrack } from "@/lib/captions/edit";
import { handoffBatch, takeHandoff, takeSharedFile, validateVideoFile } from "@/lib/client/handoff";
import { useRouter } from "next/navigation";
import { BULK_MAX } from "@/lib/posts/bulk";
import { keyForPayload, newIdempotencyKey } from "@/lib/posts/bulk-submit";
import { openingMode } from "@/lib/calendar/booking";
import { PLATFORM_META, PLATFORMS, platformLength, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { Assistant } from "./Assistant";
import { askProposal, captionFinal, captionSource, NO_SUGGESTIONS, PANEL_OPEN, panelReducer, PIP_PANEL_KEY, pipOpensOn, pipTarget, routeCopy, suggest, type PipFooterId, type SuggestAction, type Suggestions } from "./assistant-state";
import { StepProgress, stepIndex } from "./StepProgress";
import { UploadCard, UploadFileCard, UploadTips, uniqueFiles } from "./UploadCard";
import { cardLayout, zoneMode } from "./step1/upload-view";
import { SavedDrafts } from "./SavedDrafts";
import { createFont } from "./font";
import { LaunchPanel, SCHEDULE_CHECKING, ScheduledView, scheduleCheckLine, type ScheduleCheck } from "./LaunchPanel";
import { pickedFromQueue, queueMovedLine } from "@/components/shared/NextSlotButton";
import type { QueueBooking } from "@/lib/slots-server";
import { PlatformDeck } from "./PlatformDeck";
import { LastUsedPrompt, lastUsedPlan, ReconnectNotice, reconnectList, samePlan, type AccountPlan, type LastPick } from "./DeckNotices";
import { PublishingView } from "./PublishingView";
import { RoomConflictDialog } from "@/components/schedule/RoomConflict";
import { roomConflictOf, type RoomConflict } from "@/lib/schedule/preview-core";
import { VideoFileBar, VideoStage } from "./VideoStage";
import { SaveDraft } from "./SaveDraft";
import { autosaveLine, choicesOn, destinationKey, destinationName, destinationPlan, destinations, draftTitle, enabledPlatforms, fallbackId, launchGate, oneAtATime, pickedAccount, placeAccounts, scheduleProblem, targetPayload, type DestAccount, type Hold, type Picks } from "./publish";
import { CaptionBurner } from "./CaptionBurner";
import { CaptionRunProvider, useCaptionBurning, useCaptionRunLine, useCaptionTranscribing, useCaptionWorkspace } from "./captions/CaptionRun";
import { PendingBurnNotice } from "./captions/PendingBurnNotice";
import { LanguageBar, PlanControl, PublishPick, useMultilingual, versionAlt, VersionTabs } from "./captions/Multilingual";
import { captionOrEmpty, emptyMulti, type MultiMeta } from "@/lib/captions/multilingual-core";
import { DraftForecast } from "./DraftForecast";
import { readFrames, readVideo } from "./frame";
import { primeGroove } from "./Groove";
import { ActionBar, barState, BURN_SEND, OFFLINE_SEND, PreviewSheet, type BarId, type SmartBar } from "./ActionBar";
import { legacyDraftCount, newDeviceId, openDrafts, type DeviceTarget } from "@/lib/client/device-drafts";
import { compactOptions, hasOptions } from "@/lib/target-options";
import { useDraftSync, type ServerDraft } from "@/lib/client/draft-sync";
import { classifySyncError } from "@/lib/client/draft-sync-core";
import { fmt, useUser } from "@/components/shell/UserContext";
import { SyncStatus } from "./SyncStatus";
import { ConflictDialog } from "./ConflictDialog";
import { emptyDraft, NOTES, type AccountView, type Draft, NO_WATCH, type MediaView, type PlatformCopy, type PostView, type Step, type UploadState, type WatchState } from "./types";
import { StoryComposer } from "./StoryComposer";
import { FRESH, hasCopy, withEditState } from "./review-state";
import { SubtitleStatusCard } from "./VideoSubtitles";
import type { PipActionsProps } from "./PipActions";
import { ASK_KEYS, CAPTION_ASK_LABEL, type CaptionAsk, type PipAsk } from "@/lib/ai/pip-asks";
import type { RedoReason } from "@/lib/ai/redo-core";
import { acceptRewrite, parseMeta, serializeMeta, startMeta, staleFor, switchMode, takeGenerated, captionKey, type CaptionMode, type StoryMeta } from "./story-meta";
import type { Prefill } from "@/lib/intelligence/planner-core";
import { acceptsOnOpen, editorEmpty, prefillToDraft, type PrefillDraft } from "@/lib/intelligence/prefill-core";
import type { ClipPrefill } from "@/lib/clipper/publish-core";
import { ADAPT_MAX, copyKey, firstSentence, isLongForm, LONG_FORM_SEC, timedTranscript, type AdaptTone } from "@/lib/ai/adapt-core";
import { T } from "@/lib/motion/tokens";
import { CreateResolver, type DraftEdits } from "./CreateResolver";
import { barView, createIssues, freshServerIssues, issuesFor, serverIssues, serverStamp, stepCounts, withServerIssues, type ServerIssue, type ServerStamp } from "./create-validation";
import { mergeIssues, type Issue } from "@/lib/client/validation-core";
import { ValidationStateProvider } from "@/components/shared/validation/ValidationState";
import { ReturnToApprovalAction } from "@/components/shared/validation/SmartErrorResolutionModal";
import type { CaptionFixAsk } from "@/components/shared/validation/InlineCaptionEditor";
import { connectOutcome, stashResolve, takeResolve } from "@/lib/client/resolve-stash";

interface Props {
  accounts: AccountView[];
  /** 1162: every account this person may post to; where a platform has several, Everywhere offers the choice. R1492: Launch lists them all, with their token health. */
  choices?: (AccountView & Pick<DestAccount, "needsReauth" | "noPublish">)[];
  initialPost: PostView | null;
  tz: string;
  connected: string | null;
  connectError: string | null;
  /** Story to start from: shared text, or an idea from the idea bank */
  initialStory?: string | null;
  /** "1" = a video arrived from the share sheet; "missed" = it was shared but couldn't be kept */
  shared?: string | null;
  /** `?local=` : a draft kept in this browser to pick up (lib/client/device-drafts). */
  restoreLocal?: string | null;
  /** `?post=` that no longer exists on the server (an expired draft): look for a copy in this browser. */
  missingPostId?: string | null;
  /** R1241: `?rec=` : a recommendation to start from (lib/intelligence/prefill-core). */
  recId?: string | null;
  /** R1323: `?clip=` : a rendered Shorts Clipper clip to post (its 9:16 file is already in the library). */
  clipId?: string | null;
  /** R1373: `?media=` : a video picked from the media library, already uploaded, so Step 1 is done on arrival. */
  libraryMedia?: MediaView | null;
  /** R1533: where the creator's last post went (a new post only), offered again on Everywhere. */
  lastUsed?: LastPick[] | null;
}

type Meta = { duration: number; width: number; height: number };
const ASSISTANT_PANEL = "create-assistant-panel";
/** R1540: how long a busy watch waits before its one automatic retry. */
const WATCH_RETRY_MS = 4000;
/** R1607: the watch waits this long at most for the language probe (a 30 s probe answers in 1 to 3 s). */
const SPEECH_WAIT_MS = 4000;
/** Resolves once the tab is visible again (or the watch is cancelled). */
const untilVisible = (signal: AbortSignal) =>
  new Promise<void>((ok) => {
    if (!document.hidden || signal.aborted) return ok();
    const done = () => {
      document.removeEventListener("visibilitychange", on);
      signal.removeEventListener("abort", done);
      ok();
    };
    const on = () => !document.hidden && done();
    document.addEventListener("visibilitychange", on);
    signal.addEventListener("abort", done);
  });
const LIVE = ["publishing", "published", "partial", "failed"];
/** The older version's drafts are offered once per tab, not on every visit to Create. */
let legacyOffered = false;

export function CreateWorkspace({ accounts: accountList, choices: choiceList, initialPost, tz, connected, connectError, initialStory, shared, restoreLocal, missingPostId, recId, clipId, libraryMedia, lastUsed }: Props) {
  const toast = useToast();
  // R1209 B: what Start over did (saved or deleted), said on the fresh Create it opened.
  useEffect(() => {
    const m = takeFlash();
    if (m) toast(m, "ok");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** The account each platform falls back to: the one the post is pinned to, else the picked profile, else the default (1037). */
  const defaults = useMemo(() => Object.fromEntries(accountList.map((a) => [a.platform, a])) as Partial<Record<Platform, AccountView>>, [accountList]);
  const choices = useMemo(() => choiceList ?? accountList, [choiceList, accountList]);
  /** R1492: every account Launch lists: the choices, plus an account a post from another workspace is still pinned to. */
  const pool = useMemo(() => [...choices, ...accountList.filter((a) => !choices.some((c) => c.id === a.id))], [choices, accountList]);
  /* R1492: a saved post's accounts, one per destination. Kept as a pick wherever there is a choice (two or more accounts
     here, two or more destinations, or one that has gone since), so Launch shows exactly where the post goes. */
  const startPicks = (p: Platform, rows: readonly { accountId: string | null }[]): Pick<Draft, "accountIds"> => {
    const ids = [...new Set(rows.map((r) => r.accountId ?? defaults[p]?.id ?? null).filter((x): x is string => !!x))];
    const here = choicesOn(p, pool);
    return ids.length > 1 || here.length > 1 || ids.some((id) => !here.some((c) => c.id === id)) ? { accountIds: ids } : {};
  };

  /* ---------------- video ---------------- */
  const [media, setMedia] = useState<MediaView | null>(initialPost?.media && initialPost.media.kind !== "none" ? initialPost.media : null);
  /** The current media for effects with empty deps (R1323 clip arrival checks it). */
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [localPoster, setLocalPoster] = useState<string | null>(null);
  const [localMeta, setLocalMeta] = useState<Meta | null>(null);
  const [upload, setUpload] = useState<UploadState>(initialPost ? { kind: "done" } : { kind: "idle" });
  const fileRef = useRef<File | null>(null);
  /** 1170: the upload was paused by the creator (so a save can say so rather than "add a video"). */
  const pausedRef = useRef(false);
  const justUploaded = useRef(false);
  const posterBlob = useRef<Blob | null>(null);
  const synced = useRef<string | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  /** R1596: the upload manager's job for the file on Step 1 (Cancel and a replaced file drop it there). */
  const uploadJob = useRef<string | null>(null);
  /** Resolves with the stored media when the current upload lands, or null if it fails or is cancelled. Save, launch and connect wait on it. */
  const mediaReady = useRef<Promise<MediaView | null> | null>(null);
  const uploadFail = useRef<string | null>(null);
  /** The clean video, kept while a captioned copy is in use so "without captions" is one click (no re-upload). */
  const [preCaption, setPreCaption] = useState<{ media: MediaView; file: File | null } | null>(null);
  /** Why the file just picked was turned away (format, size or storage), before any upload started. */
  const [pickError, setPickError] = useState<string | null>(null);
  /** A replacement file waiting for "Replace video?" to be confirmed. */
  const [replacing, setReplacing] = useState<File | null>(null);
  /** 1170: the server's upload facts (formats, per-file cap, storage left) for Step 1's card; never made up. */
  const [limits, setLimits] = useState<UploadLimits | null>(null);
  const [limitsFailed, setLimitsFailed] = useState(false);
  const router = useRouter();
  const [stopAsk, setStopAsk] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const online = useOnline();
  const user = useUser();
  const store = useMemo(() => openDrafts(user.id), [user.id]);
  const [conflict, setConflict] = useState<ServerDraft | null>(null);
  const [comparing, setComparing] = useState(false);
  /** Bumped when an older version's drafts move into this account, so the device drafts list reads them. */
  const [adopted, setAdopted] = useState(0);
  const baseRef = useRef<string | null>(initialPost?.updatedAt ?? null);
  /** The caption editor's track as it stands, kept with this browser's copy; and the one a restored copy brought back. */
  const captionsRef = useRef<CaptionTrack | null>(null);
  const [restoredTrack, setRestoredTrack] = useState<unknown>(null);

  /* ---------------- story + hooks ---------------- */
  const [step, setStep] = useState<Step>(() => {
    if (!initialPost) return "video";
    if (initialPost.status === "scheduled") return "launch";
    // R1209: a draft that has its main caption opens on Everywhere, where the platform captions are.
    if (initialPost.hook || initialPost.story?.trim()) return "everywhere";
    return "story";
  });
  const [story, setStory] = useState(initialPost?.story ?? initialStory ?? "");
  const [submittedStory, setSubmittedStory] = useState<string | null>(initialPost?.story ?? null);
  /** R1209 A1: who writes the main caption (Outlly or the creator), both boxes, Outlly's original and what it saw. */
  const [storyMeta, setStoryMeta] = useState<StoryMeta>(() => startMeta(initialPost?.storyMeta, initialPost?.story ?? initialStory));
  const metaRef = useRef(storyMeta);
  metaRef.current = storyMeta;
  /** Saved with the draft beside the caption (the open box's words come from the caption itself). */
  const metaJson = useMemo(() => serializeMeta(storyMeta, story), [storyMeta, story]);
  /* 1160: Pip watches the video as soon as it is added (frames read here from the file, so it does not wait on the
     upload) and offers the story; the creator uses it, edits it, or just types their own. Nothing is ever put in
     the box without a tap. */
  const [watch, setWatch] = useState<WatchState>(NO_WATCH);
  const watchAbort = useRef<AbortController | null>(null);
  /** R1607d: the frames last read for a video: Regenerate caption asks again without seeking through the file again. */
  const framesRead = useRef<{ url: string; frames: string[]; duration: number } | null>(null);
  /** The video Pip last watched (or tried to), so a failed watch can be asked again. */
  const watchUrl = useRef<string | null>(null);
  /** 1190: the creator asked for this watch, so a long video is read too. Set just before the call, used once. */
  const manualWatch = useRef(false);
  /** R1545: the caption a Regenerate turned down, and why; read (and cleared) by the next watch. */
  const redoNext = useRef<{ previous: string; reason: RedoReason | null } | null>(null);
  /** R1209 A1: where Outlly's caption goes when a watch lands (set each render, so it sees the box as it is). */
  const watched = useRef<(text: string, seen?: string) => void>(() => {});
  const rewritten = useRef<(text: string) => void>(() => {});
  /** R1209 B: once Start over's delete has begun nothing saves or writes again, so the draft can't come back by itself. */
  const wiping = useRef(false);
  const submittedRef = useRef<string | null>(null);
  submittedRef.current = submittedStory;
  const [hook, setHook] = useState<string | null>(initialPost?.hook ?? null);
  /** The creator's own wording of the Original caption, once they have edited it. Everything the writer is asked for comes from here. */
  const [editedOriginal, setEditedOriginal] = useState<string | null>(null);

  /* ---------------- 1190 "Write once. Outlly adapts it everywhere." ---------------- */
  /** What Pip wrote for each place, kept beside the drafts so Pip's version is always one tap away. */
  const [adapted, setAdapted] = useState<Partial<Record<Platform, PlatformCopy>>>({});
  const adaptedRef = useRef(adapted);
  adaptedRef.current = adapted;
  const [adaptWriting, setAdaptWriting] = useState<Platform[]>([]);
  const [adapting, setAdapting] = useState(false);
  const [adaptTone, setAdaptTone] = useState<AdaptTone | null>(null);
  const adaptAbort = useRef<AbortController | null>(null);

  /* ---------------- platforms ---------------- */
  const live = useLivePlatforms();
  const [drafts, setDrafts] = useState<Record<Platform, Draft>>(() => {
    const out = {} as Record<Platform, Draft>;
    for (const p of PLATFORMS) {
      const t = initialPost?.targets.find((x) => x.platform === p);
      out[p] = t
        ? { enabled: true, title: t.title ?? "", caption: t.caption ?? "", description: t.description ?? "", hashtags: t.hashtags ?? "", firstComment: t.firstComment ?? "", ...(t.options ? { options: t.options } : {}), ...(t.thread?.length ? { thread: t.thread } : {}), ...startPicks(p, initialPost!.targets.filter((x) => x.platform === p)), note: NOTES[p], reviewed: false }
        : emptyDraft(initialPost ? false : !!defaults[p] && live.includes(p));
    }
    if (initialPost && connected && (PLATFORMS as readonly string[]).includes(connected)) out[connected as Platform].enabled = true;
    return out;
  });
  /* 1162: where a platform has several accounts, the one the creator picked on Everywhere (kept on the draft) stands in
     for the default everywhere the account is shown: the deck, the preview, the launch list. A pick that is no longer
     one of the choices (disconnected, or shared no more) falls back to the default, and is never sent. */
  /* R1492: the accounts each place goes to (placeAccounts), and how many picked ones Launch can't find any more. */
  const picks = useMemo(() => {
    const out: Picks = {};
    for (const p of PLATFORMS) {
      const r = placeAccounts(p, drafts[p], fallbackId(p, drafts[p], pool, defaults), pool);
      out[p] = { accounts: r.ids.flatMap((id) => pool.filter((c) => c.id === id)), gone: r.gone };
    }
    return out;
  }, [drafts, pool, defaults]);
  /* R1492: where one account is shown for a place (the deck, the preview), it is the first one picked, a connected one first. */
  const accounts = useMemo(() => {
    const out = { ...defaults };
    for (const p of PLATFORMS) {
      const a = pickedAccount(p, drafts[p].accountId, choices);
      if (a) out[p] = a;
      const mine = picks[p]?.accounts ?? [];
      const lead = mine.find((x) => x.status === "connected") ?? mine[0];
      const view = lead && pool.find((c) => c.id === lead.id);
      if (view) out[p] = view;
    }
    return out;
  }, [defaults, choices, drafts, picks]);
  const options = useMemo(() => {
    const out: Partial<Record<Platform, AccountView[]>> = {};
    for (const a of choices) {
      if (a.status !== "connected") continue;
      const p = a.platform as Platform;
      (out[p] ??= []).push(a);
    }
    for (const p of PLATFORMS) if ((out[p]?.length ?? 0) < 2) delete out[p];
    return out;
  }, [choices]);
  const [rewriting, setRewriting] = useState<Platform | null>(null);
  /** Phase 3 (B2F): Pip's suggestions wait here for Accept or Skip; what Accept replaced is kept for Revert. */
  const [sugg, setSugg] = useState<Suggestions>(NO_SUGGESTIONS);
  /** R1198: the place Pip's asks work on. Step 2: the one last touched; Step 3: the one open in the editor. */
  const [pipFocus, setPipFocus] = useState<Platform | null>(null);
  const [deckActive, setDeckActive] = useState<Platform | null>(null);
  /** R1206: Launch's Fix it opens Everywhere on that one platform; cleared once the creator leaves Everywhere. */
  const [deckOpen, setDeckOpen] = useState<Platform | null>(null);
  useEffect(() => {
    if (step !== "everywhere") setDeckOpen(null);
  }, [step]);
  /** R1198: one ask in flight at a time, so the same request is never sent twice. */
  const [asking, setAsking] = useState<{ p: Platform; ask: PipAsk } | null>(null);
  const askingRef = useRef(false);
  /** R1206: an ask on Your caption itself, and its answer waiting under the box to apply or skip. */
  const [captionAsk, setCaptionAsk] = useState<CaptionAsk | null>(null);
  const [captionProposal, setCaptionProposal] = useState<{ text: string; why: string; ask: CaptionAsk | "regenerate"; from: string } | null>(null);
  /** R1198: on a phone the video preview above the editor folds away. */
  const [videoShut, setVideoShut] = useState(false);
  /** The drafts as last rendered, so copy that arrives mid-stream knows whether a draft already has words. */
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  /* ---------------- persistence ---------------- */
  const [postId, setPostId] = useState<string | null>(initialPost?.id ?? null);
  /** 1083: the creator's own cover image (stored on the post). */
  const [coverUrl, setCoverUrl] = useState<string | null>(initialPost?.coverUrl ?? null);
  const postIdRef = useRef<string | null>(initialPost?.id ?? null);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** This draft's copy in the browser. Resolved on mount (an existing copy is adopted), then saved as you go. */
  const deviceId = useRef<string | null>(initialPost || restoreLocal || missingPostId ? null : newDeviceId());
  const [deviceReady, setDeviceReady] = useState(!initialPost && !restoreLocal && !missingPostId);

  /* ---------------- launch ---------------- */
  // R1499: a draft with a saved time ahead opens on Schedule at that time, so Launch books it instead of sending it now.
  const [mode, setMode] = useState<"now" | "schedule">(() => openingMode(initialPost));
  const [when, setWhen] = useState<Date>(() => (initialPost?.scheduledAt ? new Date(initialPost.scheduledAt) : defaultSchedule(tz)));
  // R1431: the time Next queue slot handed over; while `when` still matches it, the launch asks the server to queue it.
  const [queuePick, setQueuePick] = useState<number | null>(null);
  const pickQueue = useCallback((d: Date) => {
    setWhen(d);
    setQueuePick(d.getTime());
  }, []);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  /** R1589: Schedule met the creator's posting limit on that day: the next free day, or that day anyway. */
  const [roomAsk, setRoomAsk] = useState<{ room: RoomConflict; how: "now" | "schedule" } | null>(null);
  /** R1478: the launch's Idempotency-Key. Kept while the same launch is sent again after a lost answer, so the server
   *  replays its success instead of a 409. The fingerprint holds the words too, so an edit after a lost answer gets a
   *  new key, and the key is dropped once answered and whenever the screen leaves editing (a later Stop + relaunch). */
  const launchKey = useRef<{ fingerprint: string; key: string } | null>(null);
  /** R1484: held while a launch runs, so a double click on Publish never sends twice (see oneAtATime). */
  const launchLock = useRef(false);
  /** Why the time picked can't be booked, from Launch's live check; the bar's Schedule post waits on it. */
  const [scheduleIssue, setScheduleIssue] = useState<string | null>(null);
  const [phase, setPhase] = useState<"edit" | "publishing" | "scheduled">(initialPost && LIVE.includes(initialPost.status) ? "publishing" : "edit");
  useEffect(() => {
    if (phase !== "edit") launchKey.current = null;
  }, [phase]);
  const [livePost, setLivePost] = useState<PostView | null>(initialPost && LIVE.includes(initialPost.status) ? initialPost : null);
  const [scheduledFor, setScheduledFor] = useState<string | null>(null);
  const [scheduledPost, setScheduledPost] = useState<PostView | null>(null);
  /** Phase 3: open or folded is the creator's choice and carries across every step, Launch included. */
  const [panel, panelDispatch] = useReducer(panelReducer, step, (s0: Step) => panelReducer(PANEL_OPEN, { t: "step", step: s0 }));
  useEffect(() => {
    panelDispatch({ t: "step", step });
  }, [step]);
  // 1170: Pip stays open or folded the way the creator left it, in this browser.
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(PIP_PANEL_KEY);
      if (v === "closed" || v === "open") panelDispatch({ t: "set", open: v === "open" });
    } catch {
      /* private mode: Pip just starts open */
    }
  }, []);
  /** R1206: the creator's own fold, read straight from this browser. Pip never opens itself over one. */
  const pipFolded = () => {
    try {
      return window.localStorage.getItem(PIP_PANEL_KEY) === "closed";
    } catch {
      return false;
    }
  };
  const togglePanel = () => {
    const open = !panel.open;
    panelDispatch({ t: "toggle" });
    try {
      window.localStorage.setItem(PIP_PANEL_KEY, open ? "open" : "closed");
    } catch {
      /* not remembered, still toggles */
    }
  };
  /** 1170: the furthest step reached this session, so going back never un-does a step, and whether Your Story has been open. */
  const [furthest, setFurthest] = useState<Step>(step);
  const storySeen = stepIndex(furthest) >= stepIndex("story");
  useEffect(() => {
    setFurthest((f) => (stepIndex(step) > stepIndex(f) ? step : f));
  }, [step]);

  /* 1152: one player for the page. The caption editor seeks it, reads its time and draws its live preview on the
     canvas laid over it; while captions are on it shows the clean video so the overlay never doubles a burned copy. */
  const capVideo = useRef<HTMLVideoElement>(null);
  const capCanvas = useRef<HTMLCanvasElement>(null);
  const [capLive, setCapLive] = useState(false);
  const onCapLive = useCallback((on: boolean) => setCapLive(on), []);
  /* Phase 4: one caption store for the whole of /create. A transcribe, translate or burn keeps going when the
     editor unmounts on a step change; it stops on Stop, a new video, leaving /create, or a reload (the store asks
     before the tab closes). Its lines still land in the draft through onTrackChange. */
  const capStore = useCaptionWorkspace();
  const capLine = useCaptionRunLine(capStore);
  const capBurning = useCaptionBurning(capStore);
  const capTranscribing = useCaptionTranscribing(capStore);

  /* 1152: the assistant is a side panel from 1280px; below that the same element opens as a drawer (one instance,
     so the conversation survives a resize, a close and a reopen). */
  const [wide, setWide] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const drawerFrom = useRef<HTMLElement | null>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1280px)");
    const f = () => setWide(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  const sheet = drawer && !wide;
  /** R1209 A3: Pip wider on a desktop, full screen on a phone. For this visit only: how the creator works right now. */
  const [pipBig, setPipBig] = useState(false);
  /** R1209 A3: how far the phone keyboard reaches into the sheet, so the sheet sits above it, never under it. */
  const [kbInset, setKbInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!sheet || !vv) return setKbInset(0);
    const f = () => setKbInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    f();
    vv.addEventListener("resize", f);
    vv.addEventListener("scroll", f);
    return () => {
      vv.removeEventListener("resize", f);
      vv.removeEventListener("scroll", f);
    };
  }, [sheet]);
  const openDrawer = useCallback(() => {
    drawerFrom.current = document.activeElement as HTMLElement | null;
    setDrawer(true);
  }, []);
  /** 1182: the floating Pip button, where focus lands when Pip closes after opening by itself. */
  const pipFab = useRef<HTMLButtonElement>(null);
  const closeDrawer = useCallback(() => {
    setDrawer(false);
    requestAnimationFrame(() => (drawerFrom.current?.isConnected ? drawerFrom.current : pipFab.current)?.focus?.());
  }, []);
  useEffect(() => {
    if (wide) setDrawer(false);
  }, [wide]);
  /* 1182: entering Your Video or Your Story opens Pip until the caption is final. Only on entering a step, so a
     keystroke, an edit or a tab switch never opens or folds it; a draft being restored is waited for first. This
     is not the creator's own choice, so it is not written to this browser. */
  const pipStep = useRef<Step | null>(null);
  useEffect(() => {
    if (phase !== "edit") {
      pipStep.current = null;
      return;
    }
    if (!deviceReady || pipStep.current === step) return;
    pipStep.current = step;
    if (!pipOpensOn(step, captionFinal(hook))) return;
    // R1206: once Pip is folded it stays folded, on every step and every visit, until the creator opens it again.
    if (pipFolded()) return;
    if (window.matchMedia("(min-width: 1280px)").matches) panelDispatch({ t: "set", open: true });
    // R1215 (user 11-19): on a phone the sheet pops on Your Story (step 2), where Pip's asks work on the captions,
    // and never on Your Video (step 1), where it covered the upload card. Everywhere and Launch keep the FAB.
    else if (step === "story") {
      drawerFrom.current = null;
      setDrawer(true);
    }
  }, [step, phase, hook, deviceReady]);
  useEffect(() => {
    if (!sheet) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => drawerClose.current?.focus());
    return () => {
      document.body.style.overflow = prev;
    };
  }, [sheet]);
  const onDrawerKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeDrawer();
      return;
    }
    if (e.key !== "Tab" || !drawerRef.current) return;
    // Keep Tab inside the open drawer.
    const f = [...drawerRef.current.querySelectorAll<HTMLElement>('button:not([disabled]),textarea:not([disabled]),input:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
    else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
  };

  const meta = useMemo(
    () => ({ duration: media?.duration ?? localMeta?.duration ?? null, width: media?.width ?? localMeta?.width ?? null, height: media?.height ?? localMeta?.height ?? null, size: media?.size ?? fileRef.current?.size ?? null, mimeType: media?.mimeType ?? fileRef.current?.type ?? null }),
    [media, localMeta],
  );
  const src = localUrl ?? (media?.url || null);
  const poster = localPoster ?? media?.thumbnailUrl ?? null;
  const hasMedia = !!(media || localUrl);
  /** 1190: over three minutes, or landscape. YouTube then gets a regular video's title and description, never #Shorts. */
  const longForm = isLongForm(meta);
  /** The places a caption is written for: switched on here, and live on Outlly. */
  const adaptPlaces = enabledPlatforms(drafts).filter((pl) => live.includes(pl));
  const someAdapted = adaptPlaces.some((pl) => adapted[pl]);
  /** R1209: the main caption from Your Story. Everywhere opens on it, and every platform's caption is written from it. */
  const caption = story.trim();

  /* ================= R1600: the caption in more than one language ================= */
  const setMl = useCallback((f: (m: MultiMeta) => MultiMeta) => {
    const next = f(metaRef.current.ml ?? emptyMulti());
    metaRef.current = { ...metaRef.current, ml: next };
    setStoryMeta((m) => ({ ...m, ml: next }));
  }, []);
  const ml = useMultilingual({
    ml: storyMeta.ml,
    setMl,
    story,
    seen: storyMeta.seen || (watch.kind === "ready" ? (watch.seen ?? "") : ""),
    transcript: () => captionsRef.current?.cues.map((c) => c.text.trim()).filter(Boolean).join("\n") ?? "",
    postId: () => postIdRef.current,
    mediaId: media?.id ?? null,
    mediaUrl: media?.url || null,
    online: online !== false,
    toast,
    replaceStory: (text) => watched.current(text, metaRef.current.seen || undefined),
    onRewritten: (text) => rewritten.current(text),
  });
  const mlRef = useRef(ml);
  mlRef.current = ml;

  /* ================= Pip watches the video (1160) ================= */
  const watchVideo = useCallback(async (url: string) => {
    const manual = manualWatch.current;
    manualWatch.current = false;
    const redo = manual ? redoNext.current : null;
    redoNext.current = null;
    watchAbort.current?.abort();
    const ctrl = new AbortController();
    watchAbort.current = ctrl;
    watchUrl.current = url;
    setWatch({ kind: "watching" });
    try {
      const began = performance.now();
      const kept = framesRead.current?.url === url ? framesRead.current : null;
      let { frames, duration } = kept ?? (await readFrames(url, 4, ctrl.signal));
      if (ctrl.signal.aborted) return;
      // R1607: a hidden tab pauses video decoding, so no frame could be read: read again once the tab is back.
      if (!frames.length && document.hidden) {
        await untilVisible(ctrl.signal);
        if (ctrl.signal.aborted) return;
        ({ frames, duration } = await readFrames(url, 4, ctrl.signal));
        if (ctrl.signal.aborted) return;
      }
      if (!frames.length) return setWatch({ kind: "failed" });
      framesRead.current = { url, frames, duration };
      const read = performance.now();
      // 1190: a long video takes longer to read, so Pip only watches it when the creator asks.
      if (!manual && duration > LONG_FORM_SEC) return setWatch(NO_WATCH);
      // R1607: without subtitles the watch gets the words the language probe heard, and the language to write in.
      const spoken = await mlRef.current.speech(SPEECH_WAIT_MS);
      if (ctrl.signal.aborted) return;
      const heardAt = performance.now();
      const heard = captionsRef.current?.cues.map((c) => c.text.trim()).filter(Boolean).join("\n") || spoken.heard || undefined;
      const language = mlRef.current.ml.pick ? spoken.language : captionsRef.current?.lang || spoken.language;
      // R1209 A1: a watch the creator asked for (Generate or Regenerate caption) says why it stopped; an automatic one stays quiet.
      const body = {
        frames,
        duration,
        transcript: heard,
        auto: !manual,
        ...(language ? { language } : {}),
        ...(redo ? { redo } : {}),
        ...(postIdRef.current ? { postId: postIdRef.current } : {}),
      };
      const ticketRef = postIdRef.current ?? "";
      const ask = () => api<{ story?: string; seen?: string; skipped?: string; ticket?: string }>("/api/ai/video-caption", { method: "POST", json: body, signal: ctrl.signal });
      // R1540: a busy assistant gets one more try on its own after a short wait (the server gives the allowance back when it fails).
      const BUSY = new Error("busy");
      const r = await ask()
        .then((x) => (x.skipped === "busy" ? Promise.reject(BUSY) : x))
        .catch(async (e) => {
          if (ctrl.signal.aborted || !(e === BUSY || (e instanceof ApiError && e.status === 503))) throw e;
          await new Promise((ok) => setTimeout(ok, WATCH_RETRY_MS));
          if (ctrl.signal.aborted) throw e;
          return ask();
        });
      if (ctrl.signal.aborted) return;
      // R1607d: where a watch's time goes, for the console (no words, no ids).
      console.info(`[watch] frames ${Math.round(read - began)} ms${kept ? " (kept)" : ""}, speech wait ${Math.round(heardAt - read)} ms, caption ${Math.round(performance.now() - heardAt)} ms`);
      // A plan or quota stop stays quiet (the plan says so elsewhere); a busy AI is said out loud, with a retry (1174).
      // R1600: a caption that is only the file's name is no caption: the box stays empty, "Caption needed".
      const story = captionOrEmpty(r.story, fileRef.current?.name).trim();
      if (r.skipped === "busy" || (!r.skipped && !story)) return setWatch({ kind: "failed" });
      if (r.skipped || !story) return setWatch(NO_WATCH);
      setWatch({ kind: "ready", story, ...(r.seen?.trim() ? { seen: r.seen.trim() } : {}) });
      watched.current(story, r.seen);
      mlRef.current.afterWatch(r.ticket, ticketRef);
    } catch (e) {
      // the creator can always tell the story themselves
      if (!ctrl.signal.aborted) setWatch({ kind: "failed", ...(e instanceof ApiError && e.status !== 503 ? { why: e.message } : {}) });
    } finally {
      if (watchAbort.current === ctrl) watchAbort.current = null;
    }
  }, []);
  const stopWatching = useCallback(() => {
    watchAbort.current?.abort();
    watchAbort.current = null;
    setWatch(NO_WATCH);
  }, []);

  /* ================= upload ================= */
  const startUpload = useCallback(
    async (file: File, objectUrl?: string, resume?: { progress: number }, o?: { watch?: boolean; source?: UploadSource }) => {
      uploadAbort.current?.abort();
      const same = fileRef.current === file;
      // R1193: a different file takes over, so the old one's unfinished upload is dropped on the server too.
      if (fileRef.current && fileRef.current !== file && uploadJob.current) void uploads().cancel(uploadJob.current);
      const ctrl = new AbortController();
      uploadAbort.current = ctrl;
      fileRef.current = file;
      pausedRef.current = false;
      synced.current = null;
      setMedia(null);
      // R1323 review: a new file means the post is no longer the clip's render, so the first save must not link it.
      if (recOrigin.current?.clipId) recOrigin.current = recOrigin.current.recommendationId || recOrigin.current.adaptedFromPostId ? { ...recOrigin.current, clipId: undefined } : null;
      const url = objectUrl ?? URL.createObjectURL(file);
      setLocalUrl((old) => (old && old !== url && URL.revokeObjectURL(old), url));
      setUpload({ kind: "uploading", progress: resume?.progress ?? 0 });
      // 1170: Step 1 stays put while it uploads, with its own progress; Continue opens once the server has it.
      // Resuming the same file keeps its poster, length and Pip's read of it; only the transfer starts again.
      if (!resume) {
        posterBlob.current = null;
        setLocalMeta(null);
        setLocalPoster((old) => (old && URL.revokeObjectURL(old), null));
        // A story already sent stays the creator's; Pip only watches when the story is still to be told.
        // R1209 A1: and once per video. The same file again (a retry), a captioned or cut copy, a replacement or a
        // draft brought back is never read again; Regenerate caption on Your Story is the creator's own ask.
        const look = o?.watch ?? (!same && submittedRef.current === null && !metaRef.current.original);
        if (look) void watchVideo(url);
        else if (!same) stopWatching();
        // R1600: the spoken language is heard in the background, beside the watch and the upload, never before them.
        if (look) mlRef.current.reset();
        if (look || (!same && !metaRef.current.ml?.det)) void mlRef.current.hear(file);
      }

      if (!resume) readVideo(url)
        .then((m) => {
          setLocalMeta({ duration: m.duration, width: m.width, height: m.height });
          if (m.poster) {
            posterBlob.current = m.poster;
            setLocalPoster(URL.createObjectURL(m.poster));
          }
        })
        .catch(() => {});

      uploadFail.current = null;
      const run = (async () => {
        try {
          const r = await uploads().upload<MediaView>(file, (p, eta, info) => { if (!ctrl.signal.aborted) setUpload({ kind: "uploading", progress: p, eta, info }); }, ctrl.signal, { source: o?.source ?? "create", resumeKey: deviceId.current ?? undefined, onJob: (id) => (uploadJob.current = id) });
          if (ctrl.signal.aborted) return null;
          setMedia(r.media);
          setUpload({ kind: "done" });
          justUploaded.current = true;
          return r.media;
        } catch (e) {
          if (ctrl.signal.aborted) return null;
          const message = !navigator.onLine ? "You're offline. It picks up again when you reconnect." : e instanceof ApiError ? e.message : "Something got in the way.";
          uploadFail.current = message;
          setUpload({ kind: "failed", message });
          // The card may be off screen by now (the creator can be on Your Story while it uploads), so say it out loud too.
          if (navigator.onLine) toast(`Your video didn't upload. ${message}`, "error");
          return null;
        }
      })();
      mediaReady.current = run;
      await run;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /** A file from the drop zone or Replace: checked against the server's limits first, so a refusal costs nothing. */
  const pickFile = useCallback(
    async (file: File) => {
      setPickError(null);
      const lim = await loadUploadLimits().catch(() => null); // offline or unreachable: the upload says why itself
      const bad = lim && limitsProblem(file, lim);
      if (bad) {
        setPickError(bad.message);
        const sell = upgradeFor(bad.kind);
        if (sell) offerUpgrade(bad.message, sell);
        else toast(bad.message, "error");
        return;
      }
      // R1209 A1: a different video picked by the creator is read again (an edited caption gets a suggestion, never an overwrite).
      void startUpload(file, undefined, undefined, { watch: fileRef.current !== file && submittedRef.current === null });
    },
    [startUpload, toast],
  );

  /** 1170: Pause stops the transfer but keeps the file; Resume (retryUpload) sends it again from what already landed. */
  const pauseUpload = useCallback(() => {
    if (upload.kind !== "uploading") return;
    const at = upload.progress;
    uploadAbort.current?.abort();
    uploadAbort.current = null;
    mediaReady.current = null;
    pausedRef.current = true;
    setUpload({ kind: "paused", progress: at });
  }, [upload]);

  /** Resume the paused file. TUS and multipart pick up what already landed; a plain upload starts again and the bar shows it. */
  const resumeUpload = useCallback(() => {
    if (fileRef.current && upload.kind === "paused") void startUpload(fileRef.current, localUrl ?? undefined, { progress: upload.progress });
  }, [startUpload, localUrl, upload]);

  /** 1170: what Step 1's card hands over. One video uploads here; several go to the batch planner. */
  const takeFiles = useCallback(
    (files: File[]) => {
      const { files: list, dropped } = uniqueFiles(files);
      if (dropped) toast(dropped === 1 ? "That video was in there twice, so it's added once." : `${dropped} videos were in there twice, so each is added once.`, "info");
      if (list.length === 1) return void pickFile(list[0]);
      // A batch goes to connected places; with none yet, the first video still starts here.
      if (!accountList.some((a) => a.status === "connected")) {
        toast("Planning a batch needs a connected account. Starting with your first video for now.", "info");
        return void pickFile(list[0]);
      }
      if (list.length > BULK_MAX) toast(`A batch holds up to ${BULK_MAX} videos, so the first ${BULK_MAX} are in.`, "info");
      handoffBatch(list.slice(0, BULK_MAX)); // read once by the planner; a stale batch expires on its own
      router.push("/create/bulk");
    },
    [pickFile, router, toast, accountList],
  );

  /** Same file again; TUS and multipart pick up from what already landed. */
  const retryUpload = useCallback(() => {
    if (fileRef.current) void startUpload(fileRef.current, localUrl ?? undefined);
  }, [startUpload, localUrl]);

  /** Cancel in flight: abort the transfer, drop the local preview, back to an empty stage. */
  const cancelUpload = useCallback(() => {
    uploadAbort.current?.abort();
    uploadAbort.current = null;
    // R1193: Cancel is for good. Pause keeps the upload; this forgets it here and drops its parts on the server.
    if (uploadJob.current) void uploads().cancel(uploadJob.current);
    uploadJob.current = null;
    stopWatching();
    mediaReady.current = null;
    uploadFail.current = null;
    pausedRef.current = false;
    fileRef.current = null;
    posterBlob.current = null;
    setMedia(null);
    setLocalMeta(null);
    setLocalPoster((old) => (old && URL.revokeObjectURL(old), null));
    setLocalUrl((old) => (old && URL.revokeObjectURL(old), null));
    setUpload({ kind: "idle" });
    setStep("video");
    if (!postIdRef.current && deviceId.current) void store.remove(deviceId.current);
    if (window.location.search.includes("local=")) window.history.replaceState(null, "", "/create");
  }, [store]);

  // A transfer that failed because the connection went: start it again as soon as it is back.
  useEffect(() => {
    if (online && upload.kind === "failed" && fileRef.current && uploadFail.current?.startsWith("You're offline")) retryUpload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  // Browser-measured metadata + poster frame go up once both the upload and the read have finished.
  useEffect(() => {
    if (!media || !localMeta || synced.current === media.id) return;
    synced.current = media.id;
    (async () => {
      try {
        let m = (await api<{ media: MediaView }>(`/api/media/${media.id}`, { method: "PATCH", json: { duration: localMeta.duration || undefined, width: localMeta.width || undefined, height: localMeta.height || undefined } })).media;
        if (posterBlob.current) {
          m = (await api<{ media: MediaView }>(`/api/media/${media.id}/thumbnail`, { method: "PUT", body: posterBlob.current, headers: { "content-type": "image/jpeg" } })).media;
        }
        setMedia((cur) => (cur?.id === m.id ? { ...m, url: cur.url ?? m.url } : cur));
      } catch {
        /* metadata is a nicety; server-side probing covers it when available */
      }
    })();
  }, [media, localMeta]);

  useEffect(() => {
    const h = takeHandoff();
    if (h) startUpload(h.file, h.objectUrl);
    else if (shared === "1" && !initialPost)
      void takeSharedFile().then((f) => {
        if (!f) return toast("The shared video didn't come through. Pick it again below.", "info");
        const bad = validateVideoFile(f);
        if (bad) return toast(bad, "error");
        startUpload(f, URL.createObjectURL(f), undefined, { source: "share" });
      });
    else if (shared === "missed") toast("The shared video didn't come through. Pick it again below.", "info");
    if (connected && (PLATFORMS as readonly string[]).includes(connected)) toast(`${PLATFORM_META[connected as Platform].name} is connected.`);
    if (connectError) toast("That connection didn't go through. Let's try again.", "info");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let alive = true;
    loadUploadLimits().then(
      (l) => alive && setLimits(l),
      () => alive && setLimitsFailed(true),
    );
    return () => {
      alive = false;
    };
  }, []);

  // The copy in this browser: adopt it for a server draft, or bring a draft back from it.
  useEffect(() => {
    let alive = true;
    (async () => {
      if (initialPost) {
        const found = await store.findByPost(initialPost.id);
        deviceId.current = found?.id ?? `p_${initialPost.id}`;
      } else if (restoreLocal || missingPostId) {
        const found = restoreLocal ? await store.get(restoreLocal) : await store.findByPost(missingPostId!).then((d) => (d ? store.get(d.id) : null));
        if (!alive) return;
        if (found?.draft.postId && restoreLocal) {
          // The server still has it: open that one, it is the fuller copy.
          const onServer = await api<{ post: PostView }>(`/api/posts/${found.draft.postId}`).catch(() => null);
          if (onServer) return window.location.replace(`/create?post=${onServer.post.id}`);
        }
        if (found) {
          const d = found.draft;
          deviceId.current = d.id;
          // The server copy is gone: the next sync makes a new draft instead of editing the missing one.
          if (d.postId) await store.update(d.id, { postId: null, baseUpdatedAt: null });
          baseRef.current = null;
          postIdRef.current = null;
          setPostId(null);
          setCoverUrl(null);
          window.history.replaceState(null, "", "/create");
          setStory(d.story);
          setCaptionProposal(null);
          setSubmittedStory(d.story || null);
          const sm = startMeta(d.storyMeta, d.story);
          metaRef.current = sm;
          setStoryMeta(sm);
          setRestoredTrack(d.captions ?? null);
          if (d.adapted && typeof d.adapted === "object") setAdapted(d.adapted as Partial<Record<Platform, PlatformCopy>>);
          setHook(d.hook);
          setDrafts((cur) => {
            const out = { ...cur };
            for (const p of PLATFORMS) {
              const t = d.targets[p];
              if (t) out[p] = { ...cur[p], ...t, note: NOTES[p], reviewed: false };
            }
            return out;
          });
          // R1330: the video may already be on Outlly (a Clipper render never had a file in this tab; a finished upload
          // has one but needs no second trip). Adopt it when the server still has it; otherwise fall back to the file.
          const onOutlly = d.mediaId ? await api<{ media: MediaView }>(`/api/media/${encodeURIComponent(d.mediaId)}`).then((r) => r.media, () => null) : null;
          if (!alive) return;
          if (onOutlly) {
            uploadAbort.current?.abort();
            synced.current = onOutlly.id;
            setMedia(onOutlly);
            setUpload({ kind: "done" });
            if (d.clipId) recOrigin.current = { ...(recOrigin.current ?? {}), clipId: d.clipId };
            setStep(d.hook || d.story?.trim() ? "everywhere" : "story");
            toast(missingPostId ? "That draft was no longer on Outlly, so we brought it back from this device." : "Picked up where you left off.", "info");
          } else if (found.video) {
            // R1209 A1: Outlly already wrote (or the creator wrote) this caption: the video is not read again.
            void startUpload(found.video, undefined, undefined, { watch: !d.story?.trim() && !sm.original });
            setStep(d.hook || d.story?.trim() ? "everywhere" : "story");
            toast(missingPostId ? "That draft was no longer on Outlly, so we brought it back from this device. Uploading the video again." : "Picked up where you left off. Uploading the video again.", "info");
          } else {
            setStep("video");
            toast("Your words are back. Add the video again to carry on.", "info");
          }
        } else {
          if (restoreLocal) window.history.replaceState(null, "", "/create");
          toast(missingPostId ? "That draft is gone. It was deleted, maybe on another device." : "That draft isn't on this device any more.", "info");
        }
      }
      deviceId.current ??= newDeviceId();
      if (alive) setDeviceReady(true);
      // An older version of Outlly kept drafts outside any account: offer them once a visit, never adopt them silently.
      if (!initialPost && !restoreLocal && !missingPostId && !legacyOffered) {
        const n = await legacyDraftCount();
        if (!alive || !n) return;
        legacyOffered = true;
        toast(`${n === 1 ? "1 draft" : `${n} drafts`} from an older version of Outlly ${n === 1 ? "is" : "are"} on this device. Anyone who used this browser may have made ${n === 1 ? "it" : "them"}.`, "info", {
          action: {
            label: n === 1 ? "It's mine, add it" : "They're mine, add them",
            onClick: () =>
              void store.adoptLegacy().then((moved) => {
                setAdopted((v) => v + 1);
                toast(moved ? `Added ${moved === 1 ? "1 draft" : `${moved} drafts`} to your drafts on this device.` : "Those drafts couldn't be moved. They're still on this device.", moved ? "ok" : "error");
              }),
          },
        });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- R1241: started from a recommendation (/create?rec=<id>) ---------------- */
  /** Sent with the first save only: the new post joins its source's item and the recommendation is linked to it. */
  const recOrigin = useRef<(Partial<Pick<PrefillDraft, "adaptedFromPostId" | "recommendationId">> & { clipId?: string }) | null>(null);
  const recFields = () => (postIdRef.current || !recOrigin.current ? {} : recOrigin.current);
  const [fromRec, setFromRec] = useState<PrefillDraft | null>(null);
  /** Words were already here when the recommendation arrived: the creator picks, nothing is overwritten. */
  const [recOffer, setRecOffer] = useState<PrefillDraft | null>(null);
  const emptyRef = useRef(true);
  emptyRef.current = editorEmpty({ story, hook, captions: PLATFORMS.map((p) => drafts[p].caption) });
  const applyRec = (d: PrefillDraft) => {
    setRecOffer(null);
    setStory(d.story);
    setCaptionProposal(null);
    const sm = startMeta(null, d.story);
    metaRef.current = sm;
    setStoryMeta(sm);
    const on = d.platforms.filter((p) => live.includes(p));
    if (on.length)
      setDrafts((cur) => {
        const out = { ...cur };
        for (const p of PLATFORMS) out[p] = { ...cur[p], enabled: on.includes(p) };
        return out;
      });
    recOrigin.current = { recommendationId: d.recommendationId, ...(d.adaptedFromPostId ? { adaptedFromPostId: d.adaptedFromPostId } : {}) };
    setFromRec(d);
  };
  useEffect(() => {
    if (!recId || initialPost) return;
    let alive = true;
    (async () => {
      const r = await api<{ recommendation: { id: string; status: string }; prefill: Prefill }>(`/api/recommendations/${encodeURIComponent(recId)}`).catch(() => null);
      // Off the URL, so a reload does not apply it again.
      window.history.replaceState(null, "", "/create");
      if (!alive) return;
      if (!r) return toast("We couldn't open that recommendation. You can still start your post here.", "info");
      // Only open and saved ones can be accepted; the planner's 5 s window absorbs a double mount.
      if (acceptsOnOpen(r.recommendation.status)) void api(`/api/recommendations/${encodeURIComponent(r.recommendation.id)}`, { method: "POST", json: { action: "accept" } }).catch(() => undefined);
      const d = prefillToDraft(r.prefill, { recommendationId: r.recommendation.id });
      if (emptyRef.current) applyRec(d);
      else setRecOffer(d);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- R1373: a video picked from the media library (/create?media=<id>) ---------------- */
  // The file is already an owned Media, so nothing uploads: it becomes this post's video and the creator starts on
  // the caption. A video already here is never swapped out from under them.
  useEffect(() => {
    if (!libraryMedia || initialPost) return;
    window.history.replaceState(null, "", "/create");
    if (fileRef.current || mediaRef.current) {
      toast("You already have a video here, so the file from your library was not swapped in.", "info");
      return;
    }
    uploadAbort.current?.abort();
    synced.current = libraryMedia.id;
    setMedia(libraryMedia);
    setUpload({ kind: "done" });
    setStep("story");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- R1323: posting a Shorts Clipper clip (/create?clip=<id>) ---------------- */
  // The rendered 9:16 file is already an owned Media, so Step 1 is done on arrival; the clip's words fill the caption
  // and hook when the boxes are empty (words already here are kept, the creator is told). The first save carries the
  // clip id so the post is linked back to it.
  useEffect(() => {
    if (!clipId || initialPost) return;
    let alive = true;
    (async () => {
      const r = await api<{ clip: { id: string; status: string }; media: MediaView; prefill: ClipPrefill }>(`/api/clipper/clips/${encodeURIComponent(clipId)}/publish`).catch((e: unknown) => (e instanceof ApiError ? e : null));
      window.history.replaceState(null, "", "/create");
      if (!alive) return;
      if (r instanceof ApiError && r.code === "ALREADY_POSTED" && typeof r.data?.postId === "string") {
        toast("This clip already has a post. Here it is.", "info");
        return router.replace(`/create?post=${encodeURIComponent(r.data.postId)}`);
      }
      if (!r || r instanceof ApiError) return toast(r instanceof ApiError ? r.message : "We couldn't open that clip. You can still start your post here.", "info");
      if (fileRef.current || mediaRef.current) return toast("You already have a video here, so the clip was not swapped in. Open it from the Clipper when this one is done.", "info");
      uploadAbort.current?.abort();
      synced.current = r.media.id;
      setMedia(r.media);
      setUpload({ kind: "done" });
      recOrigin.current = { ...(recOrigin.current ?? {}), clipId: r.clip.id };
      if (emptyRef.current) {
        setStory(r.prefill.story);
        setCaptionProposal(null);
        // R1602: the clip's language (its own part of the transcript) is known already: the versions follow without a probe.
        const lang = r.prefill.language;
        const sm = { ...startMeta(null, r.prefill.story), ...(lang ? { ml: { ...emptyMulti(), det: lang.det } } : {}) };
        metaRef.current = sm;
        setStoryMeta(sm);
        setSubmittedStory(r.prefill.story);
        if (r.prefill.hook) setHook(r.prefill.hook);
        const on = r.prefill.platforms.filter((p) => live.includes(p));
        if (on.length)
          setDrafts((cur) => {
            const out = { ...cur };
            for (const p of PLATFORMS) out[p] = { ...cur[p], enabled: on.includes(p) };
            return out;
          });
        setStep("everywhere");
      } else {
        toast("Your words were kept; the clip's caption was not applied.", "info");
        setStep("story");
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The one server writer while editing: every local save is followed by a sync of the same words.
  const sync = useDraftSync({
    userId: user.id,
    draftKey: deviceReady ? deviceId.current : null,
    postId,
    baseUpdatedAt: initialPost?.updatedAt ?? null,
    getPayload: () =>
      !wiping.current && media && phase === "edit"
        ? { mediaId: media.id, title: draftTitle({ drafts, hook, filename: media.filename ?? fileRef.current?.name }), story, storyMeta: metaJson, hook, targets: targetPayload(drafts, pool, defaults), ...recFields() }
        : null,
    onSynced: (p) => {
      baseRef.current = p.updatedAt;
      if (!postIdRef.current) {
        postIdRef.current = p.id;
        setPostId(p.id);
        window.history.replaceState(null, "", `/create?post=${p.id}`);
      }
      setSaved("saved");
      setSavedAt(new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
      if (p.recreated) toast("That draft was removed elsewhere, so we saved it again.", "info");
    },
    onGone: () => {
      postIdRef.current = null;
      baseRef.current = null;
      setPostId(null);
    },
    onConflict: (server) => {
      setConflict(server);
      setComparing(true);
    },
  });
  const keepServer = (server: ServerDraft) => {
    // R1209 A1: their modes and boxes come too, when stored; otherwise the open box simply takes their words.
    const sm = parseMeta(server.storyMeta);
    if (sm) {
      metaRef.current = sm;
      setStoryMeta(sm);
    }
    setStory(server.story ?? "");
    setCaptionProposal(null);
    setSubmittedStory(server.story || null);
    setHook(server.hook ?? null);
    setDrafts((cur) => {
      const out = { ...cur };
      for (const t of server.targets ?? []) {
        const p = t.platform as Platform;
        if (!out[p]) continue;
        out[p] = { ...out[p], enabled: t.enabled ?? out[p].enabled, title: t.title ?? "", caption: t.caption ?? "", description: t.description ?? "", hashtags: t.hashtags ?? "", firstComment: t.firstComment ?? "", ...(t.thread ? { thread: t.thread } : {}), ...(hasOptions(p) ? { options: compactOptions(p, t.options) ?? {} } : {}), reviewed: false };
      }
      // R1492: the server's copy names its accounts, one row each: those become the picks.
      for (const p of PLATFORMS) {
        const rows = (server.targets ?? []).filter((t) => t.platform === p).map((t) => ({ accountId: t.socialAccountId ?? null }));
        if (rows.length) out[p] = { ...out[p], accountIds: undefined, ...startPicks(p, rows) };
      }
      return out;
    });
    baseRef.current = server.updatedAt;
    sync.resolveConflict("server", server);
  };

  // A video that just landed goes up as a draft straight away, not after the next keystroke.
  useEffect(() => {
    if (!media || !justUploaded.current) return;
    justUploaded.current = false;
    void sync.syncNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media]);

  // Save as you go, to this browser: words every change, the video once. Caption edits reach it through the ref,
  // so typing in the caption editor never re-renders the whole workspace.
  const writeLocal = useRef<() => void>(() => {});
  writeLocal.current = () => {
    if (wiping.current || !deviceReady || phase !== "edit" || !hasMedia || !deviceId.current) return;
    const id = deviceId.current;
    {
      const filename = media?.filename ?? fileRef.current?.name ?? null;
      const targets: Record<string, DeviceTarget> = {};
      for (const p of PLATFORMS) {
        const x = drafts[p];
        targets[p] = { enabled: x.enabled, title: x.title, caption: x.caption, description: x.description, hashtags: x.hashtags, firstComment: x.firstComment, accountId: x.accountId ?? null, ...(x.accountIds ? { accountIds: x.accountIds } : {}), ...(x.options !== undefined ? { options: x.options } : {}), ...(x.thread !== undefined ? { thread: x.thread } : {}) };
      }
      const schedule = { at: mode === "schedule" ? when.toISOString() : null, tz };
      // R1330: a video Outlly already holds (a Clipper render has no file in this tab at all) is remembered by id, with the
      // clip it came from, so a reload adopts it instead of asking for the file and the first save still links the clip.
      const mediaId = media && upload.kind === "done" ? media.id : null;
      const clipId = recOrigin.current?.clipId ?? null;
      const written = store
        .save({ id, postId, title: draftTitle({ drafts, hook, filename }), story, storyMeta: metaJson, hook, targets, filename, poster: posterBlob.current, captions: captionsRef.current ?? undefined, adapted: adaptedRef.current, baseUpdatedAt: baseRef.current ?? undefined, schedule, mediaId, clipId }, fileRef.current)
        .then((ok) => {
          // Not on Outlly yet: put this copy in the address, so a reload picks it straight back up.
          if (ok && !postIdRef.current && window.location.pathname === "/create" && !window.location.search) window.history.replaceState(null, "", `/create?local=${encodeURIComponent(id)}`);
          return ok;
        });
      sync.saveLocal(written);
    }
  };
  useEffect(() => {
    const t = setTimeout(() => writeLocal.current(), 700);
    return () => clearTimeout(t);
  }, [deviceReady, phase, hasMedia, postId, drafts, hook, story, metaJson, media, upload.kind, localPoster, mode, when]);
  const capTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onTrackChange = useCallback((t: CaptionTrack | null) => {
    captionsRef.current = t;
    clearTimeout(capTimer.current);
    capTimer.current = setTimeout(() => writeLocal.current(), 700);
  }, []);

  // A paused upload is lost on reload too (the file lives only in this tab), so it warns as well.
  useEffect(() => {
    if (upload.kind !== "uploading" && upload.kind !== "paused") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [upload.kind]);

  // 1170: a video let go anywhere on Create is never opened by the browser in place of the page (the upload card
  // takes drops itself while it shows; this covers the file card, a full storage card and the later steps).
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);


  /* ================= platform copy ================= */
  /** An empty draft is filled; one with words in it gets a suggestion to accept or skip, never an overwrite. */
  const applyCopy = (items: PlatformCopy[]) => {
    for (const c of items) {
      const r = routeCopy(draftsRef.current[c.platform], c, whyLine(c.why));
      if (r.kind === "fill") {
        draftsRef.current = { ...draftsRef.current, [c.platform]: { ...draftsRef.current[c.platform], ...r.patch } };
        setDrafts((d) => ({ ...d, [c.platform]: { ...d[c.platform], ...r.patch } }));
      } else if (r.kind === "propose") setSugg((s) => suggest(s, { t: "propose", p: c.platform, proposal: r.proposal }).state);
    }
  };

  /* ================= 1190 "Write once. Outlly adapts it everywhere." ================= */
  /** Pip's words for one place, straight into the draft. Used where the creator asked for exactly that. */
  const fillAdapted = (c: PlatformCopy) => {
    // R1198: new words are looked at again before Launch, and a suggestion for the old words no longer applies.
    // R1209: Pip's fresh words read Needs review, whatever the place said before.
    const patch: Partial<Draft> = { title: c.title ?? "", caption: c.caption ?? "", description: c.description ?? "", hashtags: c.hashtags ?? "", note: c.note, why: whyLine(c.why), ...FRESH };
    setSugg((s) => (s.proposals[c.platform] ? suggest(s, { t: "reject", p: c.platform }).state : s));
    draftsRef.current = { ...draftsRef.current, [c.platform]: { ...draftsRef.current[c.platform], ...patch } };
    setDrafts((d) => ({ ...d, [c.platform]: { ...d[c.platform], ...patch } }));
  };
  /** Still Pip's words, or the creator's own now? Only then may a new version be written straight in. */
  const untouched = (pl: Platform) => {
    const c = adaptedRef.current[pl];
    const d = draftsRef.current[pl];
    return !!c && copyKey(d) === copyKey({ title: c.title ?? "", caption: c.caption, description: c.description ?? "", hashtags: c.hashtags });
  };
  const restoreAdapted = (pl: Platform) => {
    const c = adaptedRef.current[pl];
    if (!c) return;
    fillAdapted(c);
    toast(`${PLATFORM_META[pl].name} is back to Pip's version.`, "ok");
  };
  const stopAdapt = () => {
    adaptAbort.current?.abort();
    adaptAbort.current = null;
    setAdapting(false);
    setAdaptWriting([]);
  };
  /**
   * One message in, one caption per place out, each shown the moment it is written. The creator's words are the
   * only source. A place they have edited themselves gets a proposal to accept or skip, never an overwrite; a
   * place still holding Pip's own last version is simply written again.
   */
  const adapt = async (platforms: Platform[], o: { fresh?: boolean; tone?: AdaptTone; direct?: boolean; update?: boolean } = {}) => {
    const text = caption;
    if (!text) return;
    if (!platforms.length) return toast("Pick at least one place to post to first.", "info");
    if (!navigator.onLine) return toast("You're offline. Pip can write the captions when you reconnect, or you can write your own.", "info");
    if (askingRef.current) return toast("Pip is still answering your last ask. Try again in a moment.", "info");
    adaptAbort.current?.abort();
    const ctrl = new AbortController();
    adaptAbort.current = ctrl;
    const left = new Set(platforms);
    // R1600: each place is written from the version it publishes (Telugu, English, or both combined).
    const mlNow = mlRef.current;
    const fromKey = Object.fromEntries(platforms.map((pl) => [pl, captionKey(mlNow.keyText(pl))])) as Record<Platform, string>;
    const groups: { text: string; language?: "en"; platforms: Platform[] }[] = [];
    for (const pl of platforms) {
      const src = mlNow.sourceOf(pl);
      const t = src.combined ? text : src.text.trim() || text;
      const language = src.combined ? undefined : src.language;
      const g = groups.find((x) => x.text === t && x.language === language);
      if (g) g.platforms.push(pl);
      else groups.push({ text: t, language, platforms: [pl] });
    }
    groups.sort((a, b) => Number(b.text === text && !b.language) - Number(a.text === text && !a.language));
    setAdapting(true);
    setAdaptWriting(platforms);
    if (!o.direct) setAdaptTone(o.tone ?? null);
    const take = (raw: PlatformCopy | undefined) => {
      if (!raw || !left.has(raw.platform)) return;
      const c = mlNow.dress(raw);
      left.delete(c.platform);
      setAdaptWriting((w) => w.filter((x) => x !== c.platform));
      // R1198: written straight in only where the words are still Pip's or there are none; an edit gets a suggestion.
      const d0 = draftsRef.current[c.platform];
      const fill = untouched(c.platform) || !(d0.title + d0.caption + d0.description).trim();
      setAdapted((a) => ({ ...a, [c.platform]: c }));
      adaptedRef.current = { ...adaptedRef.current, [c.platform]: c };
      // R1209 A2: this place now holds words written from this caption, so a Stop part way never has it written again.
      metaRef.current = { ...metaRef.current, from: { ...metaRef.current.from, [c.platform]: fromKey[c.platform] } };
      setStoryMeta((m) => ({ ...m, from: { ...m.from, [c.platform]: fromKey[c.platform] } }));
      if (fill) fillAdapted(c);
      else applyCopy([c]);
    };
    const transcript = longForm ? timedTranscript(captionsRef.current?.cues) : "";
    try {
      const r: { core?: string; items: PlatformCopy[] } = { items: [] };
      for (const [gi, g] of groups.entries()) {
        const part = await streamApi<{ core?: string; items?: PlatformCopy[]; clarify?: string }>(
          "/api/ai/adapt",
          { text: g.text, platforms: g.platforms, longForm, duration: meta.duration, seen: metaRef.current.seen || (watch.kind === "ready" ? watch.seen : undefined) || undefined, transcript: transcript || undefined, tone: o.tone, fresh: o.fresh, noClarify: true, ...(g.language ? { language: g.language } : {}) },
          (ev) => {
            if (ctrl.signal.aborted) return;
            // The message in one line stands in as the draft's hook, so Everywhere and Launch open as they always did.
            if (ev.t === "core" && gi === 0 && typeof ev.core === "string" && ev.core.trim()) setHook(ev.core.trim());
            else if (ev.t === "item") take(ev.item as PlatformCopy | undefined);
          },
          { signal: ctrl.signal, timeoutMs: 45_000 },
        );
        if (ctrl.signal.aborted) return;
        // R1209: Your Story has no question card any more, so the writer is asked to write; a question is only a note.
        if (part.clarify) return toast(part.clarify, "info");
        r.items.push(...(part.items ?? []));
        if (gi === 0 && part.core) r.core = part.core;
      }
      (r.items ?? []).forEach(take);
      // R1510: a place that streamed in without hashtags takes the ones the final answer filled in, while it is still Pip's.
      for (const c of r.items ?? []) {
        if (mlNow.sourceOf(c.platform).combined) continue;
        const was = adaptedRef.current[c.platform];
        if (!was || (was.hashtags ?? "").trim() || !(c.hashtags ?? "").trim()) continue;
        const keep = untouched(c.platform);
        const next = { ...was, hashtags: c.hashtags };
        setAdapted((a) => ({ ...a, [c.platform]: next }));
        adaptedRef.current = { ...adaptedRef.current, [c.platform]: next };
        if (keep && !draftsRef.current[c.platform].hashtags.trim()) {
          draftsRef.current = { ...draftsRef.current, [c.platform]: { ...draftsRef.current[c.platform], hashtags: c.hashtags } };
          setDrafts((d) => ({ ...d, [c.platform]: { ...d[c.platform], hashtags: c.hashtags } }));
        }
      }
      if (r.core?.trim()) setHook(r.core.trim());
      setSubmittedStory(text);
      setEditedOriginal(null);
      // R1206: one compact confirmation, then straight into reviewing the platform results. A single row's
      // Regenerate is direct and says nothing: the row itself shows what changed.
      if (!o.direct) {
        const wrote = platforms.length - left.size;
        // R1206: updating some of them after the caption changed says which, and that the rest kept their words.
        const rest = o.update ? adaptPlaces.filter((x) => !platforms.includes(x)).length : 0;
        if (wrote > 0 && rest > 0) {
          toast(`${wrote === 1 ? PLATFORM_META[platforms.find((x) => !left.has(x)) ?? platforms[0]].name : `${wrote} platforms`} updated from your new caption. The other ${rest === 1 ? "one keeps its" : `${rest} keep their`} words. Have a read.`, "ok");
          requestAnimationFrame(() => document.getElementById("adapted-captions")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }));
        } else if (wrote > 0) {
          toast(wrote === platforms.length ? (wrote === 1 ? "Your caption is ready for 1 platform. Have a read." : `Your caption is ready for all ${wrote} platforms. Have a read.`) : `Your caption is ready for ${wrote} of ${platforms.length} platforms. Have a read.`, "ok");
          requestAnimationFrame(() => document.getElementById("adapted-captions")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }));
        }
      }
    } catch (e) {
      if (ctrl.signal.aborted) return;
      toast(e instanceof ApiError ? e.message : "Couldn't write the captions just now. Your words are saved, so you can try again.", "info");
    } finally {
      if (adaptAbort.current === ctrl) {
        adaptAbort.current = null;
        setAdapting(false);
        setAdaptWriting([]);
      }
    }
  };
  /**
   * The video is read only when asked for (1190), from the file in this tab or the one already uploaded.
   * R1545: Regenerate caption passes why the creator turned the caption down (null: just a new one), and the caption
   * itself goes along, so the next one is really different.
   */
  const analyze = (reason?: RedoReason | null) => {
    const url = watchUrl.current ?? localUrl ?? (media?.url || null);
    if (!url) return toast("Add your video first.", "info");
    const previous = (story.trim() || metaRef.current.original).trim();
    redoNext.current = reason !== undefined && previous ? { previous, reason } : null;
    manualWatch.current = true;
    void watchVideo(url);
  };
  /** R1209 A1: Outlly's caption for the video goes in the Generate box when that box is empty or still Outlly's last
      one. Over words the creator edited it is a suggestion to accept, never written in. Set each render, so a watch
      that lands later reads the caption as it is then. */
  watched.current = (text, seenText) => {
    const r = takeGenerated(metaRef.current, story, text, seenText);
    metaRef.current = r.meta;
    setStoryMeta(r.meta);
    if (r.offer) setCaptionProposal({ text: r.meta.original, why: "A fresh caption from your video. Nothing changes until you accept it.", ask: "regenerate", from: story });
    else if (r.caption !== story) setStory(r.caption);
  };
  // R1628: the caption in another language, asked for by the creator: taken as it is, with the words before one tap away.
  rewritten.current = (text) => {
    const m = acceptRewrite(metaRef.current, story, text);
    metaRef.current = m;
    setStoryMeta(m);
    setCaptionProposal(null);
    setStory(text);
  };
  /** Who writes the caption. Both boxes are kept: the other mode's words come back as they were left. */
  const changeMode = (to: CaptionMode) => {
    if (to === metaRef.current.mode) return;
    const r = switchMode(metaRef.current, story, to);
    metaRef.current = r.meta;
    setStoryMeta(r.meta);
    setCaptionProposal(null);
    setStory(r.caption);
  };
  /** Outlly's untouched caption back in the Generate box. */
  const restoreOriginal = () => {
    const o = metaRef.current.original;
    if (!o.trim()) return;
    setCaptionProposal(null);
    setStory(o);
  };
  /** A suggestion taken (as is, or to edit): the words there before are kept, so going back is one tap. */
  const takeSuggestion = (say: boolean) => {
    if (!captionProposal) return;
    const m = acceptRewrite(metaRef.current, story, captionProposal.text);
    metaRef.current = m;
    setStoryMeta(m);
    setStory(captionProposal.text);
    setCaptionProposal(null);
    if (say) toast(someAdapted ? "Done. It's your caption now, and your platform captions are written again from it on Everywhere." : "Done. It's your caption now.", "ok");
  };
  const canBack = storyMeta.mode === "own" && !!storyMeta.before.trim() && !!storyMeta.accepted.trim() && story.trim() === storyMeta.accepted.trim();

  /** 1182: Pip open or folded on wide screens, remembered in this browser like the panel's own button. */
  const setPip = (open: boolean) => {
    panelDispatch({ t: "set", open });
    try {
      window.localStorage.setItem(PIP_PANEL_KEY, open ? "open" : "closed");
    } catch {
      /* not remembered, still folds */
    }
  };
  /** 1182: Close and the X only fold Pip. Nothing is finalized, saved over or sent. */
  const closePip = () => (wide ? setPip(false) : closeDrawer());

  /**
   * R1510: "Rewrite this one" rephrases the words this place has now, with the creator's caption as the source, and
   * comes back with hashtags. It used to write a fresh caption built on the message in one line, so the creator's
   * own words were lost. A place with no words yet is written from the caption itself, as Regenerate does.
   */
  const rewrite = async (p: Platform) => {
    const words = hasCopy(draftsRef.current[p]);
    if (!words && !caption) return;
    setRewriting(p);
    try {
      // askPip reads `rewriting` from this render, so the spinner set just above never turns this one away.
      if (words) await askPip(p, "rephrase");
      else await adapt([p], { fresh: true, direct: true, tone: adaptTone ?? undefined });
    } finally {
      setRewriting(null);
    }
  };

  /** What Pip writes from: one source for the page's asks and the fix popup's (R1571), so both read the same words. */
  const pipSource = () => captionSource({ edited: editedOriginal, submittedStory, story });

  /** R1198: one of Pip's asks for one place. The answer is always a suggestion to accept or skip, never written in. */
  const askPip = async (pl: Platform, ask: PipAsk) => {
    if (askingRef.current) return;
    if (!navigator.onLine) return toast("You're offline. Pip can help as soon as you reconnect.", "info");
    if (adaptAbort.current || rewriting === pl) return toast(`Pip is still writing ${PLATFORM_META[pl].name}. Try again in a moment.`, "info");
    const d = draftsRef.current[pl];
    // On Your Story the box is the source as it stands now, typed-but-not-regenerated words included.
    const source = ((step === "story" ? story.trim() : "") || pipSource() || "").trim();
    const base = source.length >= 3 ? source : (d.caption || d.description || d.title).trim();
    if (base.length < 3) return toast("Write a sentence or two first, then Pip can help.", "info");
    const h = hook && hook.trim().length >= 3 ? hook.trim() : firstSentence(base, 160);
    askingRef.current = true;
    setAsking({ p: pl, ask });
    setPipFocus(pl);
    try {
      const r = await api<{ items: PlatformCopy[] }>("/api/ai/platform", {
        method: "POST",
        json: { story: base.slice(0, 4000), hook: (h.length >= 3 ? h : base).slice(0, 500), platforms: [pl], ask, current: { title: d.title.slice(0, 400), caption: d.caption.slice(0, 6000), description: d.description.slice(0, 6000), hashtags: d.hashtags.slice(0, 1200) } },
      });
      const item = r.items?.[0];
      const proposal = item ? askProposal(draftsRef.current[pl], item, ASK_KEYS[ask], whyLine(item.why)) : null;
      if (proposal) setSugg((s) => suggest(s, { t: "propose", p: pl, proposal }).state);
      else toast(`Pip didn't find a better version for ${PLATFORM_META[pl].name}. Your words are unchanged.`, "info");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Pip couldn't do that just now. Your words are unchanged.", "info");
    } finally {
      askingRef.current = false;
      setAsking(null);
    }
  };

  /**
   * R1206: one of Pip's asks on Your caption, the words every platform's version is written from. The answer is
   * a suggestion under the box; nothing changes until the creator applies it, and then "Update" rewrites the
   * platforms from the new words.
   */
  const askCaption = async (ask: CaptionAsk) => {
    if (askingRef.current) return;
    if (!navigator.onLine) return toast("You're offline. Pip can help as soon as you reconnect.", "info");
    if (adaptAbort.current) return toast("Pip is still writing your platform captions. Try again in a moment.", "info");
    const from = story;
    const text = from.trim();
    if (text.length < 3) return toast("Write a sentence or two first, then Pip can help.", "info");
    askingRef.current = true;
    setCaptionAsk(ask);
    try {
      // R1209 A1: on Outlly's own caption the refinements stay true to what it saw in the video, read once already.
      // R1510: words the creator wrote or changed are theirs: a rephrase or refinement works on them alone.
      const m0 = metaRef.current;
      const seenNow = m0.mode === "generate" && ask !== "rephrase" && (text === m0.original.trim() || text === m0.accepted.trim()) ? m0.seen : "";
      const r = await api<{ text: string; why: string }>("/api/ai/caption", { method: "POST", json: { text: text.slice(0, 4000), ask, ...(seenNow ? { seen: seenNow } : {}) } });
      const next = (r.text ?? "").trim().slice(0, ADAPT_MAX);
      if (!next || next === text) toast("Pip didn't find a better version. Your caption is unchanged.", "info");
      else setCaptionProposal({ text: next, why: (r.why ?? "").trim(), ask, from });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Pip couldn't do that just now. Your caption is unchanged.", "info");
    } finally {
      askingRef.current = false;
      setCaptionAsk(null);
    }
  };

  /* R1209: Everywhere is where each platform's caption is written. On the way in (a resumed draft and coming back
     from connecting an account included) Pip writes every place still without words; a caption changed on Your
     Story is written again for them all (a place the creator edited gets a suggestion, never an overwrite). A
     place switched on here is written the same way. Each try is made once per caption and set of places, so a
     failure waits for Regenerate instead of looping. */
  const adaptTried = useRef("");
  const placesKey = adaptPlaces.join(",");
  const mlKeys = adaptPlaces.map((pl) => captionKey(ml.keyText(pl))).join(",");
  useEffect(() => {
    if (step !== "everywhere" || phase !== "edit") {
      adaptTried.current = "";
      return;
    }
    // Pip answering another ask would turn this write away, so wait for it rather than spend the one try.
    if (!caption || online === false || adapting || asking || captionAsk) return;
    const changed = submittedStory != null && caption !== submittedStory.trim();
    // R1209 A2: each place remembers the caption it was written from. After a Stop part way, or a reload, only the
    // places still on an older caption are written again; the others keep their words and their approvals.
    const from = metaRef.current.from;
    const todo = staleFor(from, adaptPlaces, ml.keyText, (pl) => changed || (!hasCopy(draftsRef.current[pl]) && !adaptedRef.current[pl]));
    if (!todo.length) return;
    const key = `${mlKeys}|${todo.join(",")}`;
    if (adaptTried.current === key) return;
    adaptTried.current = key;
    const again = todo.some((pl) => !!from[pl] || hasCopy(draftsRef.current[pl]) || !!adaptedRef.current[pl]);
    void adapt(todo, { direct: !again && someAdapted, update: again && todo.length < adaptPlaces.length, tone: adaptTone ?? undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, phase, caption, online, adapting, placesKey, asking, captionAsk, mlKeys]);

  /** R1209: typing marks a caption Edited, or takes its approval back; Pip's own writes and Approve say so themselves. */
  const onDraft = (p: Platform, patch: Partial<Draft>) => {
    setDrafts((d) => ({ ...d, [p]: { ...d[p], ...withEditState(d[p], patch) } }));
  };

  const onSuggest = (a: SuggestAction) => {
    const r = suggest(sugg, a);
    setSugg(r.state);
    if (r.apply) onDraft(a.p, r.apply);
  };

  /* ================= saving ================= */
  /** R1492: the destinations the server last took from a save (null until the page has its first value). */
  const savedDests = useRef<string | null>(null);
  const save = useCallback(
    (opts?: { force?: boolean; strict?: boolean }) => {
      // Every local change made so far is in the words this save sends; one typed after this goes up next.
      const upTo = sync.version();
      const run = async () => {
        // Autosave still waits for a hook; an explicit save only needs the video, and names the draft itself.
        if (!hook && !opts?.force) return postIdRef.current;
        let m = media;
        if (!m && mediaReady.current) {
          if (opts?.force) setSaved("saving");
          m = await mediaReady.current; // still uploading: wait for it instead of giving up
        }
        if (!m) {
          if (!opts?.force) return postIdRef.current;
          setSaved("error");
          const why = uploadFail.current
            ? `Your video didn't upload (${uploadFail.current.replace(/\.$/, "")}). Tap "Let's try again" on the video, then save.`
            : pausedRef.current
              ? "Your upload is paused. Resume it, then save."
              : "Add a video first, then save.";
          if (opts?.strict) throw new ApiError(400, why);
          toast(why, "error");
          return postIdRef.current;
        }
        setSaved("saving");
        try {
          // A new draft may only exist on this device: sync creates it (once, by clientKey) so this saves into the same one.
          if (!postIdRef.current) await sync.syncNow();
          const title = draftTitle({ drafts, hook, filename: m.filename ?? fileRef.current?.name });
          // The background sync waits while this save is out, so the two never overwrite each other.
          const sent = targetPayload(drafts, pool, defaults);
          const r = await sync.exclusive(async () => {
            const r = await api<{ post: PostView }>("/api/posts", {
              method: "POST",
              json: {
                postId: postIdRef.current ?? undefined,
                mediaId: m.id,
                title,
                story,
                storyMeta: metaJson,
                hook,
                targets: sent,
                ...recFields(),
                baseUpdatedAt: postIdRef.current ? baseRef.current ?? undefined : undefined,
              },
            });
            savedDests.current = destinationKey(sent);
            baseRef.current = r.post.updatedAt;
            sync.markSynced({ id: r.post.id, updatedAt: r.post.updatedAt }, upTo);
            return r;
          });
          if (!postIdRef.current) {
            postIdRef.current = r.post.id;
            setPostId(r.post.id);
            window.history.replaceState(null, "", `/create?post=${r.post.id}`);
          }
          setSaved("saved");
          setSavedAt(new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
          return r.post.id;
        } catch (e) {
          setSaved("error");
          const c = classifySyncError(e);
          if (c.kind === "conflict" && c.server) {
            setConflict(c.server as ServerDraft);
            setComparing(true);
          }
          if (opts?.strict) throw e;
          if (opts?.force) toast(e instanceof ApiError ? `Couldn't save the draft. ${e.message}` : "Couldn't save the draft. Check your connection and try again.", "error");
          return postIdRef.current;
        }
      };
      const next = chain.current.then(run, run);
      chain.current = next;
      return next as Promise<string | null>;
    },
    [media, hook, drafts, story, metaJson, pool, defaults, sync.markSynced, sync.syncNow, sync.version, sync.exclusive],
  );

  /* R1492: an autosave (PATCH) only changes words; which accounts get the post is the save's (POST). So a change of
     destinations (an account picked or taken off on Launch, a place switched on or off) is saved on its own a moment
     later, and a reload shows the same picks. The first value seen is what the page opened with. */
  const destKey = destinationKey(targetPayload(drafts, pool, defaults));
  useEffect(() => {
    if (!deviceReady || phase !== "edit" || !media || wiping.current) return;
    if (savedDests.current === null) {
      savedDests.current = destKey;
      return;
    }
    if (savedDests.current === destKey || !hook) return;
    const t = window.setTimeout(() => void save(), 800);
    return () => window.clearTimeout(t);
  }, [destKey, deviceReady, phase, media, hook, save]);

  /** The Save draft button: immediate, works without a hook, and says where the draft went. */
  const saveDraftNow = useCallback(async () => {
    // Mid-upload this waits for the video to land, then saves.
    if (!media && upload.kind === "uploading") toast("Saving as soon as your video finishes uploading.", "info");
    const id = await save({ force: true });
    if (id) toast("Saved to Drafts. Find it under Content.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media, save, upload.kind]);

  /** R1571: `before` runs once the draft is saved, just before leaving (the fix popup keeps its note for the way back). */
  const connect = async (p: Platform, before?: (id: string | null) => void) => {
    if (!navigator.onLine) return toast("You're offline. Connect it when you're back online.", "info");
    // Leaving the page kills an upload in flight, so let it land and save first.
    if (!media && upload.kind === "uploading") toast("Finishing your upload first, then we'll connect.", "info");
    const id = await save({ force: !!(media || mediaReady.current) });
    before?.(id);
    // R1408: no "connected" in the way back. The callback adds it once the account is saved; sent twice it was
    // read as a list and the place just connected came back switched off.
    window.location.href = `/api/accounts/${p}/connect?returnTo=${encodeURIComponent(id ? `/create?post=${id}` : "/create")}`;
  };

  /* ================= launch ================= */
  // A place with a Pip suggestion still waiting is not settled, so it holds until accepted or rejected.
  const proposed = Object.keys(sugg.proposals) as Platform[];
  const { enabled, pending, ready: allReviewed } = launchGate(drafts, accounts, meta, proposed);
  // Who really gets it. R1492: one row per account, each checked on its own (its connection, its permission, its
  // place's words and video); a held one is never sent, and Publish waits until none is left.
  const dests = destinations(drafts, picks, meta, proposed, live);
  const plan = destinationPlan(dests);
  // The places view of it, for Pip: a place is held while any account picked there is.
  const placeHold: Hold[] = [];
  for (const d of plan.hold) {
    const dup = d.handle && dests.filter((x) => x.platform === d.platform).length > 1;
    placeHold.push({ platform: d.platform, reason: dup ? `${d.handle}, ${(d.reason ?? "").replace(/^./, (c) => c.toLowerCase())}` : (d.reason ?? "") });
  }
  const placeSend = [...new Set(plan.send.map((d) => d.platform))].filter((pl) => !plan.hold.some((h) => h.platform === pl));
  /** R1492: the accounts picked for one place on Launch. None left switches the place off; picking one switches it on. */
  const onAccounts = (pl: Platform, ids: string[]) => onDraft(pl, ids.length ? { enabled: true, accountIds: ids } : { enabled: false, accountIds: [] });

  /* R1533: Everywhere says first what needs the creator: an account to reconnect (the same rule Launch holds a send
     on), and on a new post the accounts the last one went to, asked once on the way in. Use these switches the post
     to exactly those accounts (Pip writes any place that is new); Pick others goes to the platform cards. */
  const fixList = useMemo(() => reconnectList(pool, live, enabledPlatforms(drafts)), [pool, live, drafts]);
  const lastPlan = useMemo<AccountPlan>(() => (lastUsed?.length ? lastUsedPlan(lastUsed, pool, live) : {}), [lastUsed, pool, live]);
  const nowPlan = useMemo<AccountPlan>(() => {
    const out: AccountPlan = {};
    for (const pl of enabledPlatforms(drafts)) {
      const ids = (picks[pl]?.accounts ?? []).map((a) => a.id);
      if (ids.length) out[pl] = ids;
    }
    return out;
  }, [drafts, picks]);
  const [lastAsk, setLastAsk] = useState<"ask" | "done" | null>(null);
  const lastNew = !initialPost && !restoreLocal && !missingPostId && !recId;
  const lastReady = Object.keys(lastPlan).length > 0;
  useEffect(() => {
    if (step !== "everywhere" || lastAsk) return;
    if (!lastNew) return setLastAsk("done");
    // Accounts can arrive after the step opens: wait for them instead of deciding there is nothing to ask.
    if (!lastReady) return;
    setLastAsk(samePlan(lastPlan, nowPlan) ? "done" : "ask");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, lastAsk, lastReady]);
  const takeLast = () => {
    setLastAsk("done");
    let n = 0;
    for (const pl of PLATFORMS) {
      const ids = lastPlan[pl];
      if (ids?.length) {
        n += ids.length;
        onAccounts(pl, ids);
      } else if (drafts[pl].enabled) onDraft(pl, { enabled: false });
    }
    toast(n === 1 ? "This post goes to the same account as your last one." : `This post goes to the same ${n} accounts as your last one.`, "ok");
  };
  const pickOthers = () => {
    setLastAsk("done");
    const el = document.getElementById("deck-platforms");
    el?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    (el?.querySelector<HTMLElement>("[role=group] button") ?? el)?.focus({ preventScroll: true });
  };
  const deckTop = (
    <>
      <ReconnectNotice list={fixList} online={online !== false} onConnect={(p) => void connect(p)} />
      {lastAsk === "ask" && !samePlan(lastPlan, nowPlan) && <LastUsedPrompt plan={lastPlan} pool={pool} onUse={takeLast} onPick={pickOthers} />}
    </>
  );

  /* ================= R1571: one set of checks, fixed in place ================= */
  /* Every check the page knows, in one list: each place's words and approval, each account picked, the time, and the
     server's last answer wherever nothing it was about has changed since. The step row, the bar, the counts and the
     fix popup all read this list (ValidationStateProvider), so no two parts of the page can disagree. */
  const mediaKey = media?.id ?? "";
  const [server, setServer] = useState<{ issues: Issue[]; stamp: ServerStamp; revision: string; at: number } | null>(null);
  const [serverChecking, setServerChecking] = useState(false);
  const checkSeq = useRef(0);
  const [launchLocked, setLaunchLocked] = useState<{ message: string; feature?: string } | null>(null);
  const writing = [...adaptWriting, ...(rewriting ? [rewriting] : [])];
  const scheduleChecking = scheduleIssue === SCHEDULE_CHECKING;
  const checkWith = (d: Record<Platform, Draft>): Issue[] =>
    createIssues({
      drafts: d,
      dests: d === drafts ? dests : destinations(d, picks, meta, proposed, live),
      media: meta,
      proposed,
      writing,
      mode,
      scheduleIssue: scheduleChecking ? null : scheduleIssue,
      scheduleChecking,
      server: server ? freshServerIssues(server.issues, server.stamp, serverStamp(d, mode, when, mediaKey)) : [],
      postId,
    });
  const issues = checkWith(drafts);
  const toFix = (list: readonly Issue[]) => list.filter((i) => i.severity === "blocking" || i.severity === "approval");

  type FixOutcome = { platform: string; result: "connected" | "failed" | "unknown" };
  const [fix, setFix] = useState<{ open: boolean; opened: Issue[]; focusId: string | null; restore: DraftEdits | null; outcome: FixOutcome | null }>({ open: false, opened: [], focusId: null, restore: null, outcome: null });
  /** Opens the fix popup on what stands in the way (or on one issue). False when there is nothing to fix. */
  const openFix = (list: readonly Issue[] = issues, focusId?: string | null, extra?: { restore?: DraftEdits | null; outcome?: FixOutcome | null; force?: boolean }) => {
    const open = toFix(list);
    if (!open.length && !extra?.force) return false;
    setFix({ open: true, opened: open, focusId: focusId ?? open[0]?.id ?? null, restore: extra?.restore ?? null, outcome: extra?.outcome ?? null });
    return true;
  };
  const closeFix = () => setFix((f) => ({ ...f, open: false, restore: null }));

  /** The authoritative check (GET /api/posts/[id]/validate) of the post as saved. Null when it can't be reached. */
  type Readiness = { ok: boolean; issues: ServerIssue[]; warnings: ServerIssue[]; revision: string };
  const serverCheck = async (how: "now" | "schedule" = mode, id: string | null = postIdRef.current ?? postId): Promise<Readiness | null> => {
    if (!id || !navigator.onLine) return null;
    const seq = ++checkSeq.current;
    setServerChecking(true);
    const stamp = serverStamp(draftsRef.current, how, when, mediaKey);
    try {
      const at = how === "schedule" ? `&at=${encodeURIComponent(when.toISOString())}` : "";
      const r = await api<Readiness>(`/api/posts/${encodeURIComponent(id)}/validate?mode=${how}${at}`);
      // An older answer that lands after a newer question never overwrites it.
      if (seq === checkSeq.current) setServer({ issues: serverIssues([...r.issues, ...r.warnings], id), stamp, revision: r.revision, at: Date.now() });
      return r;
    } catch {
      return null; // the launch then asks the server to run the same check in that request (check: true)
    } finally {
      if (seq === checkSeq.current) setServerChecking(false);
    }
  };
  /** "Check again" in the popup: save what the page holds, then ask the server about exactly that. */
  const recheck = async () => {
    const id = await save({ force: true });
    await serverCheck(mode, id);
  };
  /** Opens the fixes and, behind them, asks the server too: anything only it can see joins the list as it answers. */
  const resolve = (list: readonly Issue[] = issues, focusId?: string | null) => {
    if (openFix(list, focusId) && postId && online) void serverCheck(mode);
  };

  /** Pip's help inside the popup: the words come back as an offer the creator takes or leaves, never written in. */
  const askFix = async (pl: Platform, ask: CaptionFixAsk, d: Draft): Promise<Partial<Draft> | null> => {
    if (!navigator.onLine) throw new Error("You're offline. Pip can help as soon as you reconnect.");
    const source = (pipSource() || "").trim();
    const base = source.length >= 3 ? source : (d.caption || d.description || d.title).trim();
    if (base.length < 3) throw new Error("Write a sentence or two first, then Pip can help.");
    const h = hook && hook.trim().length >= 3 ? hook.trim() : firstSentence(base, 160);
    const pipAsk: PipAsk = ask === "write" ? "adapt" : ask === "rewrite" ? "rephrase" : ask;
    const r = await api<{ items: PlatformCopy[] }>("/api/ai/platform", {
      method: "POST",
      json: { story: base.slice(0, 4000), hook: (h.length >= 3 ? h : base).slice(0, 500), platforms: [pl], ask: pipAsk, current: { title: d.title.slice(0, 400), caption: d.caption.slice(0, 6000), description: d.description.slice(0, 6000), hashtags: d.hashtags.slice(0, 1200) } },
    });
    const item = r.items?.[0];
    return item ? (askProposal(d, item, ASK_KEYS[pipAsk], "")?.patch ?? null) : null;
  };

  /** Save fixes: each place's words as fixed (approved where they check out), through the page's own draft edits. */
  const commitFixes = (patches: DraftEdits) => {
    for (const pl of Object.keys(patches) as Platform[]) if (patches[pl] && Object.keys(patches[pl]!).length) onDraft(pl, patches[pl]!);
  };

  /** A fix that needs its own step: go there (open, scrolled to, said what to do), with a way back to the approval. */
  const [fixReturn, setFixReturn] = useState(false);
  const [reopenFix, setReopenFix] = useState(false);
  const fixElsewhere = (i: Issue) => {
    closeFix();
    setFixReturn(true);
    if (i.area === "media") return goTo("video", () => toast("Use Replace under your video to upload another one. Your words stay.", "info"));
    if (i.area === "destinations" && !i.platform) return goTo("everywhere", () => window.setTimeout(pickOthers, 350));
    if (i.platform && i.platform in PLATFORM_META) return fixOnDeck(i.platform as Platform);
    goTo("everywhere");
  };
  const backToApproval = () => {
    setFixReturn(false);
    setReopenFix(true);
    goTo("launch");
  };
  useEffect(() => {
    if (step !== "launch") return;
    setFixReturn(false);
    if (!reopenFix) return;
    setReopenFix(false);
    // Back on the approval: anything still open opens again; with nothing left the button is simply lime.
    openFix();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, reopenFix]);

  /** Reconnecting from the popup leaves for the platform's sign-in: a small note brings the popup back as it was. */
  const reconnectFromFix = (p: Platform, edits: DraftEdits) =>
    void connect(p, (id) => {
      if (id) stashResolve({ scope: `create:${id}`, at: step, platform: p, data: { edits: JSON.stringify(edits), opened: JSON.stringify(fix.opened), mode, when: when.toISOString() } });
    });
  // Back from that sign-in (or from closing its window): the popup opens again with its edits, the account is checked
  // on the server as it is now, and only a real connection counts. Closing the window never does.
  useEffect(() => {
    if (!initialPost) return;
    const note = takeResolve(`create:${initialPost.id}`);
    if (!note) return;
    const d = note.data ?? {};
    const parse = <T,>(v: unknown, or: T): T => {
      try {
        return typeof v === "string" ? (JSON.parse(v) as T) : or;
      } catch {
        return or;
      }
    };
    const restore = parse<DraftEdits>(d.edits, {});
    const opened = parse<Issue[]>(d.opened, []);
    const how = d.mode === "schedule" ? "schedule" : "now";
    setMode(how);
    if (how === "schedule" && typeof d.when === "string" && Number.isFinite(new Date(d.when).getTime())) setWhen(new Date(d.when));
    if (note.at === "launch" || note.at === "everywhere") setStep(note.at);
    const outcome: FixOutcome | null = note.platform ? { platform: note.platform, result: connectOutcome(note, { connected, connectError }) } : null;
    void serverCheck(how, initialPost.id).then((r) => {
      const now = withServerIssues(issues.filter((i) => i.source !== "server"), r ? serverIssues(r.issues, initialPost.id) : []);
      const list = mergeIssues(opened, toFix(now));
      openFix(list, list.find((i) => i.platform === note.platform && i.area === "account")?.id, { restore, outcome, force: Object.keys(restore).length > 0 || opened.length > 0 });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** `o.allowConflicts`: the creator chose this day over their posting limit (R1589). */
  const launch = async (how: "now" | "schedule" = mode, o: { allowConflicts?: boolean } = {}) => {
    if (!navigator.onLine) return setLaunchError("You're offline. Publishing and scheduling come back when you reconnect.");
    // R1571: what the checks here already know opens the fixes, never a refusal line.
    if (toFix(issues).length) return void resolve(issues);
    if (plan.hold.length || !plan.send.length) return setLaunchError(plan.send.length || plan.hold.length ? "Some accounts aren't ready yet. Fix them or take them off the list." : "Pick at least one account to publish to.");
    if (capStore.getState().busy?.kind === "burn") return setLaunchError(BURN_SEND);
    if (how === "schedule") {
      const bad = scheduleProblem(when);
      if (bad) return setLaunchError(bad);
    }
    // Still inside the click: unlock the publishing screen's music before the save + launch round trips.
    if (how === "now") primeGroove();
    // R1503: and what was pressed, so a launch that goes through turns to its next screen behind the Sweep.
    const turn = beginTurn();
    setLaunching(true);
    setLaunchError(null);
    try {
      const id = await save({ force: true, strict: true });
      if (!id) throw new ApiError(400, "Add a video first.");
      // R1571: Final approval. The authoritative check of exactly what was just saved: every account, token and
      // permission, each place's words and video, a teammate's approval, the time. Anything in the way opens the fixes.
      const ready = await serverCheck(how, id);
      if (ready && !ready.ok) {
        openFix(withServerIssues(issues.filter((i) => i.source !== "server"), serverIssues(ready.issues, id)));
        return;
      }
      if (how === "schedule" && !ready) {
        // A dry run of the booking rules, so a clash or a platform limit shows before anything is booked.
        // If the check itself can't be reached, carry on: the launch route enforces the same rules.
        const check = await api<ScheduleCheck>(`/api/posts/${id}/check?at=${encodeURIComponent(when.toISOString())}`).catch(() => null);
        const stop = scheduleCheckLine(check);
        if (stop) return setLaunchError(stop);
        if (check?.room && !o.allowConflicts) return setRoomAsk({ room: { message: check.room.message, next: check.room.next, limit: null }, how });
      }
      const queue = how === "schedule" && pickedFromQueue(queuePick, when);
      // The revision checked rides along: the post is sent only if it is still that version and still checks out.
      const body = { mode: how, scheduledAt: how === "schedule" ? when.toISOString() : undefined, confirmed: true, ...(queue ? { queue: true } : {}), ...(ready ? { revision: ready.revision } : { check: true }), ...(o.allowConflicts ? { allowConflicts: true } : {}) };
      const idem = (launchKey.current = keyForPayload(launchKey.current, JSON.stringify([id, body, story, hook, drafts]), newIdempotencyKey));
      const r = await api<{ post: PostView; queue?: QueueBooking }>(`/api/posts/${id}/launch`, { method: "POST", json: body, headers: { "idempotency-key": idem.key } });
      launchKey.current = null;
      track(how === "schedule" ? "post_scheduled" : "post_published", { kind: "video" });
      if (r.queue?.moved) toast(queueMovedLine(r.queue), "info");
      if (deviceId.current) void store.remove(deviceId.current); // it's out (or booked): no copy to keep
      await turn(() => {
        if (how === "now") {
          setLivePost(r.post);
          setPhase("publishing");
        } else {
          setScheduledFor(r.post.scheduledAt ?? when.toISOString());
          setScheduledPost(r.post);
          setPhase("scheduled");
        }
        window.scrollTo({ top: 0 });
      });
    } catch (e) {
      // R1589: the day is at the posting limit (or filled up since the check): ask, never book over it silently.
      const full = how === "schedule" ? roomConflictOf(e) : null;
      if (full) return setRoomAsk({ room: full, how });
      // R1571: refused by the check right before sending (it changed, or something turned up): the fixes open on it.
      const id = postIdRef.current;
      if (e instanceof ApiError && e.code === "STALE_REVISION" && id) {
        const again = await serverCheck(how, id);
        const list = again ? serverIssues(again.issues, id) : serverIssues([{ code: "stale_revision", message: e.message }], id);
        if (!again) setServer({ issues: list, stamp: serverStamp(draftsRef.current, how, when, mediaKey), revision: server?.revision ?? "", at: Date.now() });
        if (!openFix(withServerIssues(issues.filter((i) => i.source !== "server"), list))) setLaunchError("It changed since it was checked, and it checks out now. Press it again to send this version.");
        return;
      }
      if (e instanceof ApiError && (e.code === "NOT_READY" || e.code === "STALE_REVISION")) {
        const list = e.code === "NOT_READY" && Array.isArray(e.data?.issues) ? serverIssues(e.data.issues as ServerIssue[], id) : serverIssues([{ code: "stale_revision", message: e.message }], id);
        setServer({ issues: list, stamp: serverStamp(draftsRef.current, how, when, mediaKey), revision: typeof e.data?.revision === "string" ? e.data.revision : (server?.revision ?? ""), at: Date.now() });
        openFix(withServerIssues(issues.filter((i) => i.source !== "server"), list));
        return;
      }
      if (e instanceof ApiError && e.status === 402) setLaunchLocked({ message: e.message, feature: typeof e.data?.feature === "string" ? e.data.feature : undefined });
      setLaunchError(e instanceof ApiError ? e.message : "Something got in the way. Let's try again.");
    } finally {
      setLaunching(false);
    }
  };

  const another = () => window.location.assign("/create");
  /* 1162: Start over from any step. With no video there is nothing to keep, so it just opens. R1209 B: with one,
     it asks first: Save as draft (this browser, then Outlly when the video is up and we are online, storage kept),
     Delete and start fresh (a second confirmation, then the draft and its media go for good) or Cancel. */
  const [overAsk, setOverAsk] = useState(false);
  const [overBusy, setOverBusy] = useState<StartOverBusy>(null);
  const [overError, setOverError] = useState<string | null>(null);
  const startOver = async () => {
    setOverBusy("save");
    setOverError(null);
    let up = false;
    try {
      if (hasMedia) {
        if (upload.kind === "uploading" && mediaReady.current) await mediaReady.current;
        writeLocal.current();
        await sync.syncNow();
        up = navigator.onLine;
      }
    } catch {
      /* the local copy is already written; the server copy follows next time */
    }
    flashNext(up ? "Your work has been saved as a draft." : "Your work has been saved as a draft on this device. It goes up to Outlly when you're back online.");
    another();
  };
  // R1373: this post's video came from the media library in this visit (nothing was uploaded for it).
  const keepsFile = !!libraryMedia && media?.id === libraryMedia.id;
  const deleteAndStartOver = async () => {
    if (!navigator.onLine) return setOverError("You're offline. Deleting needs a connection, so nothing was deleted.");
    setOverBusy("delete");
    setOverError(null);
    wiping.current = true;
    try {
      // An upload still going is stopped for good first; its parts are dropped on the server.
      if (upload.kind === "uploading" || upload.kind === "paused") cancelUpload();
      const id = postIdRef.current ?? postId;
      // R1373: a file picked from the media library was there before this post. Only the draft goes; the file stays.
      if (keepsFile) {
        if (id) await api(`/api/posts/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (deviceId.current) await store.remove(deviceId.current).catch(() => undefined);
        flashNext("Deleted. The file is still in your media library.");
        return another();
      }
      const r = id
        ? await api<{ freedBytes?: number; pendingBytes?: number; refunded?: boolean }>(`/api/posts/${encodeURIComponent(id)}?media=delete`, { method: "DELETE" })
        : media?.id
          ? await api<{ freedBytes?: number; refunded?: boolean }>(`/api/media/${encodeURIComponent(media.id)}?purge=1`, { method: "DELETE" })
          : null;
      if (deviceId.current) await store.remove(deviceId.current).catch(() => undefined);
      flashNext(deletedLine(r, limits?.storage?.kind === "monthly"));
      another();
    } catch (e) {
      wiping.current = false;
      // 409 published: it has gone out, so its video stays. 503 delete_retry (a lone upload's purge): the bucket refused.
      setOverError(e instanceof ApiError ? e.message : "Something got in the way, so nothing was deleted. Try again in a moment.");
      setOverBusy(null);
    }
  };
  /** R1523: `tight` is the phone step row's copy: icon only under 375px (its name stays for screen readers), flush right. */
  const startOverBtn = (tight?: boolean) => (
    <Button variant="ghost" size="sm" className={cn("min-h-11 px-2 text-xs font-semibold", tight && "-mr-2 min-w-11 shrink-0")} onClick={() => (hasMedia ? (setOverError(null), setOverAsk(true)) : another())} disabled={!!overBusy || phase !== "edit"} title={tight ? "Start over" : undefined}>
      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> <span className={cn(tight && "max-[374px]:sr-only")}>Start over</span>
    </Button>
  );
  const startOverButton = startOverBtn();

  const syncLine = <SyncStatus status={sync.status} lastSyncedAt={sync.lastSyncedAt} error={sync.error} needsMedia={sync.needsMedia} storedHere={sync.storedHere} onRetry={sync.retry} onResolve={conflict ? () => setComparing(true) : undefined} />;
  /* A captioned or cut copy is ready: keep the clean one to go back to, upload the new one. Step 2 and Launch share it. */
  const onCapBurned = (f: File, kind?: "captions" | "cut") => {
    setPreCaption((p) => p ?? (media ? { media, file: fileRef.current } : null));
    // The same video, captioned or cut: never read again.
    startUpload(f, undefined, undefined, { watch: false });
    toast(kind === "cut" ? "Clip cut. Uploading it as your video…" : "Captions added. Uploading the captioned video…", "info");
  };
  const bar = barState({ online, hasMedia, uploadFailed: upload.kind === "failed", hasCaption: !!caption, ready: step === "launch" ? plan.ready : allReviewed, enabledCount: enabled.length, launching, saving: saved === "saving", step, mode, targets: dests.filter((d) => d.account).map((d) => d.platform), pending: step === "launch" ? plan.hold.map((d) => destinationName(d, dests)) : pending.map((p) => PLATFORM_META[p].name), scheduleIssue, hasDraft: !!(postId || savedAt), activity: capLine, burning: capBurning, upload: upload.kind, progress: upload.kind === "uploading" || upload.kind === "paused" ? upload.progress : undefined, storySeen });
  /* R1571: the bar's lead button from the same issues. Publish (Final approval) on Launch, Continue on Everywhere. */
  const stepIssues = issuesFor(issues, step === "launch" ? "launch" : "everywhere").concat(step === "everywhere" ? issues.filter((i) => i.area === "account" && i.platform && pending.includes(i.platform as Platform)) : []);
  const moveHard = !hasMedia ? "Add a video first." : upload.kind === "failed" ? "Your video didn't upload. Try it again first." : upload.kind === "paused" ? "Your upload is paused. Resume it on Your Video first." : !caption ? "Write your caption on Your Story first." : null;
  const sendHard = !online ? OFFLINE_SEND : (moveHard ?? (capBurning ? BURN_SEND : null));
  const publishBtn = bar.buttons.find((b) => b.id === "publish");
  const continueBtn = bar.buttons.find((b) => b.id === "continue");
  const smart: Partial<Record<BarId, SmartBar>> | undefined =
    step === "launch" && publishBtn
      ? {
          publish: {
            view: barView(bar.publish, stepIssues, { busy: launching, failed: launching ? null : launchError, locked: launchLocked?.message ?? null, hard: sendHard }),
            labels: { ready: publishBtn.label, processing: mode === "schedule" ? "Scheduling" : "Publishing", done: mode === "schedule" ? "Scheduled" : "Sent", locked: "See plans" },
            onResolve: () => resolve(stepIssues),
            onLocked: () => {
              if (launchLocked) offerUpgrade(launchLocked.message, launchLocked.feature);
              setLaunchLocked(null);
            },
          },
        }
      : step === "everywhere" && continueBtn
        ? { continue: { view: barView({ disabled: !!continueBtn.disabled, hint: continueBtn.hint ?? null }, stepIssues, { hard: moveHard }), labels: { ready: continueBtn.label, processing: "Opening Launch", done: continueBtn.label }, onResolve: () => resolve(stepIssues) } }
        : undefined;
  const counts = stepCounts(issues, ["video", "story", "everywhere", "launch"] as const);
  const openResolver = (focusId?: string) => resolve(issues, focusId);
  const onStepIssues = (s: Step) => resolve(issues.filter((i) => i.step === s));

  const onGo = (s: Step) => setStep(s);
  const goTo = (s: Step, before?: () => void) => {
    before?.();
    setStep(s);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  /** R1206: from Launch's list, straight to the one platform that needs it, saying what to do there. */
  const fixOnDeck = (pl: Platform) => {
    const why = plan.hold.find((h) => h.platform === pl && h.fix !== "connect" && h.fix !== "reconnect")?.reason;
    goTo("everywhere", () => {
      setDeckOpen(pl);
      if (why) toast(`${PLATFORM_META[pl].name}: ${why} ${why === "Not approved yet." ? "Read it, then approve it." : why === "A suggestion is waiting." ? "Accept it or skip it." : "Fix it here, then come back."}`, "info");
    });
  };
  /** Steps 1 and 2: Schedule and Publish take you to Launch with that choice made. Nothing is sent from there. */
  const toLaunch = (how: "now" | "schedule") => goTo("launch", () => setMode(how));
  const onBar = (id: BarId) => {
    if (id === "save") return void saveDraftNow();
    if (id === "preview") {
      capVideo.current?.pause();
      return setPreviewing(true);
    }
    // Phase 4: one Continue on every step, to the step after this one.
    if (id === "continue") return goTo(step === "video" ? "story" : step === "story" ? "everywhere" : "launch");
    if (id === "back") return goTo("everywhere");
    if (id === "schedule") return toLaunch("schedule");
    // Publish: on Launch this is the one button that sends or books; before that it only moves you there.
    if (step === "launch") return void oneAtATime(launchLock, launch)(mode);
    toLaunch("now");
  };

  /** 1170: Your Story opens once the server has the video (or it was open before and a new one is coming in). */
  const storyOpen = hasMedia && (upload.kind === "done" || (storySeen && upload.kind === "uploading"));
  // A paused or failed upload closes every later step, not just Your Story: nothing can be sent without the video.
  // R1209: Everywhere opens on the main caption (not a hook), and Launch once every platform caption is approved.
  const reachable: Record<Step, boolean> = { video: true, story: storyOpen, everywhere: storyOpen && !!caption, launch: storyOpen && !!caption && allReviewed };
  const mediaWhy = !hasMedia ? "Add a video first." : upload.kind === "failed" ? "Your video didn't upload. Try it again first." : upload.kind === "paused" ? "Your upload is paused. Resume it first." : upload.kind === "uploading" && !storyOpen ? "Your video is still uploading. Your Story opens once it's in." : undefined;
  const blocked: Partial<Record<Step, string>> = {
    story: mediaWhy,
    everywhere: mediaWhy ?? (!caption ? "Write your caption on Your Story first." : undefined),
    launch: mediaWhy ?? (!caption ? "Write your caption on Your Story first." : !allReviewed ? "Approve each platform caption on Everywhere first." : undefined),
  };
  /** 1182: the lit button at the foot of Pip runs the page's own move for this step, behind the page's own checks. */
  const onPipFooter = (id: PipFooterId) => {
    if (id === "story") return void (reachable.story && goTo("story"));
    if (id === "done") return closePip();
    if (id === "everywhere" && !reachable.everywhere) return;
    if (!wide) closeDrawer();
    goTo("everywhere");
  };

  /* ================= render ================= */
  if (phase !== "edit") {
    // Same root and rail position as the editor below, so React keeps the rail mounted (no remount, no flash).
    return (
      <CaptionRunProvider value={capStore}>
      <div className="relative flex gap-0 lg:min-h-dvh">
        <Glow />
        <div className="relative min-w-0 flex-1 overflow-hidden px-[var(--frame-gutter)] pb-12 pt-4">
          <StepProgress step="launch" complete reachable={SENT_REACHABLE} onGo={noGo} className="relative mx-auto mb-8 w-full max-w-6xl px-0" />
          <div className="page-frame relative px-0">
            {phase === "publishing" && livePost ? <PublishingView initial={livePost} onAnother={another} /> : <ScheduledView post={scheduledPost} when={scheduledFor ?? when.toISOString()} tz={tz} poster={poster} onAnother={another} accounts={pool} />}
          </div>
        </div>
      </div>
      </CaptionRunProvider>
    );
  }

  /* R1198: Pip's one-tap asks. Your Story: for the place picked; Everywhere: for the one open in the editor. */
  const hasWords = (pl: Platform) => !!(drafts[pl].caption + drafts[pl].title + drafts[pl].description).trim();
  const storyWritten = adaptPlaces.filter(hasWords);
  const deckPlaces = live.filter((pl) => drafts[pl].enabled && hasWords(pl));
  /* R1209 A3: Accept and Skip live on the platform's card only, so Pip has no second set of them. */
  const pipCommon = {
    busy: asking,
    onAsk: (pl: Platform, a: PipAsk) => void askPip(pl, a),
  };
  const pipOffline = online === false ? "You're offline. Pip can help as soon as you reconnect." : null;
  const deckTarget = deckActive && deckPlaces.includes(deckActive) ? deckActive : null;
  const pipProps: PipActionsProps | null =
    step === "story" && hasMedia
      ? {
          ...pipCommon,
          step: "story",
          mode: storyMeta.mode,
          places: storyWritten,
          target: pipTarget(pipFocus, storyWritten),
          caption: { busy: captionAsk, waiting: !!captionProposal, onAsk: (a) => void askCaption(a) },
          others: live.filter((pl) => !drafts[pl].enabled),
          onAdd: (pl) => {
            setDrafts((d) => ({ ...d, [pl]: { ...d[pl], enabled: true } }));
            setPipFocus(pl);
            // R1209: platform captions are written on Everywhere, so adding one here only switches it on.
            toast(`${PLATFORM_META[pl].name} added. Pip writes its caption on Everywhere.`, "ok");
          },
          why: pipOffline ?? (adapting ? "Pip is writing your captions. These open when it's done." : watch.kind === "watching" ? "Outlly is writing your caption from the video. These open when it's on the page." : story.trim().length < 3 ? (storyMeta.mode === "own" ? "Write a sentence or two in Your caption first." : "Generate your caption on the page first.") : null),
          context: `${storyMeta.mode === "own" ? "Your own caption" : "Outlly's caption"}: ${story.trim().length.toLocaleString("en-US")} characters.`,
        }
      : step === "everywhere"
        ? {
            ...pipCommon,
            step: "everywhere",
            places: deckPlaces,
            target: deckTarget,
            why: pipOffline ?? (!deckTarget ? "Open a platform that's switched on and has words, and Pip works on that one." : rewriting === deckTarget ? `Pip is writing ${PLATFORM_META[deckTarget].name}. These open when it's done.` : null),
            context: deckTarget ? `${PLATFORM_META[deckTarget].name}: ${platformLength(deckTarget, (drafts[deckTarget].caption || drafts[deckTarget].description).trim()).toLocaleString("en-US")} of ${PLATFORM_META[deckTarget].captionLimit.toLocaleString("en-US")} characters.` : "Pip works on the platform open in the editor.",
          }
        : null;

  const assistant = (
    <Assistant
      pip={pipProps}
      step={step}
      hasMedia={hasMedia}
      upload={upload}
      meta={meta}
      watch={watch}
      captionMode={storyMeta.mode}
      copyLoading={adapting}
      drafts={drafts}
      platforms={[...live]}
      proposed={proposed}
      hold={placeHold}
      sending={placeSend}
      mode={mode}
      limits={limits}
      limitsFailed={limitsFailed}
      online={online}
      captions={!!(media && upload.kind === "done")}
      hasCaption={!!caption}
      storyOpen={storyOpen}
      storyWhy={blocked.story}
      onFooter={onPipFooter}
      onClose={closePip}
      expanded={pipBig}
      onExpand={() => setPipBig((v) => !v)}
    />
  );

  /** 1170: Step 1 is its own screen (the card, then the picked file with its progress), never the Step 2 stage. */
  const stepOne = step === "video" || (step === "story" && !hasMedia);
  /** Step 2 with a video: preview, editor and assistant side by side. */
  const stage = step === "story" && hasMedia;
  /** R1484: the caption editor mounts once the clean video is in (or a captioned copy is on its way). */
  const capMounted = !!(preCaption || (src && media && upload.kind === "done"));
  const storyFileBar = <VideoFileBar card meta={meta} upload={upload} onReplace={(f) => setReplacing(f)} onError={(m) => toast(m, "info")} />;
  const pipShown = wide ? panel.open : drawer;
  const viewDrafts = hasMedia && savedAt && (
    <Link href="/content?filter=draft" className="inline-flex min-h-11 items-center px-1 text-xs font-semibold underline underline-offset-4">
      View drafts
    </Link>
  );
  const railStatus = (
    <div className="flex flex-wrap items-center justify-end gap-x-1">
      {hasMedia && syncLine}
      <div className="flex items-center gap-x-1">
        {viewDrafts}
        {startOverButton}
      </div>
    </div>
  );
  /** Below 1280px Pip is a drawer; on Everywhere and Launch this is the way in. */
  const pipButton = (
    <div className="mb-4 flex items-center justify-between gap-2 xl:hidden">
      {startOverButton}
      <Button variant="subtle" size="sm" className="min-h-11" onClick={openDrawer} aria-haspopup="dialog" aria-expanded={drawer} aria-controls={ASSISTANT_PANEL}>
        <Sparkles className="h-4 w-4" aria-hidden="true" /> {step === "launch" ? "Pip's checklist" : "Pip's notes"}
      </Button>
    </div>
  );
  /** 1182: below 1280px a folded Pip is this small button, floating just over the action bar's right end. */
  const pipFabButton = drawer ? null : (
    <Button ref={pipFab} variant="lime" size="icon" className="h-12 w-12 rounded-full shadow-[0_12px_28px_-10px_hsl(var(--lime)/0.75)]" onClick={openDrawer} aria-haspopup="dialog" aria-expanded={false} aria-controls={ASSISTANT_PANEL} aria-label="Open the Outlly assistant">
      <Sparkles className="h-5 w-5" aria-hidden="true" />
    </Button>
  );

  return (
    <CaptionRunProvider value={capStore}>
    <ValidationStateProvider issues={issues} checkedAt={server?.at ?? null} openResolver={openResolver}>
    <div className="relative flex gap-0 lg:min-h-dvh">
      <Glow />
      <div className="relative min-w-0 flex-1" inert={sheet || undefined}>
        {/* The editor is the one studio surface off the page frame on purpose (1104): Pip sits beside its column.
            R1525: it uses the studio gutter at every width, so its left edge matches the framed pages beside the rail.
            1170: one column for every step, about 900 to 1100px beside Pip and wider when Pip folds; the four steps
            sit at its top, aligned with the heading, the card and the action bar.
            R1484: Step 1 keeps that column; Your Story, Everywhere and Launch are bento grids and take the room there is. */}
        <div className={cn("mx-auto flex w-full flex-col px-[var(--frame-gutter)] pb-4 pt-2 transition-[max-width] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none sm:pt-3 lg:pb-16 lg:pt-5", stepOne ? (pipShown ? "max-w-[1100px]" : "max-w-[1240px]") : pipShown ? "max-w-[1480px]" : "max-w-[1640px]")}>
          {/* R1523: on a phone, Step 1's Start over sits at the end of the step row instead of a row of its own. */}
          <StepProgress step={step} furthest={furthest} reachable={reachable} blocked={blocked} onGo={onGo} trailing={stepOne ? undefined : railStatus} phoneTrailing={stepOne ? startOverBtn(true) : undefined} counts={counts} onIssues={onStepIssues} className="mb-3 md:mb-4 lg:mb-5" />
          {/* R1571: sent here by a fix in the approval popup: one way back to it, with everything kept. */}
          {fixReturn && step !== "launch" && <ReturnToApprovalAction className="mb-4" onReturn={backToApproval} note="Your fixes are kept. Nothing is sent until you approve it." />}
          {recOffer && (
            <section aria-label="Recommendation" className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl bg-card/70 px-4 py-2 text-sm hairline">
              <p className="min-w-0 flex-1 py-2">
                You already have words here. Start from <span className="font-semibold">{recOffer.title}</span> instead?
              </p>
              <Button size="sm" className="min-h-11 px-4" onClick={() => applyRec(recOffer)}>
                Use recommendation
              </Button>
              <Button variant="ghost" size="sm" className="min-h-11 px-3" onClick={() => setRecOffer(null)}>
                Keep my draft
              </Button>
            </section>
          )}
          {fromRec && (
            <div role="status" className="mb-4 flex flex-wrap items-center gap-x-2 rounded-2xl bg-card/70 py-1 pl-4 pr-1 text-sm hairline">
              <Sparkles className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <p className="min-w-0 flex-1 py-2">
                Started from a recommendation: <span className="font-semibold">{fromRec.title}</span>
                {fromRec.topic ? <span className="text-muted-foreground"> ({fromRec.topic})</span> : null}
                {fromRec.note ? <span className="mt-0.5 block text-muted-foreground">{fromRec.note}</span> : null}
              </p>
              <Link href="/intelligence" className="inline-flex min-h-11 items-center rounded-full px-3 font-semibold underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                Intelligence
              </Link>
              <button type="button" aria-label="Dismiss" onClick={() => setFromRec(null)} className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:text-foreground">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
          {/* Steps animate in on mount. No exit choreography: a nested exit that never settles must not strand the next step. */}
            {stepOne && (
              <motion.section key="drop" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={T.page} aria-labelledby="drop-title" data-testid="step-one" className={`${createFont.variable} font-create`}>
                {/* 1170: a compact heading, the kind switch under it, then the card. Nothing competes with the upload.
                    R1364: on Step 1 the draft controls sit quietly above the heading at every width, never squeezed into the stepper. */}
                <div className="-mt-1 mb-1 hidden justify-end md:flex">{railStatus}</div>
                {/* R1523: phones: Start over is in the step row; the draft's sync line and View drafts stay here once there is a video. */}
                {hasMedia && (
                  <div className="-mt-1 mb-1 flex flex-wrap items-center justify-end gap-x-1 md:hidden">
                    {syncLine}
                    {viewDrafts}
                  </div>
                )}
                <h1 id="drop-title" className="st-title text-balance font-semibold leading-[1.1] tracking-[-0.03em]">
                  Let&apos;s start with <span className="accent-serif energy-text">your video.</span>
                </h1>
                <p className="mt-1.5 max-w-[62ch] text-pretty text-[15px] leading-relaxed text-muted-foreground pwa:hidden">
                  Upload your content. Outlly will prepare it for Reels, Shorts, and other supported platforms.
                </p>
                {!initialPost && <PostKindSwitch inline value="video" className="mt-3" />}
                {!accountList.some((a) => a.status === "connected") && (
                  <p className="mt-2 text-[13px] text-muted-foreground">
                    No accounts connected yet. You can still upload and save a draft.{" "}
                    <Link href="/accounts" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">Connect an account</Link>
                  </p>
                )}
                {/* R1484: one card, one view. Empty, the drop zone is all of it; with a video, the same card becomes the
                    picked file (preview left, details right from 768px, stacked on phones), and it takes a drop to
                    replace the video. The drop zone is not mounted then, so there is one drop path. */}
                <div data-testid="upload-step" data-layout={cardLayout(hasMedia)} className="mt-4 rounded-[26px] bg-card/70 p-2 shadow-[0_18px_40px_-30px_hsl(var(--foreground)/0.35)] hairline sm:p-2.5">
                  {hasMedia ? (
                    <UploadFileCard
                      name={media?.filename ?? fileRef.current?.name ?? "Your video"}
                      size={meta.size}
                      poster={poster}
                      src={src}
                      duration={meta.duration}
                      width={meta.width}
                      height={meta.height}
                      mimeType={meta.mimeType}
                      upload={upload}
                      online={online}
                      onPause={upload.kind === "uploading" ? pauseUpload : undefined}
                      onResume={upload.kind === "paused" && fileRef.current ? resumeUpload : undefined}
                      onRetry={upload.kind === "failed" && fileRef.current ? retryUpload : undefined}
                      onCancel={upload.kind === "uploading" || upload.kind === "paused" ? () => setStopAsk(true) : undefined}
                      onRemove={() => setStopAsk(true)}
                      onReplace={setReplacing}
                      dropMode={zoneMode(hasMedia, upload.kind)}
                      limits={limits}
                      limitsFailed={limitsFailed}
                    />
                  ) : (
                    <UploadCard limits={limits} limitsFailed={limitsFailed} onFiles={takeFiles} error={pickError} batchMax={BULK_MAX} />
                  )}
                </div>
                {/* 1212: the tips fold into one compact panel, closed by default; the size limit comes from the server, never a typed number. */}
                <UploadTips limits={limits} limitsFailed={limitsFailed} className="mt-3" />
                {/* R1373: a file already uploaded can be picked from the media library instead of uploading it again. */}
                {!hasMedia && !initialPost && (
                  <p className="mt-3 text-sm text-muted-foreground">
                    Already uploaded it?{" "}
                    <Link href="/content/library" data-library-pick className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                      Choose from your media library
                    </Link>
                  </p>
                )}
              </motion.section>
            )}

            {stage && (
              <motion.section key="stage" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, x: -30 }} transition={T.card} aria-label="Your video" data-tips-ready={upload.kind === "done" ? "" : undefined} data-pip={pipShown ? "open" : "closed"} className="bento">
                <h1 className="sr-only">Create</h1>
                {/* Below 1280px the journey rail is hidden, so Start over (1162) sits above the Pip card. */}
                <div className="mb-2 flex justify-end xl:hidden">{startOverButton}</div>
                {/* Below 1280px the assistant lives in a drawer: this is the way in, first, since Step 2 starts there. */}
                <div className="glass mb-5 flex items-center gap-3 rounded-[22px] p-3 pl-4 xl:hidden">
                  <span className="lime-bg grid h-9 w-9 shrink-0 place-items-center rounded-full" aria-hidden="true">
                    <Sparkles className="h-4 w-4" />
                  </span>
                  <p className="min-w-0 flex-1 text-[13px] leading-snug">
                    <span className="block font-semibold">{someAdapted ? "Ask Pip to sharpen a caption" : "Stuck on the words? Ask Pip"}</span>
                    <span className="block text-muted-foreground">{someAdapted ? "A better hook, shorter, a clearer CTA. You approve every change." : "A sharper hook, hashtags, your own voice. You write it below; Pip only suggests."}</span>
                  </p>
                  <Button variant="primary" size="sm" className="min-h-11 shrink-0" onClick={openDrawer} aria-haspopup="dialog" aria-expanded={drawer} aria-controls={ASSISTANT_PANEL}>
                    Open Pip
                  </Button>
                </div>
                {/* R1484: a video-first bento. R1533: row 1 the player (the one <video>, with the live subtitle canvas over it)
                    and Your caption beside it; then the video and subtitle status beside the subtitle style (dense flow), then
                    the transcript across the row. One column keeps this editing order: video, caption, subtitles. */}
                <div className="bento-grid grid-flow-row-dense" data-testid="story-bento">
                  <div data-testid="bento-video" className="glass bento-card b-7">
                    <button
                      type="button"
                      aria-expanded={!videoShut}
                      aria-controls="stage-video"
                      onClick={() => (capVideo.current?.pause(), setVideoShut((v) => !v))}
                      className="mb-3 flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl px-3 text-[13px] font-semibold hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:hidden"
                    >
                      {videoShut ? "Show video preview" : "Hide video preview"}
                      <ChevronDown className={cn("h-4 w-4 transition-transform duration-200 motion-reduce:transition-none", !videoShut && "rotate-180")} aria-hidden="true" />
                    </button>
                    <div id="stage-video" className={cn(videoShut && "max-md:hidden")}>
                      <VideoStage
                        hero
                        roomBelow={capTranscribing}
                        videoRef={capVideo}
                        overlay={<canvas ref={capCanvas} className="pointer-events-none absolute inset-0 h-full w-full object-cover" aria-hidden="true" />}
                        src={capLive && preCaption ? preCaption.media.url : src}
                        poster={poster}
                        filename={media?.filename ?? fileRef.current?.name}
                        meta={meta}
                        upload={upload}
                        onReplace={(f) => setReplacing(f)}
                        onRetry={fileRef.current ? retryUpload : undefined}
                        onCancel={() => setStopAsk(true)}
                        onError={(m) => toast(m, "info")}
                      />
                    </div>
                  </div>
                {/* R1209: Your Story writes the main caption only. The platforms, their captions and approving them
                    are all on Everywhere, written once from this caption on the way in. R1533: the caption card is second,
                    beside the player, so the words are in reach without scrolling past the subtitle cards. */}
                <StoryComposer
                  className="b-5"
                  mode={storyMeta.mode}
                  onMode={changeMode}
                  story={story}
                  onStory={setStory}
                  watch={watch}
                  longForm={longForm}
                  online={online !== false}
                  original={storyMeta.original}
                  accepted={storyMeta.accepted}
                  onGenerate={analyze}
                  onRestore={restoreOriginal}
                  onUse={() => (reachable.everywhere ? goTo("everywhere") : toast(blocked.everywhere ?? "Write your caption first.", "info"))}
                  asking={captionAsk}
                  onAsk={(a) => void askCaption(a)}
                  canBack={canBack}
                  onBack={() => setStory(storyMeta.before)}
                  status={autosaveLine(saved, savedAt)}
                  suggestion={
                    captionProposal && {
                      text: captionProposal.text,
                      why: captionProposal.why,
                      label: captionProposal.ask === "regenerate" ? "New from your video" : CAPTION_ASK_LABEL[captionProposal.ask],
                      from: captionProposal.from,
                      stale: story.trim() !== captionProposal.from.trim(),
                    }
                  }
                  onApply={() => takeSuggestion(true)}
                  onEditSuggestion={() => takeSuggestion(false)}
                  onSkip={() => setCaptionProposal(null)}
                  top={
                    hasMedia ? (
                      <>
                        <LanguageBar m={ml} />
                        <PlanControl m={ml} />
                      </>
                    ) : undefined
                  }
                  tabs={<VersionTabs m={ml} />}
                  alt={versionAlt(ml)}
                />
                {/* R1533: the subtitles come after Your caption (they came first from R1206): the spoken words on the video,
                    kept a separate thing from each platform's social caption. The editor is one component that returns its
                    cards (status, transcript, style) straight into this grid. */}
                {capMounted ? (
                  <CaptionBurner
                    lead={storyFileBar}
                    video={capVideo}
                    canvas={capCanvas}
                    onLive={onCapLive}
                    key={preCaption?.media.id ?? media?.id}
                    /* always the clean video, so the preview overlay and a re-burn never double the captions */
                    src={(preCaption ? preCaption.media.url : src) ?? src ?? ""}
                    file={preCaption ? preCaption.file : fileRef.current}
                    filename={(preCaption?.media ?? media)?.filename ?? fileRef.current?.name ?? "video.mp4"}
                    duration={meta?.duration ?? 0}
                    initialTrack={restoredTrack ?? undefined}
                    onTrackChange={onTrackChange}
                    session={(preCaption?.media ?? media)?.id}
                    onBurned={onCapBurned}
                    onUndo={
                      preCaption
                        ? () => {
                            const p = preCaption;
                            uploadAbort.current?.abort(); // a captioned upload still in flight must not land afterwards
                            setPreCaption(null);
                            fileRef.current = p.file;
                            synced.current = p.media.id;
                            setMedia(p.media);
                            setLocalMeta(null);
                            setLocalPoster(null);
                            setLocalUrl(null);
                            setUpload({ kind: "done" });
                          }
                        : undefined
                    }
                    onError={(m) => toast(m, "error")}
                  />
                ) : (
                  <SubtitleStatusCard file={storyFileBar} className="b-12" />
                )}
                <SaveDraft className="px-1 xl:hidden" state={saved} at={savedAt} onSave={saveDraftNow} busy={saved === "saving"} hideButton sync={syncLine} />
                </div>
              </motion.section>
            )}

            {step === "everywhere" && (
              <motion.section key="deck" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={T.page}>
                <h1 className="sr-only">Make it fit everywhere</h1>
                {pipButton}
                <PlatformDeck
                  drafts={drafts}
                  onDraft={onDraft}
                  accounts={accounts}
                  options={options}
                  media={{ src, poster, ...meta }}
                  writing={[...new Set([...adaptWriting, ...(asking ? [asking.p] : [])])]}
                  adapted={adapted}
                  onRegenerate={(pl) => void adapt([pl], { fresh: true, direct: true, tone: adaptTone ?? undefined })}
                  onRegenerateAll={(t) => void adapt(adaptPlaces, { fresh: true, tone: t ?? adaptTone ?? undefined })}
                  tone={adaptTone}
                  onRestore={restoreAdapted}
                  onStopWriting={adapting ? stopAdapt : undefined}
                  rewriting={rewriting}
                  onRewrite={rewrite}
                  onConnect={connect}
                  hook={hook ?? ""}
                  onHook={(h) => setHook(h)}
                  online={online}
                  proposals={sugg.proposals}
                  undo={sugg.undo}
                  onAccept={(p) => onSuggest({ t: "accept", p, draft: drafts[p] })}
                  onReject={(p) => onSuggest({ t: "reject", p })}
                  onRevert={(p) => onSuggest({ t: "revert", p })}
                  onActive={setDeckActive}
                  story={caption}
                  onEditSource={() => goTo("story", () => toast("Your caption is the one place it's written. Change it here, then ask Pip again.", "info"))}
                  open={deckOpen}
                  top={deckTop}
                  publishPick={(pl) => <PublishPick m={ml} platform={pl} />}
                />
              </motion.section>
            )}

            {step === "launch" && (
              <motion.section key="launch" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={T.page}>
                <h1 className="sr-only">Launch</h1>
                {pipButton}
                {/* R1265: a burn that finished off Step 2 is offered here too, so the clean video is never sent by accident. */}
                <PendingBurnNotice store={capStore} onBurned={onCapBurned} className="mb-4" />
                {/* Held places are listed with their reason and never sent; the bar's Publish waits until none are left. */}
                {/* R1327: the forecast prop is what the creator's own history says this draft will do, per destination, after the destinations. */}
                <LaunchPanel drafts={drafts} accounts={accounts} media={meta} poster={poster} hook={hook ?? ""} caption={caption} src={src} hold={previewing} title={draftTitle({ drafts, hook, filename: media?.filename ?? fileRef.current?.name })} tz={tz} when={when} onWhen={setWhen} onQueuePick={pickQueue} mode={mode} onMode={setMode} busy={launching} error={launchError} online={online}
                  forecast={<DraftForecast platforms={enabledPlatforms(drafts)} drafts={drafts} hook={hook ?? ""} media={meta} when={mode === "schedule" ? when : null} postId={postId} online={online} className="b-12" />}
                  onEdit={() => goTo("everywhere")}
                  onLeaveOut={(p) => onDraft(p, { enabled: false })}
                  pool={pool}
                  picks={picks}
                  dests={dests}
                  live={live}
                  onAccounts={onAccounts}
                  onConnect={(p) => void connect(p)}
                  onFix={fixOnDeck}
                  onReplaceVideo={() => {
                    goTo("video");
                    toast("Use Replace under your video to upload the version with music. Your copy stays.", "info");
                  }}
                  coverUrl={coverUrl}
                  onCover={setCoverUrl}
                  ensurePost={() => save({ force: true, strict: true })}
                  postId={postId}
                  onScheduleIssue={setScheduleIssue}
                  proposed={proposed}
                />
              </motion.section>
            )}
          {hasMedia && !stage && !stepOne && <SaveDraft className="mt-6 xl:hidden" state={saved} at={savedAt} onSave={saveDraftNow} busy={saved === "saving"} hideButton sync={syncLine} />}
          {/* R1523: with no video yet, Step 1's bar follows the upload card on phones and tablets instead of floating over it. */}
          <ActionBar state={bar} saveLabel={saved === "saving" ? "Saving" : "Save draft"} onAction={onBar} fill={stepOne} flow={stepOne && !hasMedia} pip={pipFabButton} smart={smart} />
          {fix.open && (
            <CreateResolver
              open
              onClose={closeFix}
              opened={fix.opened}
              drafts={drafts}
              check={checkWith}
              dests={dests}
              pool={pool}
              picks={picks}
              poster={poster}
              mode={mode}
              when={when}
              tz={tz}
              online={online}
              restore={fix.restore}
              outcome={fix.outcome}
              checking={serverChecking}
              focusId={fix.focusId}
              onCommit={commitFixes}
              onAccept={(p) => onSuggest({ t: "accept", p, draft: drafts[p] })}
              onReject={(p) => onSuggest({ t: "reject", p })}
              onReconnect={reconnectFromFix}
              onAccounts={onAccounts}
              onLeaveOut={(p) => onDraft(p, { enabled: false })}
              onWhen={setWhen}
              onSendNow={() => setMode("now")}
              onGo={fixElsewhere}
              onServerCheck={() => void recheck()}
              askFix={askFix}
              proposals={sugg.proposals}
            />
          )}
          {stepOne && !hasMedia && !initialPost && !restoreLocal && deviceReady && <SavedDrafts key={adopted} className={`${createFont.variable} font-create mt-8 border-t pt-8`} />}
        </div>
        <ConflictDialog
          open={comparing && !!conflict}
          local={{ title: draftTitle({ drafts, hook, filename: media?.filename ?? fileRef.current?.name }), story, hook, targets: drafts }}
          server={conflict}
          onKeepLocal={() => {
            if (conflict) sync.resolveConflict("local", conflict);
            setConflict(null);
            setComparing(false);
          }}
          onKeepServer={() => {
            if (conflict) keepServer(conflict);
            setConflict(null);
            setComparing(false);
          }}
          onClose={() => setComparing(false)}
        />
        <PreviewSheet open={previewing} onOpenChange={setPreviewing} platforms={enabled} drafts={drafts} accounts={accounts} src={src} poster={coverUrl ?? poster} />
        <ConfirmDialog
          open={!!replacing}
          onOpenChange={(o) => !o && setReplacing(null)}
          title="Replace your video?"
          body="The new video uploads in place of this one. Your story, hook and the copy for each platform stay as they are."
          confirmLabel="Replace video"
          cancelLabel="Keep this one"
          onConfirm={() => {
            const f = replacing;
            setReplacing(null);
            if (f) void pickFile(f);
          }}
        />
        <RoomConflictDialog
          room={roomAsk?.room ?? null}
          tz={tz}
          busy={launching}
          onClose={() => setRoomAsk(null)}
          onNext={(d) => {
            setWhen(d);
            setRoomAsk(null);
            toast(`Moved to ${fmt(d, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}. Press Schedule to book it.`, "info");
          }}
          onAnyway={() => {
            const how = roomAsk?.how ?? "schedule";
            setRoomAsk(null);
            void oneAtATime(launchLock, launch)(how, { allowConflicts: true });
          }}
        />
        <StartOverDialog
          open={overAsk}
          onOpenChange={(o) => !overBusy && setOverAsk(o)}
          busy={overBusy}
          error={overError}
          uploading={upload.kind === "uploading"}
          quota={{ monthly: limits?.quota ? !!limits.quota.monthly && !limits.quota.monthly.unlimited : limits?.storage?.kind === "monthly", storage: !!limits?.quota?.storage && !limits.quota.storage.unlimited }}
          keepsMedia={keepsFile}
          onSave={() => void startOver()}
          onDelete={() => void deleteAndStartOver()}
        />
        <ConfirmDialog
          open={stopAsk}
          onOpenChange={setStopAsk}
          title={upload.kind === "uploading" || upload.kind === "paused" ? "Stop this upload?" : "Remove this video?"}
          body="The video comes off this draft and you can pick another one. What you have written stays on this screen."
          confirmLabel={upload.kind === "uploading" || upload.kind === "paused" ? "Stop upload" : "Remove video"}
          cancelLabel={upload.kind === "uploading" ? "Keep uploading" : upload.kind === "paused" ? "Keep it paused" : "Keep it"}
          onConfirm={() => {
            setStopAsk(false);
            cancelUpload();
          }}
        />
      </div>

      {/* R1193: a div with a role, not an aside: an aside can't be a dialog, and swapping the element would unmount the chat. */}
      <div
        ref={drawerRef}
        aria-label="AI assistant"
        role={sheet ? "dialog" : "complementary"}
        aria-modal={sheet || undefined}
        onKeyDown={sheet ? onDrawerKey : undefined}
        style={sheet && kbInset ? { paddingBottom: kbInset } : undefined}
        className={cn(
          "xl:relative xl:sticky xl:top-[var(--dtop-h,0px)] xl:flex xl:h-[calc(100dvh-var(--dtop-h,0px))] xl:shrink-0 xl:items-start xl:p-3 xl:pb-[max(0.75rem,var(--sa-b))] xl:pr-[max(0.75rem,var(--sa-r))] xl:pt-[max(0.75rem,var(--sa-t))]",
          drawer ? "max-xl:fixed max-xl:inset-0 max-xl:z-[60] max-xl:flex max-xl:flex-col max-xl:justify-end md:max-xl:flex-row md:max-xl:justify-end" : "max-xl:hidden",
        )}
      >
        {sheet && <div className="absolute inset-0 bg-[hsl(240_10%_4%/0.55)]" aria-hidden="true" onClick={closeDrawer} />}
        <Button
          variant="subtle"
          size="icon"
          className={cn("hidden shrink-0 xl:inline-flex", panel.open && "xl:absolute xl:right-6 xl:top-[26px] xl:z-[2]")}
          onClick={togglePanel}
          aria-expanded={panel.open}
          aria-controls={ASSISTANT_PANEL}
          aria-label={panel.open ? "Hide the Outlly assistant" : "Show the Outlly assistant"}
        >
          {panel.open ? <PanelRightClose className="h-5 w-5" aria-hidden="true" /> : <PanelRightOpen className="h-5 w-5" aria-hidden="true" />}
        </Button>
        {/* Folded, never unmounted: the conversation and everything typed into it is still there when it comes back. */}
        <div
          id={ASSISTANT_PANEL}
          aria-hidden={!pipShown}
          inert={!pipShown}
          data-pip-size={pipBig ? "big" : "normal"}
          style={sheet && kbInset ? { maxHeight: `calc(${pipBig ? "100dvh" : "min(86dvh, 720px)"} - ${kbInset}px)` } : undefined}
          className={cn(
            "relative overflow-hidden",
            sheet ? "glass-strong" : "glass",
            "xl:h-full xl:rounded-[28px] xl:transition-[width,opacity] xl:duration-300 xl:ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
            // R1209 A3: 320 to 340px beside the page, so a suggestion reads in lines, not a column; Expand widens it.
            panel.open ? (pipBig ? "xl:w-[440px] xl:opacity-100 2xl:w-[480px]" : "xl:w-[320px] xl:opacity-100 2xl:w-[340px]") : "xl:w-0 xl:opacity-0",
            // 1182: a phone sheet as tall as what it holds, up to 86dvh; header and footer stay put while the middle scrolls.
            "max-xl:flex max-xl:max-h-[min(86dvh,720px)] max-xl:w-full max-xl:flex-col max-xl:rounded-t-[28px] max-xl:pb-[var(--sa-b)] md:max-xl:m-3 md:max-xl:mt-[max(0.75rem,var(--sa-t))] md:max-xl:mb-[max(0.75rem,var(--sa-b))] md:max-xl:max-h-none md:max-xl:w-[400px] md:max-xl:rounded-[28px] md:max-xl:pb-0",
            // R1209 A3: expanded, the phone sheet fills the screen (safe areas kept) and the tablet panel widens.
            pipBig && "max-xl:h-dvh max-xl:max-h-none max-xl:rounded-none max-xl:pt-[var(--sa-t)] md:max-xl:m-0 md:max-xl:w-[min(600px,100vw)] md:max-xl:rounded-none",
          )}
        >
          <Button ref={drawerClose} variant="ghost" size="icon" className="absolute right-3 top-4 z-[2] xl:hidden" onClick={closeDrawer} aria-label="Close Pip">
            <X className="h-5 w-5" aria-hidden="true" />
          </Button>
          {assistant}
        </div>
      </div>
    </div>
    </ValidationStateProvider>
    </CaptionRunProvider>
  );
}

const SENT_REACHABLE: Record<Step, boolean> = { video: false, story: false, everywhere: false, launch: false };
const noGo = () => {};

function Glow() {
  // R1223: the second glow hangs from the top (where the first screen ends), not the bottom. Pinned to the bottom it
  // slid down every time the workspace grew (drafts arriving, a step opening), and a visible blob that moves is a
  // layout shift: 0.2 CLS on a phone, measured, for a blur nobody could see moving.
  // R1526: on desktop the layer is fixed to the screen, behind everything (z -1). Inside the page column the shell's
  // overflow-x-clip cut the glow off in a hard line beside the rail, a dark frame around it (user 12-19). Fixed, it
  // fades on under the rail's glass. The lime glow keeps its place by the page's left edge: the rail column is 104px
  // folded and 264px open (rail plus its 12px gutters), so it starts 160px before that.
  return (
    // R1609: on a phone the layer starts 128px higher, behind the see-through top bar, so the glow runs up to the
    // top of the screen instead of stopping in a line under the bar (user 12-28). The glows move down to match.
    <div className="pointer-events-none absolute inset-0 overflow-hidden max-lg:-top-32 lg:fixed lg:z-[-1]" aria-hidden="true">
      <div className="animate-morph absolute -left-40 -top-40 h-[520px] w-[520px] bg-lime opacity-[0.13] blur-[120px] dark:opacity-[0.1] lg:left-[-56px] lg:[html[data-rail=open]_&]:left-[104px] max-lg:-top-8" />
      <div className="animate-morph absolute right-0 top-[60dvh] h-[480px] w-[480px] bg-accent opacity-[0.1] blur-[130px] [animation-delay:-6s] max-lg:top-[calc(60dvh+8rem)]" />
    </div>
  );
}
