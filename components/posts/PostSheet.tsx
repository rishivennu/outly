"use client";
import { useEffect, useRef, useState } from "react";
import { firstCommentLine } from "@/lib/client/first-comment";
import { threadLine, threadState } from "@/lib/thread-parts";
import { optionLabels } from "@/lib/target-options";
import { coverLine } from "@/lib/client/cover";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Archive, ArchiveRestore, Building2, CalendarClock, CalendarX, Check, ChevronLeft, ChevronRight, CircleAlert, Copy, Download, Eye, EyeOff, ExternalLink, FileText, Lightbulb, Link as LinkIcon, Loader2, MessageSquareWarning, PenLine, RefreshCw, RotateCcw, ShieldCheck, Trash2, Wrench, Zap, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PostModal, PostStatus, PostThumb, postLinks } from "./PostModal";
import { defaultSchedule } from "@/components/shared/DateTimePicker";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { CopyButton, copyText } from "@/components/ui/copy-button";
import { useUndoDelete } from "@/components/shared/useUndoDelete";
import { keepaliveDelete, undoablePost } from "@/lib/client/deferred-delete";
import { fmt, tzShort, useUser } from "@/components/shell/UserContext";
import { api, ApiError } from "@/lib/client/api";
import { PLATFORM_META, TARGET_COPY, type Platform, type TargetStatus } from "@/lib/domain";
import { targetErrorCopy } from "@/components/shared/errorCopy";
import type { PostView, TargetView } from "@/lib/services";
import { TeamNotes } from "./TeamNotes";
import { QuickEdit } from "./QuickEdit";
import { LinkedInPagePanel } from "./LinkedInPagePanel";
import { pageShareText } from "@/lib/social/linkedin-page";
import { TagsControl } from "@/components/content/TagsControl";
import { MovePanel } from "@/components/calendar/MoveDialog";
import { timeAction, timeSavedLine, unbooked } from "@/lib/calendar/booking";
import { displayStatus, type AttentionReason } from "@/lib/posts/attention";
import { recoveryActions, type RecoveryAction } from "@/lib/posts/recovery";
import { cn } from "@/lib/utils";

/** Live on the platform right now (hidden YouTube videos count: they still exist there). */
const isLive = (t: TargetView) => t.status === "published" && !!t.platformPostId && t.removeMode !== "deleted";

function targetLine(t: TargetView, scheduled: boolean) {
  const name = PLATFORM_META[t.platform].name;
  // R1219: say who removed it. "platform" = Outlly found it gone there (checked twice), not taken down from here.
  if (t.status === "published" && t.removeMode === "deleted") return t.removedVia === "platform" ? `Deleted on ${name} itself. Its numbers here are kept` : `Deleted from ${name}`;
  if (t.status === "published" && t.removeMode === "hidden") return `Private on ${name}. Only you can see it`;
  if (t.status === "published" && t.verifyState === "needs_verification") return `${name} said it couldn't find this post once. Outlly checks again before it believes that`;
  if (t.status === "published" && t.verifyState === "unavailable") return `Can't check ${name} right now: reconnect the account`;
  if (t.status === "published") return "Published";
  if (t.status === "pending") return scheduled ? "Waiting for its moment" : "Not sent yet";
  return TARGET_COPY[t.status as TargetStatus];
}

interface Props {
  post: PostView | null;
  onClose: () => void;
  onChange: (p: PostView) => void;
  onRemove: (id: string) => void;
  onDuplicate: (p: PostView) => void;
  /** 1148: puts a deleted post back (Undo). Without it, deleting goes through at once, as before. */
  onRestore?: (p: PostView) => void;
  /** P2: what needs a hand before this goes out (the calendar works it out); shows "Requires attention". */
  attention?: AttentionReason[];
  /** R1488: account names by target id, from the Post Performance answer (a PostView carries none). */
  accounts?: Record<string, string>;
  /** R1558: open straight on Quick Edit (a card's Edit button) instead of the details. */
  initialView?: "edit" | "remove";
}


/**
 * Post Details & Actions, shared by Content, Calendar and Approvals. R1488: a centred modal (components/posts/PostModal)
 * instead of the side panel; on Content it stacks over Post Performance. Every action and step is the one it was.
 */
