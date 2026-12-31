"use client";
import { useRef, useState } from "react";
import { Languages, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/client/api";
import { languageName, VERSION_LANGUAGES } from "@/lib/captions/languages";
import { mainLanguage, type CaptionPlan, type MultiMeta } from "@/lib/captions/multilingual-core";
import { planId, rowLanguage, rowPlan, rowPlanChoices } from "@/lib/client/batch-language";
import { rowVersions, type CopyMap } from "@/lib/client/bulk-captions";
import type { Platform } from "@/lib/domain";

const SELECT = "h-11 min-w-0 cursor-pointer rounded-full bg-secondary px-3 text-[13px] font-semibold text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * R1607 (L3): a batch row's spoken language ("Telugu + English", "Not sure") and the creator's override for this row
 * only. A pick writes the row's versions again in one call (free on the row's unused ticket) and is saved to storyMeta.
 */
export function RowLanguage(props: {
  n: number;
  ml: MultiMeta | undefined;
  plan: CaptionPlan;
  story: string;
  seen?: string;
  places: readonly Platform[];
  copy: CopyMap | undefined;
  busy: boolean;
  /** Words the creator changed by hand stay theirs: only the versions change. */
  keepCopy?: boolean;
  onChange: (ml: MultiMeta, copy: CopyMap | undefined) => void;
}) {
  const { n, ml, plan, busy } = props;
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "writing" | "failed">("idle");
  const [why, setWhy] = useState("");
  const ctl = useRef<AbortController | null>(null);
  const s = rowLanguage(ml, plan);
  if (s.state === "pending" || busy || !props.story.trim()) return null;
  const spoken = s.state === "ok" ? s.spoken : "";
  const current = rowPlan(ml, plan);

  /** R1628: words changed by hand are what gets written in the new language, never thrown away for the older ones. */
  const hand = props.keepCopy ? props.places.map((p) => props.copy?.[p]?.caption?.trim() ?? "").find(Boolean) ?? "" : "";
  const apply = async (pick: string, next: CaptionPlan, words = false) => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setState("writing");
    setWhy("");
    try {
      const out = await rowVersions(
        { pick, plan: next, story: (words && hand) || props.story, seen: props.seen, ml, places: props.places, copy: props.copy },
        { post: (url, body, signal) => api(url, { method: "POST", json: body, signal, upsell: false }) },
        c.signal,
      );
      if (c.signal.aborted) return;
      props.onChange(out.ml, props.keepCopy && !words ? props.copy : out.copy);
      setState("idle");
      setOpen(false);
    } catch (e) {
      if (c.signal.aborted) return;
      setState("failed");
      setWhy(e instanceof ApiError ? e.message : "That didn't go through. Try again.");
    } finally {
      if (ctl.current === c) ctl.current = null;
    }
  };
  const pickLanguage = (code: string) => {
    if (!code) return;
    const choices = rowPlanChoices(mainLanguage(null, code));
    const keep = choices.find((x) => planId(x.plan) === planId(current));
    void apply(code, (keep ?? choices[0]!).plan);
  };
  const pickPlan = (id: string) => {
    const x = rowPlanChoices(spoken).find((c) => c.id === id);
    if (x) void apply(ml?.pick || spoken, x.plan, true);
  };

  const writing = state === "writing";
  const lost = s.state === "ok" && state === "idle" ? s.missing : [];
  const asking = s.state === "ask";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid={`row-language-${n}`}>
      <Languages className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
      {asking ? (
        <span className="font-medium text-foreground">{s.why}: pick the language</span>
      ) : (
        <span className="text-muted-foreground">
          {ml?.pick ? "Language: " : "Detected: "}
          <span className="font-medium text-foreground">{s.label}</span>
        </span>
      )}
      {(asking || open) && (
        <select aria-label={`Spoken language for video ${n}`} value={ml?.pick || (asking ? "" : spoken)} disabled={writing} onChange={(e) => pickLanguage(e.target.value)} className={SELECT}>
          {(asking || !spoken) && <option value="">Pick a language</option>}
          {VERSION_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      )}
      {open && !asking && spoken && (
        <select aria-label={`Captions to write for video ${n}`} value={planId(current)} disabled={writing} onChange={(e) => pickPlan(e.target.value)} className={SELECT}>
          {!rowPlanChoices(spoken).some((c) => c.id === planId(current)) && <option value={planId(current)}>{s.state === "ok" ? s.label : languageName(spoken)}</option>}
          {rowPlanChoices(spoken).map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      )}
      {!asking && (
        <Button type="button" variant="ghost" size="sm" className="min-h-11 rounded-full px-3" aria-expanded={open} aria-label={`${open ? "Done changing" : "Change"} the language for video ${n}`} onClick={() => setOpen((o) => !o)} disabled={writing}>
          {open ? "Done" : "Change"}
        </Button>
      )}
      {writing && (
        <span role="status" className="inline-flex items-center gap-1 text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Writing
        </span>
      )}
      {lost.length > 0 && (
        <span role="status" className="inline-flex flex-wrap items-center gap-1 text-warning-ink">
          {lost.map((l) => languageName(l)).join(" + ")} not written yet
          <Button type="button" variant="ghost" size="sm" className="min-h-11 rounded-full px-3" aria-label={`Write ${lost.map((l) => languageName(l)).join(" and ")} for video ${n}`} onClick={() => void apply(ml?.pick || spoken, current)}>
            Write it now
          </Button>
        </span>
      )}
      {state === "failed" && (
        <span role="alert" className="text-destructive">
          {why}
        </span>
      )}
    </div>
  );
}
