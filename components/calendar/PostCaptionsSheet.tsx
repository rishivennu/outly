"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { api } from "@/lib/client/api";
import { languageName, VERSION_LANGUAGES } from "@/lib/captions/languages";
import { PLAN_LABEL, PLAN_MODES, planNeedsLanguage, planWith, type PlanMode } from "@/lib/captions/multilingual-core";
import { PLATFORM_META } from "@/lib/domain";
import { lastLanguage, rememberLanguage } from "@/components/shared/RewriteIn";
import type { RewriteAnswer } from "@/lib/captions/rewrite-post";
import { PLACE_STATUS, rewriteSave, rewriteSheet, sheetBody, sheetError, toChange, type ApplyMode, type SheetAnswer, type SheetLanguages } from "@/lib/client/post-captions";
import { cn } from "@/lib/utils";

const SELECT = "h-11 w-full cursor-pointer rounded-full bg-secondary px-3 text-sm font-semibold text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const SEG = "inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-3 text-[13px] font-semibold transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * R1607: Captions on a calendar card (a draft or a scheduled post). Pick the languages or keep the ones detected, preview
 * each place's words (one AI request, kept on the post), then apply: fill only the places still holding Outlly's words,
 * or replace them all. Applying after the preview is not charged again. Time, media and places never change.
 */
