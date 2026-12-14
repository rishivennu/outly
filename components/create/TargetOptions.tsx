"use client";
import { useId } from "react";
import { SwitchRow } from "@/components/settings/notifications/parts";
import { Counter, Input, Label } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { cleanTopic, compactOptions, hasOptions, optionProblems, readOptions, topicLength, topicProblem, TOPIC_MAX, VISIBILITY_CHOICES, type OptionPlatform } from "@/lib/target-options";

type Props = {
  platform: string;
  options: Record<string, unknown> | null | undefined;
  onChange: (next: Record<string, unknown>) => void;
  /** A text post: Threads can show a link card. */
  text?: boolean;
  /** R1484: inside a group that already has its own heading and frame (the Everywhere editor): no second frame or legend. */
  bare?: boolean;
};

const FRAME = "min-w-0 space-y-4 rounded-2xl p-4 hairline";
const BARE = "min-w-0 space-y-4";
const LEGEND = "px-1 text-[13px] font-medium text-muted-foreground";

/** Moves focus to the first option field that can't go as it is. False when there is none on screen. */
export function focusOptionProblem(platform: string) {
  const el = document.querySelector<HTMLElement>(`[data-options="${platform}"] [aria-invalid="true"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  el.focus({ preventScroll: true });
  return true;
}

/** R1438: what the platform itself asks at upload, per destination. Only YouTube and Threads have any. */
export function TargetOptions({ platform, options, onChange, text = false, bare = false }: Props) {
  const id = useId();
  if (!hasOptions(platform)) return null;
  const p = platform as OptionPlatform;
  // Only the choices that differ from the defaults are kept, the same shape the server stores.
  const set = (patch: Record<string, unknown>) => onChange(compactOptions(p, { ...readOptions(p, options), ...patch }) ?? {});
  if (p === "youtube") {
    const o = readOptions("youtube", options);
    return (
      <fieldset data-options="youtube" className={bare ? BARE : FRAME}>
        <legend className={bare ? "sr-only" : LEGEND}>YouTube settings</legend>
        <div role="radiogroup" aria-labelledby={`${id}-vis`} className="space-y-2">
          <p id={`${id}-vis`} className="text-[13px] font-medium text-muted-foreground">Who can watch</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {VISIBILITY_CHOICES.map((c) => (
              <label
                key={c.value}
                className={cn(
                  "flex min-h-11 cursor-pointer flex-col justify-center rounded-2xl px-3 py-2 text-sm hairline transition-colors motion-reduce:transition-none has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-foreground",
                  o.visibility === c.value ? "bg-secondary text-foreground shadow-[0_0_0_1px_hsl(var(--foreground)/0.5)]" : "bg-secondary/40 text-muted-foreground",
                )}
              >
                <input type="radio" name={`${id}-vis`} value={c.value} checked={o.visibility === c.value} onChange={() => set({ visibility: c.value })} className="sr-only" />
                <span className="font-medium text-foreground">{c.label}</span>
                <span className="text-[13px]">{c.help}</span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <SwitchRow id={`${id}-kids`} label="Made for kids" hint="Turn on if it is made for children. YouTube then turns off comments and personalised ads." on={o.madeForKids} onChange={(v) => set({ madeForKids: v })} />
          <SwitchRow id={`${id}-notify`} label="Tell subscribers" hint="Off posts it quietly, with no alert to your subscribers." on={o.notifySubscribers} onChange={(v) => set({ notifySubscribers: v })} />
        </div>
      </fieldset>
    );
  }
  const o = readOptions("threads", options);
  return <ThreadsFields id={id} topic={o.topicTag ?? ""} options={options} text={text} bare={bare} onChange={onChange} />;
}

/** The typed words are kept as typed while they can't be used, so the creator sees what to change. */
function ThreadsFields({ id, topic, options, text, bare, onChange }: { id: string; topic: string; options: Props["options"]; text: boolean; bare: boolean; onChange: Props["onChange"] }) {
  const typed = typeof options?.topicTag === "string" ? (options.topicTag as string) : topic;
  const why = topicProblem(typed);
  const link = typeof options?.linkAttachment === "string" ? (options.linkAttachment as string) : "";
  const linkBad = optionProblems("threads", { linkAttachment: link }).length > 0;
  // Kept raw in the draft while typing; the server stores the clean value (and refuses a bad one).
  const put = (patch: Record<string, unknown>) => {
    const next = { ...(options ?? {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === "" || next[k] == null) delete next[k];
    onChange(next);
  };
  return (
    <fieldset data-options="threads" className={bare ? BARE : FRAME}>
      <legend className={bare ? "sr-only" : LEGEND}>Threads settings</legend>
      <div>
        <Label htmlFor={`${id}-topic`}>
          Topic (optional) <Counter value={topicLength(cleanTopic(typed))} max={TOPIC_MAX} />
        </Label>
        <Input id={`${id}-topic`} value={typed} onChange={(e) => put({ topicTag: e.target.value })} placeholder="design" aria-invalid={!!why || undefined} aria-describedby={`${id}-topic-h`} autoComplete="off" />
        <p id={`${id}-topic-h`} className={cn("mt-1.5 text-[13px]", why ? "text-destructive" : "text-muted-foreground")} role={why ? "alert" : undefined}>
          {why ?? "One topic people can tap to find more posts like it."}
        </p>
      </div>
      {text && (
        <div>
          <Label htmlFor={`${id}-link`}>Link card (optional)</Label>
          <Input id={`${id}-link`} type="url" inputMode="url" value={link} onChange={(e) => put({ linkAttachment: e.target.value })} placeholder="https://" aria-invalid={linkBad || undefined} aria-describedby={`${id}-link-h`} autoComplete="off" />
          <p id={`${id}-link-h`} className={cn("mt-1.5 text-[13px]", linkBad ? "text-destructive" : "text-muted-foreground")} role={linkBad ? "alert" : undefined}>
            {linkBad ? "Use a full link that starts with https://" : "Shows this link as a preview card under the post."}
          </p>
        </div>
      )}
    </fieldset>
  );
}