export function PostSheet({ post, onClose, onChange, onRemove, onDuplicate, onRestore, attention, accounts, initialView }: Props) {
  const { timezone: tz, workspace } = useUser();
  const toast = useToast();
  const later = useUndoDelete();
  const router = useRouter();
  const [view, setView] = useState<"detail" | "edit" | "reschedule" | "unschedule" | "unpublish" | "remove" | "takedown" | "lipage">("detail");
  /** R1558: Quick Edit has words typed that aren't saved; closing asks first. */
  const editDirty = useRef(false);
  /** 1142: the second step of a delete. Nothing is deleted until the creator says yes on this one. */
  const [confirm, setConfirm] = useState<"everywhere" | "studio" | null>(null);
  const [takedownId, setTakedownId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const canEdit = post?.status === "draft" || post?.status === "scheduled";
    setView(initialView === "edit" && canEdit ? "edit" : initialView === "remove" ? "remove" : "detail");
    editDirty.current = false;
    setConfirm(null);
    setTakedownId(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post?.id, post?.scheduledAt]);

  /** R1488: which action card is working (its icon spins), and a guard so a double click never sends it twice. */
  const [doing, setDoing] = useState<string | null>(null);
  const inflight = useRef(false);
  // A new step moves focus to its heading (the control that opened it is gone); coming back lands on Actions.
  const headRef = useRef<HTMLHeadingElement>(null);
  const shownView = useRef(view);
  useEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    headRef.current?.focus();
  }, [view]);

  if (!post)
    return (
      <PostModal open={false} onClose={onClose} title="" icon={null} layer={1}>
        {null}
      </PostModal>
    );

  const editable = post.status === "draft" || post.status === "scheduled";
  const needsHand = post.status === "failed" || post.status === "partial";

  const run = async (fn: () => Promise<void>) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something got in the way. Let's try again.");
    } finally {
      inflight.current = false;
      setBusy(false);
      setDoing(null);
    }
  };

  /** P2: off the schedule, back to a draft (the cancel route); nothing is deleted. */
  const unschedule = () =>
    run(async () => {
      const r = await api<{ post: PostView }>(`/api/posts/${post.id}/cancel`, { method: "POST" });
      onChange(r.post);
      setView("detail");
      toast(r.post.status === "draft" ? "Taken off the schedule. It's a draft again." : "Taken off the schedule.", "info");
    });

  /** R1446: a Threads thread that stopped part way: the parts not live yet go again (live ones never do). */
  const retryThread = () =>
    run(async () => {
      const r = await api<{ post: PostView }>(`/api/posts/${post.id}/thread/retry`, { method: "POST" });
      onChange(r.post);
      toast("Sending the rest of the thread.");
    });

  const recover = (t: TargetView, a: RecoveryAction) => {
    if (a.kind === "reschedule") return setView("reschedule");
    if (a.kind !== "retry") return;
    return run(async () => {
      const r = await api<{ post: PostView }>(`/api/targets/${t.id}/retry`, { method: "POST" });
      onChange(r.post);
      toast(`Sending it to ${PLATFORM_META[t.platform].name} again.`);
    });
  };

  const duplicate = () =>
    run(async () => {
      const r = await api<{ post: PostView }>(`/api/posts/${post.id}/duplicate`, { method: "POST" });
      onDuplicate(r.post);
      toast("Made a copy. It's in your drafts.");
    });

  // R1219: archive = out of Content, Calendar and Home; still live on the platforms, numbers kept. Reversible.
  const archive = (archived: boolean) =>
    run(async () => {
      const r = await api<{ post: PostView }>(`/api/posts/${post.id}/archive`, { method: "POST", json: { archived } });
      onChange(r.post);
      toast(archived ? "Archived. It stays live and keeps its numbers; find it under Archived." : "Back in your library.", "info");
      router.refresh();
      if (archived) onClose();
    });

  // R1219: ask the platforms whether this post is still there (two misses before anything is called deleted).
  const checkNow = () =>
    run(async () => {
      const r = await api<{ post: PostView; sync: { checked: number; live: number; missing: number; deleted: number; unavailable: number } }>(`/api/posts/${post.id}/sync`, { method: "POST" });
      onChange(r.post);
      const s = r.sync;
      toast(
        !s.checked ? "Nothing to check here yet." : s.deleted ? "Confirmed: it's gone from the platform. Recorded as deleted there; its numbers are kept." : s.missing ? "Still not found. Outlly will check once more before calling it deleted." : s.unavailable ? "Couldn't check: reconnect the account first." : "Still live. All good.",
        "info",
      );
    });

  const reversible = !!onRestore && undoablePost(post);
  /** 1148: off the screen now, deleted when the Undo toast goes. */
  const removeLater = () => {
    const p = post;
    const url = `/api/posts/${p.id}`;
    onRemove(p.id);
    onClose();
    later(`post:${p.id}`, {
      commit: async () => {
        try {
          await api(url, { method: "DELETE" });
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
      },
      flush: () => keepaliveDelete(url),
      restore: () => onRestore?.(p),
      onFail: (e) => toast(e instanceof ApiError ? `${e.message} It's back in your studio.` : "Couldn't delete it, so it's back in your studio. Check your connection and try again.", "error"),
      // 1142: the freed post shows at once on Home, Create and Billing.
      onDone: () => router.refresh(),
    });
  };

  const remove = (everywhere: boolean) =>
    run(async () => {
      let r: DeleteAnswer | null = null;
      try {
        // 1142: Instagram and TikTok are deleted in their app first; "verify" makes Outlly check they are gone.
        r = await api(`/api/posts/${post.id}${everywhere ? `?platforms=1${appOnly.length ? "&appOnly=verify" : ""}` : ""}`, { method: "DELETE" });
      } catch (e) {
        // Already gone (another tab, a double click): that is what the creator asked for.
        if (!(e instanceof ApiError && e.status === 404)) {
          // Some platforms said yes before one said no: show what changed, keep the post so the rest can be retried.
          if (e instanceof ApiError && e.data?.post) onChange(e.data.post as PostView);
          throw e;
        }
      }
      onRemove(post.id);
      toast(deleteSummary(r), "info");
      // 1142: the freed post shows at once on Home, Create and Billing (server pages and the preloaded tabs).
      router.refresh();
      onClose();
    });

  const takedownTarget = post.targets.find((t) => t.id === takedownId) ?? null;
  const takeDown = (t: TargetView, action: "delete" | "hide" | "show") =>
    run(async () => {
      const r = await api<{ post: PostView }>(`/api/targets/${t.id}/remove`, { method: "POST", json: { action } });
      onChange(r.post);
      setView("detail");
      const name = PLATFORM_META[t.platform].name;
      toast(action === "delete" ? `Deleted from ${name}.` : action === "hide" ? `Now private on ${name}.` : `Public again on ${name}.`, "info");
    });

  const live = post.targets.filter(isLive);
  const deletable = live.filter((t) => t.canDelete);
  const appOnly = live.filter((t) => !t.canDelete);

  const title = post.title ?? post.hook?.split("\n")[0] ?? "Untitled idea";
  const caption = post.targets.find((t) => t.caption?.trim())?.caption ?? post.targets.find((t) => t.description?.trim())?.description ?? null;
  const desc = [post.hook, caption].find((x) => !!x?.trim() && x.trim() !== title.trim()) ?? null;
  const links = postLinks(post);
  const mediaUrl = post.format !== "text" && post.media?.url ? post.media.url : null;
  /** R1493: a LinkedIn destination with words in it can be put on the creator's company Page by hand (LinkedInPagePanel). */
  const liText = post.targets.map((t) => (t.platform === "linkedin" ? pageShareText(t) : "")).find(Boolean) ?? "";

  /** R1488: one live platform goes straight to its take-down step; several ask which one first. */
  const openUnpublish = () => {
    setError(null);
    if (live.length === 1) {
      setTakedownId(live[0].id);
      setView("takedown");
    } else setView("unpublish");
  };
  const copyLink = async () => {
    const l = links[0];
    if (!l) return;
    if (await copyText(l.url)) toast(links.length > 1 ? `${PLATFORM_META[l.platform].name} link copied.` : "Link copied.");
    else toast("Couldn't reach the clipboard. Open the post and copy its link from there.", "info");
  };
  /** Marks the card as working, then runs the same handler the old buttons ran. */
  const act = (key: string, fn: () => unknown) => () => {
    if (inflight.current) return;
    setDoing(key);
    void fn();
  };
  // Only actions Outlly can really do for this post, in the order a creator reaches for them.
  const acts: Act[] = [];
  if (links.length) acts.push({ key: "copy", label: "Copy link", icon: LinkIcon, onClick: () => void copyLink() });
  if (mediaUrl) acts.push({ key: "download", label: "Download media", icon: Download, href: mediaUrl, download: post.media?.filename, newTab: true });
  if (liText) acts.push({ key: "lipage", label: "Post to company page", icon: Building2, onClick: () => { setError(null); setView("lipage"); } });
  // R1558: Edit opens Quick Edit here (words per place, AI rewrite); the full editor is a link inside it.
  if (editable) acts.push({ key: "edit", label: "Edit post", icon: PenLine, onClick: () => { setError(null); setView("edit"); } });
  if (needsHand) acts.push({ key: "fix", label: "Fix it", icon: Wrench, href: `/create?post=${post.id}` });
  // R1499: on a draft this books it (MovePanel schedules it); an editor, who can't book, only sets a time.
  const timeLabel = post.status === "scheduled" ? "Reschedule" : timeAction(post.status, workspace?.role) === "schedule" ? "Schedule" : "Set a time";
  if (editable) acts.push({ key: "move", label: timeLabel, icon: CalendarClock, onClick: () => setView("reschedule") });
  if (post.status === "scheduled") acts.push({ key: "unschedule", label: "Cancel schedule", icon: CalendarX, onClick: () => setView("unschedule") });
  acts.push({ key: "duplicate", label: "Duplicate", icon: Copy, onClick: act("duplicate", duplicate), disabled: busy });
  if (post.targets.some((t) => isLive(t) && t.verifyState)) acts.push({ key: "check", label: "Check now", icon: RefreshCw, onClick: act("check", checkNow), disabled: busy });
  if (post.archivedAt) acts.push({ key: "unarchive", label: "Unarchive", icon: ArchiveRestore, onClick: act("unarchive", () => archive(false)), disabled: busy });
  else if (post.status !== "scheduled" && post.status !== "publishing") acts.push({ key: "archive", label: "Archive", icon: Archive, onClick: act("archive", () => archive(true)), disabled: busy });
  if (live.length) acts.push({ key: "unpublish", label: "Unpublish", icon: EyeOff, tone: "danger", onClick: openUnpublish, disabled: busy });
  acts.push({ key: "delete", label: post.status === "publishing" ? "Stop and delete" : "Delete post", icon: Trash2, tone: "danger", onClick: () => setView("remove"), disabled: busy });

  /** R1558: closing with unsaved Quick Edit words asks first. */
  const close = () => {
    if (view === "edit" && editDirty.current && !window.confirm("Discard the changes you haven't saved?")) return;
    editDirty.current = false;
    onClose();
  };

  return (
    <PostModal
      open={!!post}
      onClose={close}
      layer={1}
      icon={<FileText />}
      title="Post Details & Actions"
      closeLabel="Close details"
      footer={
        view === "detail" ? (
          <div className="flex gap-2 sm:justify-end">
            <Button variant="subtle" className="flex-1 sm:min-w-[7rem] sm:flex-none" onClick={onClose}>
              Close
            </Button>
            <Button variant="lime" className="flex-1 sm:min-w-[7rem] sm:flex-none" onClick={onClose}>
              <Check className="h-4 w-4" aria-hidden="true" /> Done
            </Button>
          </div>
        ) : undefined
      }
    >
      {view === "detail" && (
        <div className="space-y-6">
          <section aria-label="Post information" className="pm-card flex gap-4 p-3 sm:gap-5 sm:p-4">
            <PostThumb post={post} className="h-[128px] sm:h-[192px]" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div>
                <PostStatus status={attention ? displayStatus(post, attention) : post.status} />
              </div>
              <h3 className="line-clamp-2 text-base font-semibold leading-snug tracking-tight [overflow-wrap:anywhere] sm:text-lg">{title}</h3>
              {post.scheduledAt && post.status === "scheduled" && (
                <p className="text-sm">
                  Goes live <span className="font-semibold">{fmt(post.scheduledAt, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                </p>
              )}
              {post.scheduledAt && unbooked(post) && (
                <p className="text-sm">
                  Not scheduled yet. Time saved: <span className="font-semibold">{fmt(post.scheduledAt, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                </p>
              )}
              {post.publishedAt && <p className="text-sm text-muted-foreground">Went out {fmt(post.publishedAt, tz, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
              {desc && <p className="line-clamp-3 whitespace-pre-line text-sm text-muted-foreground [overflow-wrap:anywhere]">{desc}</p>}
              <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-1">
                {post.targets.length > 0 && (
                  <ul aria-label="Platforms" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                    {post.targets.map((t) => (
                      <li key={t.id} className="flex min-w-0 items-center gap-1.5 text-[13px]">
                        <PlatformOrb platform={t.platform} size={20} surface="dark" />
                        <span className="truncate text-muted-foreground">{accounts?.[t.id] ?? PLATFORM_META[t.platform].name}</span>
                        {accounts?.[t.id] && <span className="sr-only"> on {PLATFORM_META[t.platform].name}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {links[0] && (
                  <Button asChild variant="outline" className="shrink-0">
                    <a href={links[0].url} target="_blank" rel="noopener noreferrer">
                      View post <ExternalLink className="h-4 w-4" aria-hidden="true" />
                      <span className="sr-only">on {PLATFORM_META[links[0].platform].name} (new tab)</span>
                    </a>
                  </Button>
                )}
              </div>
            </div>
          </section>

          {attention && attention.some((r) => r.code !== "target_failed") && (
            <section aria-labelledby="attn-h" className="rounded-2xl bg-warning/10 p-4 ring-1 ring-inset ring-warning/25">
              <h3 id="attn-h" className="flex items-center gap-2 text-sm font-semibold">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Needs a hand before it goes out
              </h3>
              <ul className="mt-2 space-y-1 text-sm">
                {attention
                  .filter((r) => r.code !== "target_failed")
                  .map((r, i) => (
                    <li key={i} className="flex flex-wrap items-center justify-between gap-x-3">
                      <span>{r.message}</span>
                      {r.code.startsWith("account_") && (
                        <Link href="/accounts" className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">
                          Reconnect
                        </Link>
                      )}
                    </li>
                  ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="pd-actions-h">
            <h3 id="pd-actions-h" ref={headRef} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold outline-none">
              <Zap className="h-4 w-4 text-lime-ink" aria-hidden="true" /> Actions
            </h3>
            <div className="pm-actions mt-3">
              {acts.map((a) => (
                <ActionCard key={a.key} a={a} working={doing === a.key} />
              ))}
            </div>
            {error && <ErrorNote text={error} />}
          </section>

          <Tip post={post} live={live.length > 0} />

          <section aria-labelledby="pd-platforms-h" className="space-y-2">
            <h3 id="pd-platforms-h" className="text-sm font-semibold">
              Platforms
            </h3>
            <ul className="space-y-2">
              {post.targets.map((t) => {
                const h = t.status === "failed" ? targetErrorCopy(t.platform, t.errorCode, t.options) : null;
                const fc = t.status === "failed" ? null : firstCommentLine(t);
                const tl = t.status === "published" ? threadLine(threadState(t)) : null;
                const cv = coverLine(t, !!post.coverUrl);
                const ol = optionLabels(t.platform, t.options, post.format);
                return (
                  <li key={t.id} className="pm-card flex items-center gap-3 p-3">
                    <PlatformOrb platform={t.platform} size={32} surface="dark" />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 text-sm font-medium">
                        <span className="truncate">
                          {PLATFORM_META[t.platform].name} <span className="text-muted-foreground">{post.format === "text" ? "Text post" : post.format === "document" ? "Document" : PLATFORM_META[t.platform].format}</span>
                        </span>
                      </p>
                      <p className={h ? "text-xs text-destructive" : "truncate text-xs text-muted-foreground"}>{h ? h.title : targetLine(t, post.status === "scheduled")}</p>
                      {fc && <p className={fc.tone === "bad" ? "mt-0.5 text-xs text-destructive" : "mt-0.5 text-xs text-muted-foreground"}>{fc.text}</p>}
                      {tl && <p className={tl.tone === "bad" ? "mt-0.5 text-xs text-destructive" : "mt-0.5 text-xs text-muted-foreground"}>{tl.text}</p>}
                      {(tl?.tone === "bad" || tl?.paused) && (
                        <div className="mt-2">
                          <Button type="button" variant="subtle" size="sm" onClick={retryThread}>Try the rest again</Button>
                        </div>
                      )}
                      {cv && <p className={cv.tone === "bad" ? "mt-0.5 text-xs text-destructive" : "mt-0.5 text-xs text-muted-foreground"}>{cv.text}</p>}
                      {ol.length > 0 && <p className="mt-0.5 truncate text-xs text-muted-foreground">{ol.join(" · ")}</p>}
                      {h && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {recoveryActions({ platform: t.platform, status: t.status, errorCode: t.errorCode, postId: post.id }).map((a) =>
                            a.href ? (
                              <Button key={a.kind} asChild variant="subtle" size="sm">
                                <Link href={a.href}>{a.label}</Link>
                              </Button>
                            ) : (
                              <Button key={a.kind} variant="subtle" size="sm" onClick={() => recover(t, a)} disabled={busy}>
                                {a.kind === "retry" && <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />} {a.label}
                              </Button>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                    {t.url && (
                      <a href={t.url} target="_blank" rel="noopener noreferrer" aria-label={`Open on ${PLATFORM_META[t.platform].name} (new tab)`} className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground">
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    )}
                    {isLive(t) && (
                      <button
                        type="button"
                        onClick={() => {
                          setTakedownId(t.id);
                          setError(null);
                          setView("takedown");
                        }}
                        aria-label={`Take down from ${PLATFORM_META[t.platform].name}`}
                        title={`Take down from ${PLATFORM_META[t.platform].name}`}
                        className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <ReviewBlock post={post} onChange={onChange} />
          <TeamNotes post={post} onChange={onChange} />
          <TagsControl postId={post.id} />
        </div>
      )}

      {view === "edit" && (
        <div className="space-y-6">
          <SubHead
            icon={<PenLine />}
            title="Quick edit"
            note="Change the words for each place. Media, places and options are in the full editor."
            onBack={() => {
              if (editDirty.current && !window.confirm("Discard the changes you haven't saved?")) return;
              editDirty.current = false;
              setView("detail");
            }}
            headRef={headRef}
          />
          <QuickEdit
            post={post}
            onDirty={(d) => {
              editDirty.current = d;
            }}
            onCancel={() => {
              if (editDirty.current && !window.confirm("Discard the changes you haven't saved?")) return;
              editDirty.current = false;
              setView("detail");
            }}
            onSaved={(np) => {
              editDirty.current = false;
              onChange(np);
              setView("detail");
            }}
          />
        </div>
      )}

      {view === "reschedule" && (
        <div className="space-y-6">
          <SubHead icon={<CalendarClock />} title="When should this go live?" note={`Times are in ${tzShort(tz)}.`} onBack={() => setView("detail")} headRef={headRef} />
          <MovePanel
            post={post}
            initial={post.scheduledAt && +new Date(post.scheduledAt) > Date.now() + 60_000 ? new Date(post.scheduledAt) : defaultSchedule(tz)}
            onCancel={() => setView("detail")}
            onSaved={(np) => {
              const before = post.status;
              onChange(np);
              setView("detail");
              toast(timeSavedLine(before, np, np.scheduledAt ? `${fmt(np.scheduledAt, tz, { weekday: "long", hour: "numeric", minute: "2-digit" })} ${tzShort(tz)}` : null));
            }}
          />
        </div>
      )}

      {view === "lipage" && liText && (
        <div className="space-y-6">
          <SubHead icon={<Building2 />} title="Post it on your company Page" note="Outlly posts to LinkedIn from your profile. This opens your Page's composer with the post ready." onBack={() => setView("detail")} headRef={headRef} />
          <LinkedInPagePanel text={liText} media={mediaUrl ? { url: mediaUrl, filename: post.media?.filename } : null} />
        </div>
      )}

      {view === "unschedule" && (
        <div role="alertdialog" aria-labelledby="unsched-h" aria-describedby="unsched-more" className="space-y-6">
          <SubHead id="unsched-h" icon={<CalendarX />} title="Take it off the schedule?" onBack={() => setView("detail")} headRef={headRef} />
          <p id="unsched-more" className="text-sm text-muted-foreground">
            It won&rsquo;t go out{post.scheduledAt ? ` ${fmt(post.scheduledAt, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}. It goes back to your drafts with all its copy, so you can book it again any time.
          </p>
          <div className="grid gap-2 sm:flex sm:flex-row-reverse">
            <Button variant="danger" onClick={unschedule} disabled={busy}>
              <CalendarX className="h-4 w-4" /> {busy ? "Cancelling…" : "Cancel schedule"}
            </Button>
            <Button variant="ghost" onClick={() => setView("detail")} disabled={busy}>
              Keep it booked
            </Button>
          </div>
        </div>
      )}

      {view === "unpublish" && (
        <div className="space-y-6">
          <SubHead icon={<EyeOff />} tone="danger" title="Unpublish it from where?" note="Pick a platform. Outlly shows what that platform lets you do from here." onBack={() => setView("detail")} headRef={headRef} />
          <ul className="grid gap-2">
            {live.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => {
                    setTakedownId(t.id);
                    setError(null);
                    setView("takedown");
                  }}
                  className="pm-action pm-action-row"
                >
                  <PlatformOrb platform={t.platform} size={28} surface="dark" />
                  <span className="min-w-0 flex-1">
                    {PLATFORM_META[t.platform].name}
                    {t.removeMode === "hidden" && <span className="ml-2 text-xs font-normal text-muted-foreground">Private now</span>}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setView("detail")}>
              Keep it
            </Button>
          </div>
        </div>
      )}

      {view === "remove" && (
        <div className="space-y-6">
          <SubHead icon={<Trash2 />} tone="danger" title={`Delete \u201c${title}\u201d?`} onBack={() => setView("detail")} headRef={headRef} />
          {post.status === "publishing" && (
            <p className="rounded-2xl bg-secondary/50 p-3 text-sm text-muted-foreground">
              It&rsquo;s being sent right now. Outlly stops every platform that hasn&rsquo;t received it yet. If a platform already has it and is finishing it, that one can&rsquo;t be called back: wait until it&rsquo;s live, then delete it.
            </p>
          )}
          {post.status === "scheduled" && <p className="text-sm text-muted-foreground">It&rsquo;s booked for later. Deleting it cancels the booking, so it won&rsquo;t go out.</p>}
          {live.length === 0 ? (
            <p className="text-muted-foreground">This deletes it and all its copy from your studio.{reversible ? " You can undo it for a few seconds." : ""}</p>
          ) : (
            <>
              <p className="text-muted-foreground">
                It&rsquo;s live on {names(live)}. Delete it there too, archive it here (it stays live and keeps its numbers), or delete it from your studio only?
              </p>
              {appOnly.length > 0 && (
                <div className="rounded-2xl bg-secondary/50 p-3 text-sm">
                  <p className="text-muted-foreground">
                    {names(appOnly)} {appOnly.length === 1 ? "doesn't" : "don't"} let apps delete posts. To delete it there too, open it, tap the three dots, then Delete, and come back here. Outlly checks {names(appOnly)} before it removes anything, so your studio and {names(appOnly)} stay in step.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {appOnly.map((t) =>
                      t.url ? (
                        <a key={t.id} href={t.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 font-medium hairline hover:bg-secondary">
                          Open on {PLATFORM_META[t.platform].name} <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          <span className="sr-only">(new tab)</span>
                        </a>
                      ) : null,
                    )}
                  </div>
                </div>
              )}
            </>
          )}
          {confirm === null ? (
            <div className="grid gap-2">
              {live.length > 0 ? (
                <>
                  <Button variant="danger" onClick={() => setConfirm("everywhere")} disabled={busy} className="h-auto min-h-11 whitespace-normal py-2.5">
                    <Trash2 className="h-4 w-4" /> Delete from {names(live)} and my studio
                  </Button>
                  {!post.archivedAt && post.status !== "publishing" && (
                    <Button variant="subtle" onClick={() => archive(true)} disabled={busy} className="h-auto min-h-11 whitespace-normal py-2.5">
                      <Archive className="h-4 w-4" /> Archive: hide it here, keep it live and keep its numbers
                    </Button>
                  )}
                  <Button variant="subtle" onClick={() => setConfirm("studio")} disabled={busy} className="h-auto min-h-11 whitespace-normal py-2.5">
                    Delete from my studio only (stays live on {names(live)})
                  </Button>
                </>
              ) : (
                <Button variant="danger" onClick={() => (reversible ? removeLater() : remove(false))} disabled={busy}>
                  <Trash2 className="h-4 w-4" /> {busy ? "Deleting…" : "Delete post"}
                </Button>
              )}
              <Button variant="ghost" onClick={() => setView("detail")}>
                Keep it
              </Button>
            </div>
          ) : (
            <div role="alertdialog" aria-labelledby="del-confirm" aria-describedby="del-confirm-more" className="space-y-3 rounded-2xl bg-destructive/[0.08] p-4 ring-1 ring-inset ring-destructive/25">
              <p id="del-confirm" className="font-semibold">
                {confirm === "everywhere" ? `Delete it from ${names(live)} and your studio?` : "Delete it from your studio only?"}
              </p>
              <p id="del-confirm-more" className="text-sm text-muted-foreground">
                {confirm === "everywhere"
                  ? `This can't be undone. The ${post.format === "text" ? "post" : "video"}, its views and its comments on ${names(live)} go for good.${appOnly.length ? ` Delete it in the ${names(appOnly)} app first: Outlly checks, and removes nothing while it's still up.` : ""}`
                  : `It stays live on ${names(live)} with its views and comments. Outlly stops tracking it, and this can't be undone here.`}{" "}
                If it counted toward your plan&rsquo;s posts, you get that post back.
              </p>
              <div className="grid gap-2">
                <Button variant="danger" onClick={() => remove(confirm === "everywhere")} disabled={busy}>
                  <Trash2 className="h-4 w-4" /> {busy ? "Deleting…" : confirm === "everywhere" ? `Delete from ${names(live)}` : "Delete from my studio"}
                </Button>
                <Button variant="ghost" onClick={() => setConfirm(null)} disabled={busy}>
                  Back
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {view === "takedown" && takedownTarget && (
        <div className="space-y-6">
          <SubHead icon={<EyeOff />} tone="danger" title={`Take it down from ${PLATFORM_META[takedownTarget.platform].name}?`} onBack={() => setView("detail")} headRef={headRef} />
          <TakedownView t={takedownTarget} noun={post.format === "text" ? "post" : PLATFORM_META[takedownTarget.platform].format} busy={busy} onAction={(a) => takeDown(takedownTarget, a)} onBack={() => setView("detail")} />
        </div>
      )}

      {error && view !== "detail" && <ErrorNote text={error} />}
    </PostModal>
  );
}

type Act = { key: string; label: string; icon: LucideIcon; tone?: "danger"; onClick?: () => void; href?: string; newTab?: boolean; download?: string; disabled?: boolean };

/** R1488: one action in the Actions grid. Lime for the everyday ones, red for the ones that take something away. */
function ActionCard({ a, working }: { a: Act; working: boolean }) {
  const Icon = working ? Loader2 : a.icon;
  const inner = (
    <>
      <span className="pm-action-icon" aria-hidden="true">
        <Icon className={cn("h-[18px] w-[18px]", working && "animate-spin motion-reduce:animate-none")} />
      </span>
      <span className="min-w-0">{a.label}</span>
      {a.newTab && <span className="sr-only"> (new tab)</span>}
    </>
  );
  if (a.href && (a.newTab || a.download))
    return (
      <a href={a.href} target="_blank" rel="noopener noreferrer" download={a.download} className="pm-action" data-tone={a.tone}>
        {inner}
      </a>
    );
  if (a.href)
    return (
      <Link href={a.href} className="pm-action" data-tone={a.tone}>
        {inner}
      </Link>
    );
  return (
    <button type="button" onClick={a.onClick} disabled={a.disabled} aria-busy={working || undefined} className="pm-action" data-tone={a.tone}>
      {inner}
    </button>
  );
}

/** The heading of a step inside the modal (reschedule, delete, take down): focus lands here, Back goes to the details. */
function SubHead({ id, icon, title, note, tone, onBack, headRef }: { id?: string; icon: React.ReactNode; title: string; note?: string; tone?: "danger"; onBack: () => void; headRef: React.Ref<HTMLHeadingElement> }) {
  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="-ml-2 inline-flex h-9 items-center gap-1 rounded-full px-2 text-sm text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring touch:h-11"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Back to details
      </button>
      <div className="flex items-start gap-3.5">
        <span
          aria-hidden="true"
          className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-[14px] ring-1 ring-inset [&_svg]:h-5 [&_svg]:w-5", tone === "danger" ? "bg-destructive/10 text-destructive ring-destructive/25" : "bg-lime/10 text-lime-ink ring-lime/20")}
        >
          {icon}
        </span>
        <div className="min-w-0 pt-0.5">
          <h3 id={id} ref={headRef} tabIndex={-1} className="text-lg font-semibold leading-snug tracking-tight outline-none [overflow-wrap:anywhere]">
            {title}
          </h3>
          {note && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}
        </div>
      </div>
    </div>
  );
}

function ErrorNote({ text }: { text: string }) {
  return (
    <p role="alert" className="mt-4 flex items-start gap-2 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {text}
    </p>
  );
}

/** One short, true pointer for where this post is, with a link to the longer answer. */
function Tip({ post, live }: { post: PostView; live: boolean }) {
  const t =
    post.status === "draft"
      ? { text: "Schedule books it for the time you pick. Until then it's a draft and won't go out.", href: "/guides/plan-a-week-of-content" }
      : post.status === "scheduled"
        ? { text: "Reschedule moves it without touching the copy. Cancel schedule sends it back to your drafts with all its copy.", href: "/guides/plan-a-week-of-content" }
        : post.status === "failed" || post.status === "partial"
          ? { text: "Each platform below says what stopped it. Fix it opens the post in Create, where you can change it.", href: "/help" }
          : live
            ? { text: "Archive hides it here but keeps it live and keeps its numbers. Delete only when you want it gone for good.", href: "/guides/track-reels-shorts-analytics" }
            : { text: "Duplicate makes a copy in your drafts, ready to post again.", href: "/help" };
  return (
    <aside aria-labelledby="pd-tip-h" className="flex items-start gap-3 rounded-2xl bg-lime/[0.05] p-4 ring-1 ring-inset ring-lime/15">
      <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-lime-ink" aria-hidden="true" />
      <div className="min-w-0 text-sm">
        <h3 id="pd-tip-h" className="font-semibold">
          Helpful Tip
        </h3>
        <p className="mt-0.5 text-muted-foreground">{t.text}</p>
        <a href={t.href} target="_blank" rel="noopener" className="-mb-2 inline-flex min-h-[44px] items-center gap-1 font-medium text-lime-ink underline-offset-4 hover:underline">
          Learn more <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only">(new tab)</span>
        </a>
      </div>
    </aside>
  );
}

/** One platform's live copy: delete it there, or on YouTube make it private (and public again). */
function TakedownView({ t, noun, busy, onAction, onBack }: { t: TargetView; noun: string; busy: boolean; onAction: (a: "delete" | "hide" | "show") => void; onBack: () => void }) {
  const m = PLATFORM_META[t.platform];
  if (!t.canDelete && !t.canHide)
    return (
      <div className="space-y-6">
        <p className="text-muted-foreground">
          {m.name} doesn&rsquo;t let apps delete or hide posts, so this one has to come down in the {m.name} app: open the {noun}, tap the three dots, then Delete. It stays listed here until you remove it from your studio.
        </p>
        <div className="grid gap-2">
          {t.url && (
            <Button asChild variant="primary">
              <a href={t.url} target="_blank" rel="noopener noreferrer">
                Open on {m.name} <ExternalLink className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">(new tab)</span>
              </a>
            </Button>
          )}
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
        </div>
      </div>
    );
  const hidden = t.removeMode === "hidden";
  return (
    <div className="space-y-6">
      <p className="text-muted-foreground">
        {hidden
          ? `It's private on ${m.name} right now: only you can see it. Make it public again, or delete it for good.`
          : `Deleting removes the ${noun} from ${m.name} for good, with its views and comments. It stays in your studio, marked deleted, so you can post it again.`}
        {!hidden && t.canHide && ` Not sure? Make it private instead: nobody else sees it, and you can bring it back any time.`}
      </p>
      <div className="grid gap-2">
        {hidden ? (
          <Button variant="primary" onClick={() => onAction("show")} disabled={busy}>
            <Eye className="h-4 w-4" aria-hidden="true" /> {busy ? "Working…" : "Make it public again"}
          </Button>
        ) : (
          t.canHide && (
            <Button variant="subtle" onClick={() => onAction("hide")} disabled={busy}>
              <EyeOff className="h-4 w-4" aria-hidden="true" /> {busy ? "Working…" : "Make it private"}
            </Button>
          )
        )}
        {t.canDelete && (
          <Button variant="danger" onClick={() => onAction("delete")} disabled={busy}>
            <Trash2 className="h-4 w-4" aria-hidden="true" /> {busy ? "Deleting…" : `Delete from ${m.name}`}
          </Button>
        )}
        <Button variant="ghost" onClick={onBack}>
          Keep it
        </Button>
      </div>
    </div>
  );
}

/**
 * Team approval, in the one place a post lives. The token is shown once (when the link is created)
 * and never again: the server only keeps its hash.
 */
function ReviewBlock({ post, onChange }: { post: PostView; onChange: (p: PostView) => void }) {
  const toast = useToast();
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const review = post.review;
  const settled = post.status === "published" || post.status === "publishing";

  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ url: string; post: PostView }>(`/api/posts/${post.id}/review`, { method: "POST" });
      setLink(r.url);
      onChange(r.post);
      await copy(r.url);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't make a review link. Let's try again.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async (url: string) => {
    if (await copyText(url)) toast("Review link copied. Paste it wherever your team talks.");
    else toast("Couldn't reach the clipboard. The link is on screen, so copy it by hand.", "info");
  };

  const toggle = async (on: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ post: PostView }>(`/api/posts/${post.id}`, { method: "PATCH", json: { requireApproval: on } });
      onChange(r.post);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't save that. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="review-h" className="rounded-2xl bg-secondary/40 p-4 hairline">
      <h3 id="review-h" className="flex items-center gap-2 text-sm font-semibold">
        <ShieldCheck className="h-4 w-4" /> Review
      </h3>
      <p className="mt-2 text-sm text-muted-foreground">
        {!review ? (
          "Nobody has looked at this yet."
        ) : review.status === "approved" ? (
          <span className="inline-flex items-center gap-1.5 text-foreground">
            <Check className="h-4 w-4" /> Approved by {review.reviewerName ?? "a reviewer"}
          </span>
        ) : review.status === "changes_requested" ? (
          <span className="inline-flex items-center gap-1.5 text-warning-ink">
            <MessageSquareWarning className="h-4 w-4" /> {review.reviewerName ?? "A reviewer"} asked for changes
          </span>
        ) : review.expired ? (
          "That review link expired before anyone used it."
        ) : (
          "Waiting on a reviewer."
        )}
      </p>
      {review?.note && <p className="mt-2 whitespace-pre-wrap rounded-xl bg-background/60 p-3 text-sm">{review.note}</p>}

      {link && (
        <p className="mt-3 break-all rounded-xl bg-background/60 p-3 text-xs">
          {link}
          <span className="mt-1 block text-muted-foreground">Shown once. Copy it now.</span>
        </p>
      )}

      {!settled && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="subtle" size="sm" onClick={send} disabled={busy}>
            <LinkIcon className="h-4 w-4" /> {review ? "New review link" : "Send for review"}
          </Button>
          {link && (
            <CopyButton variant="ghost" size="sm" text={link} label="Copy again" what="Review link" failText="Couldn't reach the clipboard. The link is on screen, so copy it by hand." />
          )}
        </div>
      )}

      <label className="mt-4 flex items-start gap-3 text-sm">
        <input type="checkbox" checked={post.requireApproval} onChange={(e) => toggle(e.target.checked)} disabled={busy || settled} className="mt-0.5 h-5 w-5 shrink-0 rounded-md" />
        <span>
          Require approval before publish
          <span className="block text-xs text-muted-foreground">
            {post.requireApproval && !post.approved ? "Publishing and scheduled sends are held until someone approves." : "Nothing is held up right now."}
          </span>
        </span>
      </label>
      {err && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {err}
        </p>
      )}
    </section>
  );
}

/** What actually happened, in one line: local, remote and anything left for the creator to do. */
type DeleteAnswer = {
  local: "deleted" | "already_gone";
  stopped: number;
  remote: { platform: Platform; outcome: "deleted" | "failed" | "manual" | "kept" }[];
  quota?: { used: number; left: number | null; limit: number; period: "week" | "month"; freed: boolean } | null;
};

/** "Instagram", "Instagram and YouTube", "Instagram, YouTube and X". */
const names = (ts: { platform: Platform }[]) => {
  const n = [...new Set(ts.map((t) => PLATFORM_META[t.platform].name))];
  return n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};

export function deleteSummary(r: { local: string; stopped: number; remote: { platform: Platform; outcome: string }[]; quota?: DeleteAnswer["quota"] } | null) {
  if (!r) return "It was already removed.";
  const names = (o: string) => r.remote.filter((x) => x.outcome === o).map((x) => PLATFORM_META[x.platform]?.name ?? x.platform);
  const del = names("deleted");
  const manual = names("manual");
  const kept = names("kept");
  const parts = [del.length ? `Deleted from ${del.join(", ")} and your studio.` : r.local === "already_gone" ? "It was already removed." : "Removed from your studio."];
  if (r.stopped) parts.push("Nothing more will be sent.");
  if (manual.length) parts.push(`Still live on ${manual.join(" and ")}: delete it in the app.`);
  if (kept.length) parts.push(`Still live on ${kept.join(", ")}.`);
  // 1142: the count right after the delete, so the creator knows they can post again.
  const q = r.quota;
  if (q && q.left !== null && q.limit > 0) parts.push(q.left > 0 ? `You can post ${q.left} more this ${q.period}.` : `No posts left this ${q.period}.`);
  return parts.join(" ");
}
