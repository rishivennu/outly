"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, ExternalLink, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { RewriteIn } from "@/components/shared/RewriteIn";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError, offerUpgrade } from "@/lib/client/api";
import { editCopyOf, genErrorText, NoFramesError, writeVideoCopy, type AdaptItem } from "@/lib/client/bulk-captions";
import { mediaCaptionLimit } from "@/lib/client/checks";
import { intoForm } from "@/lib/client/rewrite-form";
import type { RewriteAnswer } from "@/lib/captions/rewrite-post";
import { isLongForm } from "@/lib/ai/adapt-core";
import { readFrames } from "@/components/create/frame";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { quickCount, quickFields, quickIssues, quickPatch, quickRows, regenSource, titleOver, type QuickRow } from "@/lib/posts/quick-edit";
import type { PostView } from "@/lib/services";
import { cn } from "@/lib/utils";

/**
 * R1558: Quick Edit inside Post Details (Calendar and Content share it). Saves with the copy it started from
 * (baseUpdatedAt), so an edit made elsewhere meanwhile is a conflict to reload, never a silent overwrite.
 * The full editor stays one link away for media, options and places.
 */
export function QuickEdit({ post, onSaved, onCancel, onDirty }: { post: PostView; onSaved: (p: PostView) => void; onCancel: () => void; onDirty?: (dirty: boolean) => void }) {
  const toast = useToast();
  // The copy this edit started from. A live refresh (another tab, the Calendar's own refetch) moves it only while
  // nothing is typed; with changes in hand the save goes on this base and the server says if it is stale.
  const [base, setBase] = useState(() => ({ id: post.id, stamp: post.updatedAt, title: post.title ?? "", rows: quickRows(post.targets) }));
  const before = base.rows;
  const [title, setTitle] = useState(base.title);
  const [rows, setRows] = useState<QuickRow[]>(base.rows);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [writing, setWriting] = useState<Platform | null>(null);
  const [rewriting, setRewriting] = useState(false);
  /** R1628: the words before the last Rewrite, so Undo puts them back. */
  const [wordsBefore, setWordsBefore] = useState<QuickRow[] | null>(null);
  const regenAbort = useRef<AbortController | null>(null);
  useEffect(() => () => regenAbort.current?.abort(), []);

  const text = post.format === "text";
  const limit = (p: Platform) => (text ? PLATFORM_META[p].captionLimit : mediaCaptionLimit(p));
  const changes = quickPatch(rows, before);
  const titleChanged = title.trim() !== base.title.trim();
  const dirty = changes.length > 0 || titleChanged;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (post.id === base.id && post.updatedAt === base.stamp) return;
    if (post.id === base.id && dirtyRef.current) return;
    const next = { id: post.id, stamp: post.updatedAt, title: post.title ?? "", rows: quickRows(post.targets) };
    setBase(next);
    setTitle(next.title);
    setRows(next.rows);
    setStale(false);
    setError(null);
  }, [post, base.id, base.stamp]);
  const issues = quickIssues(rows, { text, limit });
  // R1558: a block body, so the effect never hands React a value it would try to run as a cleanup.
  useEffect(() => {
    onDirty?.(dirty);
  }, [dirty, onDirty]);

  const set = (p: Platform, patch: Partial<QuickRow>) => setRows((rs) => rs.map((r) => (r.platform === p ? { ...r, ...patch } : r)));

  const save = async () => {
    if (saving || !dirty || issues.length) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ post: PostView }>(`/api/posts/${post.id}`, {
        method: "PATCH",
        json: { ...(titleChanged ? { title: title.trim().slice(0, 200) } : {}), ...(changes.length ? { targets: changes } : {}), baseUpdatedAt: base.stamp },
      });
      dirtyRef.current = false;
      setWordsBefore(null);
      onSaved(r.post);
      toast("Changes saved.");
    } catch (e) {
      if (e instanceof ApiError && e.code === "draft_conflict") setStale(true);
      setError(e instanceof ApiError ? e.message : "Couldn't save. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const reload = async () => {
    try {
      const r = await api<{ post: PostView }>(`/api/posts/${post.id}`);
      dirtyRef.current = false;
      setBase({ id: r.post.id, stamp: r.post.updatedAt, title: r.post.title ?? "", rows: quickRows(r.post.targets) });
      setTitle(r.post.title ?? "");
      setRows(quickRows(r.post.targets));
      setStale(false);
      setError(null);
      onSaved(r.post);
    } catch {
      setError("Couldn't load the latest copy. Try again.");
    }
  };

  /**
   * One place written again by the AI (R1559 lib/posts/quick-edit.ts regenSource): from words the post already has,
   * or, for a video with none, from watching it (frames read in this browser, like a batch). Never from a bare title.
   */
  const regenerate = async (p: Platform) => {
    const media = post.media;
    const src = regenSource(rows, p, { title, story: post.story, hook: post.hook, video: post.format === "video" && !!media?.id });
    if (!src) return setError(`Write a few words for ${PLATFORM_META[p].name} first, then the AI can rewrite them.`);
    regenAbort.current?.abort();
    const ctrl = new AbortController();
    regenAbort.current = ctrl;
    setWriting(p);
    setError(null);
    try {
      let c: ReturnType<typeof editCopyOf>[Platform];
      if (src.from === "video" && media?.id) {
        const out = await writeVideoCopy(
          { ask: "redo", platforms: [p], duration: media.duration ?? null, longForm: isLongForm(media) },
          {
            frames: (signal) => readFrames(`/api/media/${media.id}/preview`, 4, signal),
            post: (url, body, signal) => api(url, { method: "POST", json: body, signal, upsell: false }),
          },
          ctrl.signal,
        );
        c = out.copy[p];
      } else {
        const text = src.from === "words" ? src.text : "";
        const r = await api<{ items?: AdaptItem[]; clarify?: string }>("/api/ai/adapt", {
          method: "POST",
          json: { text, platforms: [p], fresh: true, noClarify: true, longForm: isLongForm(media), duration: media?.duration ?? null },
          signal: ctrl.signal,
          upsell: false,
        });
        c = editCopyOf(r.items ?? [], [p])[p];
      }
      if (ctrl.signal.aborted) return;
      if (!c) return setError("The AI didn't send anything back. Try again.");
      const f = quickFields(p);
      set(p, { body: c.caption, ...(f.hashtags ? { hashtags: c.hashtags } : {}), ...(f.title && c.title ? { title: c.title } : {}) });
    } catch (e) {
      if (ctrl.signal.aborted) return;
      if (e instanceof ApiError && (e.status === 402 || e.status === 403)) offerUpgrade(e.message, "captions");
      if (e instanceof NoFramesError) return setError(`We couldn't read this video to write about it. Write a few words for ${PLATFORM_META[p].name}, then Regenerate.`);
      setError(src.from === "video" ? genErrorText(e) : e instanceof ApiError ? e.message : "Couldn't reach the AI. Try again.");
    } finally {
      if (regenAbort.current === ctrl) {
        regenAbort.current = null;
        setWriting(null);
      }
    }
  };

  /**
   * R1628: every caption here in one other language (Tenglish, Telugu, English...). It works on the words in the form,
   * typed ones included, and only fills the form: nothing is saved until Save changes.
   */
  const rewriteIn = async (language: string) => {
    const places = rows.filter((r) => r.body.trim()).map((r) => ({ platform: r.platform, text: r.body }));
    if (!places.length) return setError("There is no caption to rewrite yet. Write a few words first, or use Regenerate.");
    regenAbort.current?.abort();
    const ctrl = new AbortController();
    regenAbort.current = ctrl;
    setWriting(null);
    setRewriting(true);
    setError(null);
    const was = rows;
    try {
      const a = await api<RewriteAnswer>("/api/captions/rewrite", { method: "POST", json: { action: "preview", postId: post.id, language, places }, signal: ctrl.signal, upsell: false });
      if (ctrl.signal.aborted) return;
      const out = intoForm(was, a);
      if (out.changed) {
        setRows(out.rows);
        setWordsBefore(was);
      }
      if (out.say) setError(out.say);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      if (e instanceof ApiError && (e.status === 402 || e.status === 403)) offerUpgrade(e.message, "captions");
      setError(e instanceof ApiError ? e.message : "Couldn't reach the AI. Your captions are unchanged. Try again.");
    } finally {
      if (regenAbort.current === ctrl) {
        regenAbort.current = null;
        setRewriting(false);
      }
    }
  };

  return (
    <form
      className="space-y-5"
      aria-label="Quick edit"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div>
        <Label htmlFor="qe-title">Post title</Label>
        <Input id="qe-title" className="mt-2" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Only you see this one" />
      </div>
      <RewriteIn
        busy={rewriting}
        disabled={saving || !!writing}
        onRewrite={(l) => void rewriteIn(l)}
        onUndo={
          wordsBefore
            ? () => {
                setRows(wordsBefore);
                setWordsBefore(null);
              }
            : null
        }
      />
      {rows.map((r) => {
        const f = quickFields(r.platform);
        const name = PLATFORM_META[r.platform].name;
        const c = quickCount(r, limit(r.platform));
        const tOver = titleOver(r);
        const id = `qe-${r.platform}`;
        return (
          <fieldset key={r.platform} className="pm-card space-y-3 p-3 sm:p-4">
            <legend className="sr-only">{name}</legend>
            <div className="flex items-center gap-2">
              <PlatformOrb platform={r.platform} size={24} surface="dark" />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</span>
              <Button type="button" variant="subtle" size="sm" className="min-h-11" onClick={() => void regenerate(r.platform)} disabled={!!writing || rewriting || saving} aria-label={`Write the ${name} words again with AI`}>
                {writing === r.platform ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
                {writing === r.platform ? "Writing" : "Regenerate"}
              </Button>
            </div>
            {f.title && (
              <div>
                <Label htmlFor={`${id}-title`}>{r.platform === "youtube" ? "Video title" : "Title"}</Label>
                <Input id={`${id}-title`} className="mt-1.5" value={r.title} onChange={(e) => set(r.platform, { title: e.target.value })} aria-invalid={tOver > 0 || undefined} />
                {tOver > 0 && <p className="mt-1 text-xs text-[hsl(0_72%_38%)] dark:text-destructive">{tOver} over the {PLATFORM_META[r.platform].titleLimit}-character title limit</p>}
              </div>
            )}
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor={`${id}-body`}>{f.body === "description" ? "Description" : "Caption"}</Label>
                <span id={`${id}-count`} className={cn("text-xs tabular-nums", c.over ? "font-semibold text-[hsl(0_72%_38%)] dark:text-destructive" : "text-muted-foreground")}>
                  {c.n.toLocaleString()} / {c.max.toLocaleString()}
                  {c.over ? ` · ${c.over} over` : ""}
                </span>
              </div>
              <Textarea
                id={`${id}-body`}
                aria-describedby={`${id}-count`}
                aria-invalid={c.over > 0 || undefined}
                className="mt-1.5 min-h-[120px]"
                aria-busy={rewriting || undefined}
                value={r.body}
                maxLength={5000}
                onChange={(e) => set(r.platform, { body: e.target.value })}
              />
            </div>
            {f.hashtags && (
              <div>
                <Label htmlFor={`${id}-tags`}>Hashtags</Label>
                <Input id={`${id}-tags`} className="mt-1.5" value={r.hashtags} maxLength={1000} onChange={(e) => set(r.platform, { hashtags: e.target.value })} placeholder="#travel #weekend" />
              </div>
            )}
          </fieldset>
        );
      })}
      {(issues.length > 0 || error) && (
        <div role="alert" className="space-y-1 rounded-2xl bg-destructive/10 p-3 text-sm ring-1 ring-inset ring-destructive/25">
          {[...issues.map((x) => x.message), ...(error ? [error] : [])].map((m) => (
            <p key={m} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {m}
            </p>
          ))}
          {stale && (
            <Button type="button" variant="subtle" size="sm" className="mt-1 min-h-11" onClick={() => void reload()}>
              <RotateCcw className="h-4 w-4" aria-hidden /> Load the latest copy
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="lime" className="min-h-11" disabled={saving || rewriting || !dirty || issues.length > 0}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
          {saving ? "Saving" : "Save changes"}
        </Button>
        <Button type="button" variant="subtle" className="min-h-11" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Link href={`/create?post=${post.id}`} className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]">
          Full editor <ExternalLink className="h-4 w-4" aria-hidden />
        </Link>
      </div>
    </form>
  );
}
