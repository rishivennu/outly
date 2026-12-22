"use client";
import { useId, useRef, useState } from "react";
import { Hash, Loader2, PenLine, Scissors, Sparkles, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Counter, Input, Label, Textarea } from "@/components/ui/field";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { bodyCount, mediaCaptionLimit, type Draft } from "@/lib/client/checks";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import type { Issue } from "@/lib/client/validation-core";
import { cn } from "@/lib/utils";

/** The asks a caption fix offers. Each comes back as a suggestion to use or skip, never written straight in. */
export type CaptionFixAsk = "write" | "rewrite" | "shorter" | "hashtags";

/**
 * R1571: one platform's caption, fixed right in the popup: the thumbnail, the platform, the caption with its live count
 * against the platform's own limit, and what is wrong in words under the field it is about. Pip can write it, write
 * it again, shorten it or suggest hashtags; the answer is shown beside yours and only "Use this" puts it in. Nothing
 * is cut or dropped by itself: a caption over the limit stays as typed until it is changed.
 */
export function InlineCaptionEditor({ platform: p, draft: d, poster, handle, issues, onChange, onAsk, online = true, autoFocus }: {
  platform: Platform;
  draft: Draft;
  poster?: string | null;
  handle?: string | null;
  /** The live issues for this platform (the checks run again on every change). */
  issues: readonly Issue[];
  onChange: (patch: Partial<Draft>) => void;
  /** Asks Pip; resolves to the words it suggests, or null when it has nothing better. Throws with a reason. */
  onAsk?: (ask: CaptionFixAsk, current: Draft) => Promise<Partial<Draft> | null>;
  online?: boolean;
  autoFocus?: boolean;
}) {
  const meta = PLATFORM_META[p];
  const id = useId();
  const body = useRef<HTMLTextAreaElement>(null);
  const [asking, setAsking] = useState<CaptionFixAsk | null>(null);
  const [offer, setOffer] = useState<{ ask: CaptionFixAsk; patch: Partial<Draft> } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const key: "caption" | "description" = p === "youtube" ? "description" : "caption";
  const of = (f: string) => issues.filter((i) => i.field === f && i.severity !== "pending");
  const titleNeeded = p === "youtube" || of("title").length > 0;
  const tagsShown = meta.hashtagStyle !== "none" && (of("hashtags").length > 0 || !!d.hashtags.trim());
  const empty = !d[key].trim();
  const long = issues.some((i) => i.kind === "caption_long");
  const ask = async (a: CaptionFixAsk) => {
    if (!onAsk || asking) return;
    setAsking(a);
    setNote(null);
    try {
      const patch = await onAsk(a, d);
      if (patch && Object.keys(patch).length) setOffer({ ask: a, patch });
      else setNote("Pip didn't find a better version. Yours is unchanged.");
    } catch (e) {
      setNote(e instanceof Error && e.message ? e.message : "Pip couldn't do that just now. Yours is unchanged.");
    } finally {
      setAsking(null);
    }
  };
  const lines = (f: string) =>
    of(f).map((i) => (
      <p key={i.id} id={`${id}-${f}-${i.kind}`} className={cn("mt-1.5 text-xs leading-snug", i.severity === "blocking" ? "text-[hsl(0_72%_38%)] dark:text-destructive" : "text-warning-ink")}>
        {i.severity === "blocking" ? "Fix: " : "Note: "}
        {i.message}
      </p>
    ));
  const describe = (f: string) => of(f).map((i) => `${id}-${f}-${i.kind}`).join(" ") || undefined;
  const askBtn = (a: CaptionFixAsk, Icon: typeof Sparkles, children: React.ReactNode) => (
    <Button key={a} variant="subtle" size="sm" className="min-h-11" onClick={() => void ask(a)} disabled={!online || !!asking || !onAsk} aria-busy={asking === a || undefined}>
      {asking === a ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Icon className="h-4 w-4" aria-hidden="true" />}
      {children}
    </Button>
  );

  return (
    <div className="grid grid-cols-1 gap-3" data-caption-fix={p}>
      <div className="flex items-center gap-3">
        {poster ? <img src={poster} alt="" className="h-14 w-10 shrink-0 rounded-lg object-cover hairline" /> : <span className="h-14 w-10 shrink-0 rounded-lg bg-secondary hairline" aria-hidden="true" />}
        <PlatformOrb platform={p} size={28} />
        <p className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold">{meta.name}</span>
          {handle && <span className="text-muted-foreground"> · {handle}</span>}
        </p>
      </div>

      {titleNeeded && (
        <div>
          <Label htmlFor={`${id}-title`}>
            Title {meta.titleLimit ? <Counter value={d.title.length} max={meta.titleLimit} /> : null}
          </Label>
          <Input id={`${id}-title`} value={d.title} onChange={(e) => onChange({ title: e.target.value })} aria-invalid={of("title").some((i) => i.severity === "blocking") || undefined} aria-describedby={describe("title")} placeholder={p === "youtube" ? "A title people would search for" : "Title"} />
          {lines("title")}
        </div>
      )}

      <div>
        <Label htmlFor={`${id}-body`}>
          {p === "youtube" ? "Description" : "Caption"} <Counter value={bodyCount(p, d)} max={mediaCaptionLimit(p)} />
        </Label>
        <Textarea ref={body} id={`${id}-body`} rows={p === "x" ? 4 : 6} value={d[key]} autoFocus={autoFocus} onChange={(e) => onChange({ [key]: e.target.value })} aria-invalid={of("body").some((i) => i.severity === "blocking") || undefined} aria-describedby={describe("body")} placeholder={`Write the ${meta.name} ${p === "youtube" ? "description" : "caption"}`} />
        {lines("body")}
      </div>

      {tagsShown && (
        <div>
          <Label htmlFor={`${id}-tags`}>Hashtags</Label>
          <Input id={`${id}-tags`} value={d.hashtags} onChange={(e) => onChange({ hashtags: e.target.value })} aria-invalid={of("hashtags").some((i) => i.severity === "blocking") || undefined} aria-describedby={describe("hashtags")} placeholder="#one #two" />
          {lines("hashtags")}
        </div>
      )}
      {["firstComment", "thread", "options"].flatMap((f) => lines(f))}

      {offer && (
        <div className="rounded-2xl bg-[hsl(var(--lime)/0.08)] p-3 ring-1 ring-inset ring-[hsl(var(--lime)/0.35)]" role="group" aria-label="Pip's suggestion">
          <p className="text-xs font-semibold text-muted-foreground">Pip suggests</p>
          {offer.patch.title !== undefined && offer.patch.title !== d.title && <p className="mt-1 text-sm font-semibold [overflow-wrap:anywhere]">{offer.patch.title}</p>}
          {offer.patch[key] !== undefined && <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{offer.patch[key]}</p>}
          {offer.patch.hashtags !== undefined && offer.patch.hashtags !== d.hashtags && <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{offer.patch.hashtags}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="primary" size="sm" className="min-h-11" onClick={() => (onChange(offer.patch), setOffer(null))}>
              <Wand2 className="h-4 w-4" aria-hidden="true" /> Use this
            </Button>
            <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setOffer(null)}>
              Keep mine
            </Button>
          </div>
        </div>
      )}
      {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}

      <div className="flex flex-wrap gap-2">
        {empty ? askBtn("write", Sparkles, "Write it with Pip") : askBtn("rewrite", Sparkles, "Write again")}
        {long && askBtn("shorter", Scissors, "Shorten")}
        {meta.hashtagStyle !== "none" && askBtn("hashtags", Hash, "Suggest hashtags")}
        <Button variant="ghost" size="sm" className="min-h-11" onClick={() => body.current?.focus()}>
          <PenLine className="h-4 w-4" aria-hidden="true" /> Edit it myself
        </Button>
      </div>
    </div>
  );
}
