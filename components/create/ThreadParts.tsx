"use client";
import { useId, useRef } from "react";
import { ArrowDown, ArrowUp, ListPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Counter, Label, Textarea } from "@/components/ui/field";
import { platformLength, type Platform } from "@/lib/domain";
import { threadIssues, threadRoom, THREAD_PART_LIMIT, THREAD_PARTS_MAX } from "@/lib/thread-parts";

/**
 * R1446: more of a Threads thread, after the post (part 1) and its first reply (part 2). Each part is its own box
 * with a counter as Threads counts (emoji as more than one), moved with buttons, never only by dragging.
 */
export function ThreadParts({ platform, parts, firstReply, onChange }: { platform: Platform; parts: string[]; firstReply: string; onChange: (parts: string[]) => void }) {
  const id = useId();
  const boxes = useRef<(HTMLTextAreaElement | null)[]>([]);
  const addRef = useRef<HTMLButtonElement>(null);
  const hasReply = !!firstReply.trim();
  const first = hasReply ? 3 : 2;
  const room = threadRoom(firstReply);
  const issues = threadIssues(platform, parts.map((x) => x.trim()), first);
  const focus = (i: number) => requestAnimationFrame(() => boxes.current[i]?.focus());
  const set = (i: number, v: string) => onChange(parts.map((x, j) => (j === i ? v : x)));
  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= parts.length) return;
    const next = parts.slice();
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
    focus(j);
  };
  const remove = (i: number) => {
    onChange(parts.filter((_, j) => j !== i));
    // The last part gone: focus goes to "Add a post to the thread", not lost on the page.
    if (parts.length === 1) requestAnimationFrame(() => addRef.current?.focus());
    else focus(Math.max(0, i - 1));
  };
  const add = () => {
    if (parts.length >= room) return;
    onChange([...parts, ""]);
    focus(parts.length);
  };

  return (
    <div className="space-y-3" role="group" aria-labelledby={`${id}-h`}>
      <div>
        <p id={`${id}-h`} className="text-[13px] font-medium text-muted-foreground">Thread (optional)</p>
        <p id={`${id}-n`} className="mt-1 text-[13px] text-muted-foreground">
          Part 1 is the post{hasReply ? ", part 2 the first reply" : ""}. Each part goes up as a reply to the one before it, a few seconds after the post is live. Up to {THREAD_PARTS_MAX} parts.
        </p>
      </div>
      {parts.map((text, i) => {
        const n = i + first;
        const bad = issues.find((x) => x.index === i);
        return (
          <div key={i}>
            <Label htmlFor={`${id}-p${i}`}>
              Part {n} <Counter value={platformLength(platform, text.trim())} max={THREAD_PART_LIMIT} />
            </Label>
            <Textarea
              id={`${id}-p${i}`}
              ref={(el) => {
                boxes.current[i] = el;
              }}
              rows={2}
              value={text}
              onChange={(e) => set(i, e.target.value)}
              aria-invalid={bad ? true : undefined}
              aria-describedby={bad ? `${id}-e${i}` : `${id}-n`}
            />
            {bad && (
              <p id={`${id}-e${i}`} className="mt-1 text-[13px] text-destructive">
                {bad.message}
              </p>
            )}
            <div className="mt-1 flex flex-wrap gap-1">
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move part ${n} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move part ${n} down`} disabled={i === parts.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove part ${n}`} onClick={() => remove(i)}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        );
      })}
      {parts.length < room && (
        <Button ref={addRef} type="button" variant="ghost" size="md" className="-ml-2" onClick={add}>
          <ListPlus className="h-4 w-4" aria-hidden="true" /> Add a post to the thread
        </Button>
      )}
    </div>
  );
}
