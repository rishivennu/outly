"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import * as Popover from "@radix-ui/react-popover";
import { ArrowUpRight, MessageSquareText, MoreHorizontal, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CATEGORY_LABEL, LIVE_CATEGORIES, LIVE_PRIORITIES } from "@/lib/support/live-core";
import { cn } from "@/lib/utils";

/**
 * R1380: everything about a chat that is not the conversation itself, behind one small button in its header:
 * priority, category, who has it, handing it back to Pip, the customer in Users and the templates. Each control
 * calls the same server action it did when it sat in the header; this only moves where it lives.
 */
type Agent = { id: string; name: string; me?: boolean; online: boolean; away?: boolean };
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const row = cn("flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 text-left text-[13px] font-medium transition-colors duration-hover hover:bg-secondary/70 disabled:cursor-not-allowed disabled:opacity-50", ring);
const label = "px-3 pb-1 pt-2 text-[11px] font-semibold text-muted-foreground";
const select = cn("min-h-11 w-full rounded-2xl border border-border/60 bg-background px-3 text-[13px] disabled:opacity-50", ring);
const PRIORITY_LABEL: Record<string, string> = { normal: "Normal", high: "High", urgent: "Urgent" };

export function ChatMenu(p: {
  priority: string;
  category: string;
  busy: boolean;
  onPriority: (v: string) => void;
  onCategory: (v: string) => void;
  transfer: { label: string; agents: Agent[]; onPick: (id: string) => void } | null;
  onReturn: (() => void) | null;
  onManage: () => void;
  /** R1381: reads this chat again in full, and the queue, when something hasn't shown up. */
  onRefresh: () => void;
  usersHref: string | null;
  openCurrent: (() => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const done = (f: () => void) => () => {
    setOpen(false);
    f();
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button type="button" size="icon" variant="ghost" aria-label="More actions" className={cn("shrink-0", ring)}>
          <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={content}
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Conversation options"
          data-lenis-prevent
          className="admin-layer la-pop la-scroll z-[var(--admin-z-popover)] max-h-[var(--radix-popover-content-available-height)] w-[min(92vw,19rem)] overflow-y-auto overscroll-contain rounded-[22px] border border-border/60 bg-card p-1.5 shadow-xl outline-none"
        >
          <p className={label} id="la-menu-prio">
            Priority
          </p>
          <div className="mx-1.5 grid grid-cols-3 gap-1 rounded-full bg-secondary/60 p-1" role="group" aria-labelledby="la-menu-prio">
            {LIVE_PRIORITIES.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={p.priority === k}
                disabled={p.busy}
                onClick={() => p.priority !== k && p.onPriority(k)}
                className={cn("min-h-11 rounded-full text-[12.5px] font-medium transition-colors duration-hover disabled:opacity-50", p.priority === k ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground", ring)}
              >
                {PRIORITY_LABEL[k]}
              </button>
            ))}
          </div>
          <label className="block">
            <span className={cn(label, "block")}>Category</span>
            <span className="block px-1.5">
              <select value={p.category} disabled={p.busy} onChange={(e) => p.onCategory(e.target.value)} className={select}>
                {LIVE_CATEGORIES.map((k) => (
                  <option key={k} value={k}>
                    {CATEGORY_LABEL[k]}
                  </option>
                ))}
              </select>
            </span>
          </label>
          {p.transfer && (
            <label className="block">
              <span className={cn(label, "block")}>{p.transfer.label}</span>
              <span className="block px-1.5">
                <select
                  value=""
                  disabled={p.busy}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    setOpen(false);
                    p.transfer?.onPick(v);
                  }}
                  className={select}
                >
                  <option value="">Pick a teammate</option>
                  {p.transfer.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.me ? `${a.name} (me)` : a.name}
                      {a.online ? "" : a.away ? ", away" : ", offline"}
                    </option>
                  ))}
                </select>
              </span>
            </label>
          )}
          <div className="my-1.5 h-px bg-border/60" role="separator" />
          <button type="button" onClick={done(p.onRefresh)} className={row}>
            <RefreshCw className="h-4 w-4 text-muted-foreground" aria-hidden />
            Refresh this chat
          </button>
          {p.openCurrent && (
            <button type="button" onClick={done(p.openCurrent)} className={row}>
              <ArrowUpRight className="h-4 w-4 text-muted-foreground" aria-hidden />
              Open the current chat
            </button>
          )}
          {p.onReturn && (
            <button type="button" disabled={p.busy} onClick={done(p.onReturn)} className={row}>
              <RotateCcw className="h-4 w-4 text-muted-foreground" aria-hidden />
              Return to Pip
            </button>
          )}
          <button type="button" onClick={done(p.onManage)} className={row}>
            <MessageSquareText className="h-4 w-4 text-muted-foreground" aria-hidden />
            Manage quick replies
          </button>
          {p.usersHref && (
            <Link href={p.usersHref} onClick={() => setOpen(false)} className={row}>
              <ArrowUpRight className="h-4 w-4 text-muted-foreground" aria-hidden />
              Open in Users
            </Link>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