export function PostCaptionsSheet({ post, onClose, onApplied }: { post: { id: string; title?: string | null } | null; onClose: () => void; onApplied: (n: number, stale: number) => void }) {
  const [langs, setLangs] = useState<"keep" | PlanMode>("keep");
  const [custom, setCustom] = useState("en");
  const [pick, setPick] = useState("");
  const [mode, setMode] = useState<ApplyMode>("fill");
  const [busy, setBusy] = useState<"" | "preview" | "apply" | "merge">("");
  const [answer, setAnswer] = useState<SheetAnswer | null>(null);
  const [error, setError] = useState("");
  const ctl = useRef<AbortController | null>(null);

  useEffect(() => {
    ctl.current?.abort();
    setLangs("keep");
    setPick("");
    setMode("fill");
    setBusy("");
    setAnswer(null);
    setError("");
  }, [post?.id]);

  if (!post) return null;
  const languages: SheetLanguages = langs === "keep" ? { kind: "keep" } : { kind: "plan", plan: planWith(langs, custom) };

  const ask = async (step: "preview" | "apply" | "merge") => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setBusy(step);
    setError("");
    try {
      // R1628: one language = the captions there, said in it. A post with no words yet is written from its video instead.
      if (langs === "only" && step !== "merge") {
        rememberLanguage(custom);
        const rows = answer?.status === "ok" ? answer.rows : [];
        if (step === "apply" && answer?.status === "ok" && answer.rewrite) {
          const done = await api<{ applied: string[]; conflict: string[] }>("/api/captions/rewrite", { method: "POST", json: { action: "apply", postId: post.id, language: custom, items: rewriteSave(rows) }, signal: c.signal, upsell: false });
          if (c.signal.aborted) return;
          onApplied(done.applied.length, done.conflict.length);
          return onClose();
        }
        if (step === "preview") {
          const a = await api<RewriteAnswer>("/api/captions/rewrite", { method: "POST", json: { action: "preview", postId: post.id, language: custom }, signal: c.signal, upsell: false });
          if (c.signal.aborted) return;
          if (a.status === "ok") return setAnswer(rewriteSheet(a));
        }
      }
      const r = await api<SheetAnswer>("/api/captions/post", { method: "POST", json: sheetBody({ postId: post.id, languages, pick, apply: step === "apply", mode, merge: step === "merge" }), signal: c.signal, upsell: false });
      if (c.signal.aborted) return;
      setAnswer(r);
      if (step === "apply" && r.status === "ok") {
        onApplied(r.applied, r.rows.filter((x) => x.status === "conflict").length);
        onClose();
      }
      if (step === "merge" && r.status === "ok" && r.mergeFailed) setError("Couldn't combine them with AI, so places set to Both show the versions one after the other.");
    } catch (e) {
      if (!c.signal.aborted) setError(sheetError(e));
    } finally {
      if (ctl.current === c) {
        ctl.current = null;
        setBusy("");
      }
    }
  };
  /** A change of languages or mode makes the preview out of date. */
  const changed = () => setAnswer((a) => (a?.status === "ok" ? null : a));

  const ok = answer?.status === "ok" ? answer : null;
  const n = ok ? toChange(ok.rows) : 0;
  return (
    <Sheet open={!!post} onOpenChange={(o) => !o && !busy && onClose()} title="Captions" description={post.title?.trim() ? post.title : undefined}>
      <div className="space-y-5">
        <div className="space-y-2">
          <label htmlFor="pc-langs" className="text-sm font-semibold">
            Languages
          </label>
          <select id="pc-langs" className={SELECT} value={langs} disabled={!!busy} onChange={(e) => {
              const to = e.target.value as "keep" | PlanMode;
              setLangs(to);
              // One language is a rewrite of what is there, so it starts from the language used last and replaces.
              if (to === "only") {
                setCustom(lastLanguage() || custom);
                setMode("replace");
              }
              changed();
            }}>
            <option value="keep">Keep the detected languages</option>
            {PLAN_MODES.map((m) => (
              <option key={m} value={m}>
                {PLAN_LABEL[m]}
              </option>
            ))}
          </select>
          {langs !== "keep" && planNeedsLanguage(langs) && (
            <select aria-label={langs === "only" ? "Language" : "Second language"} className={SELECT} value={custom} disabled={!!busy} onChange={(e) => (setCustom(e.target.value), changed())}>
              {VERSION_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          )}
          {answer?.status === "needs_language" && (
            <>
              <label htmlFor="pc-pick" className="block text-sm font-medium">
                We're not sure what language this is. Pick it:
              </label>
              <select id="pc-pick" className={SELECT} value={pick} disabled={!!busy} onChange={(e) => setPick(e.target.value)}>
                <option value="">Pick a language</option>
                {VERSION_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.name}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        <div role="group" aria-label="Apply to" hidden={langs === "only"} className="flex gap-1 rounded-full bg-secondary p-1 hairline">
          {(["fill", "replace"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} disabled={!!busy} onClick={() => (setMode(m), changed())} className={cn(SEG, mode === m ? "bg-card text-foreground shadow-[0_1px_3px_hsl(var(--foreground)/0.1)]" : "text-muted-foreground")}>
              {m === "fill" ? "Fill missing" : "Replace all"}
            </button>
          ))}
        </div>

        {answer?.status === "no_source" && <p className="text-sm">This post has no caption or video words to write from yet. Add a caption first.</p>}

        {ok && (
          <section aria-label="Preview" className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {ok.languages.map((l) => languageName(l)).join(" + ")}
              {ok.charged ? " · 1 AI request used" : ""}
            </p>
            <ul className="max-h-[45vh] space-y-2 overflow-y-auto">
              {ok.rows.map((r) => (
                <li key={r.targetId} className="rounded-2xl bg-secondary/50 p-3 hairline">
                  <p className="flex items-center justify-between gap-2 text-sm font-semibold">
                    <span>{PLATFORM_META[r.platform].name}</span>
                    <span className="text-xs font-medium text-muted-foreground">{PLACE_STATUS[r.status]}</span>
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm">{r.status === "write" || r.status === "applied" ? r.after : r.before}</p>
                  {r.hashtags && (r.status === "write" || r.status === "applied") && <p className="mt-1 text-xs text-muted-foreground">{r.hashtags}</p>}
                  {r.why && <p className="mt-1 text-xs text-muted-foreground">{r.why}</p>}
                </li>
              ))}
            </ul>
            {ok.languages.length > 1 && !ok.merged && (
              <Button type="button" variant="outline" size="sm" className="min-h-11 rounded-full px-3.5" disabled={!!busy} onClick={() => void ask("merge")}>
                {busy === "merge" ? "Combining..." : "Combine with AI"}
              </Button>
            )}
          </section>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" className="min-h-11" disabled={!!busy} onClick={onClose}>
            Cancel
          </Button>
          {!ok ? (
            <Button type="button" variant="primary" className="min-h-11" disabled={!!busy || (answer?.status === "needs_language" && !pick)} onClick={() => void ask("preview")}>
              {busy === "preview" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
              Preview
            </Button>
          ) : (
            <Button type="button" variant="primary" className="min-h-11" disabled={!!busy || !n} onClick={() => void ask("apply")}>
              {busy === "apply" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
              {n ? `Apply to ${n} ${n === 1 ? "place" : "places"}` : "Nothing to change"}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
