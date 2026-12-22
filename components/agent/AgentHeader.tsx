"use client";
import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, OctagonX, PanelLeft, PanelRight, Play, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { cn } from "@/lib/utils";
import { agentApi, errText, When } from "./bits";
import { TONE_DOT, type AgentStatus } from "./agent-core";
import type { Automation, Availability } from "./chat-core";

export const HEAD_BTN = "relative grid h-9 w-9 touch:h-11 touch:w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[expanded=true]:text-foreground";

const AUTO_SHORT: Record<Automation["state"], string> = { on: "On", paused: "Paused", off: "Off" };

type Toggle = { open: boolean; onToggle: () => void; controls?: string };

/**
 * R1554: the title, one compact status control and the emergency stop.
 * R1572: one slim row. The agent's availability (it can talk, read and prepare changes) is shown apart from
 * automation (whether approved changes and replies run): pausing automation never takes the chat away. The row holds
 * the chat list and activity toggles, the permission indicator, Settings, and the automation control, whose popover
 * has Pause (every team member may press it) or Activate (owners and managers).
 */
export function AgentHeader({ status, avail, auto, stoppedAt, canDecide, onChanged, onSettings, title = null, history = null, activity = null, permission = null }: { status: AgentStatus; avail?: Availability; auto?: Automation; stoppedAt: string | null; canDecide: boolean; onChanged: () => void; onSettings: (() => void) | null; title?: string | null; history?: Toggle | null; activity?: (Toggle & { count: number }) | null; permission?: React.ReactNode }) {
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const [unschedule, setUnschedule] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(false);
  const [open, setOpen] = useState(false);
  const stopped = !!stoppedAt;
  const shownAvail = avail ?? { label: status.label, tone: status.tone };

  const stop = async () => {
    setBusy(true);
    try {
      await agentApi("/api/agent/emergency-stop", { method: "POST", json: { unscheduleAgentPosts: unschedule } });
      toast("Automation is paused. You can still chat; nothing runs until it is activated.", "ok");
      setAsk(false);
      setOpen(false);
      onChanged();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const reactivate = async () => {
    setWaking(true);
    try {
      await agentApi("/api/agent/reactivate", { method: "POST" });
      toast("Automation is on again. Paused tasks stay paused until you resume them.", "ok");
      setOpen(false);
      onChanged();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setWaking(false);
    }
  };

  return (
    <>
      <header className="flex min-h-14 shrink-0 items-center gap-1.5 py-2 sm:gap-2">
        {history && (
          <button type="button" className={HEAD_BTN} aria-label={history.open ? "Hide chats" : "Show chats"} aria-expanded={history.open} aria-controls={history.controls} onClick={history.onToggle} data-agent-history-toggle>
            <PanelLeft className="h-5 w-5" aria-hidden />
          </button>
        )}
        <h1 className="shrink-0 text-[17px] font-semibold tracking-tight">Agent</h1>
        <span aria-live="polite" className="shrink-0" data-agent-availability>
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
            <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", TONE_DOT[shownAvail.tone])} />
            <span className="max-sm:sr-only">{shownAvail.label}</span>
          </span>
        </span>
        {title && (
          <p className="hidden min-w-0 truncate text-[13px] text-muted-foreground md:block" title={title}>
            <span aria-hidden className="px-1.5">/</span>
            {title}
          </p>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
          {permission}
          <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                data-agent-automation
                className="inline-flex min-h-9 touch:min-h-11 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-foreground transition-colors duration-menu hairline [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", TONE_DOT[auto?.tone ?? status.tone])} />
                <span className="hidden sm:inline">{auto?.label ?? status.label}</span>
                <span className="sm:hidden">{auto ? AUTO_SHORT[auto.state] : status.label}</span>
                <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
                <span className="sr-only">Automation status and controls</span>
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="bottom"
                align="end"
                sideOffset={8}
                collisionPadding={12}
                aria-label="Automation"
                className="glass hairline z-[65] max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-[20px] p-4 text-sm shadow-[0_18px_40px_-20px_rgb(0_0_0/.5)] outline-none"
                data-lenis-prevent
                onCloseAutoFocus={(e) => ask && e.preventDefault()}
              >
                <p className="font-semibold">{auto?.label ?? status.label}</p>
                <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{auto?.line ?? status.line}</p>
                {stopped && <p className="mt-1 text-[12px] text-muted-foreground">Paused <When at={stoppedAt} />.</p>}
                {!stopped && <p className="mt-3 text-[12px] text-muted-foreground">Pausing stops every task for the whole workspace: running tasks pause, waiting steps are cancelled and pending reply approvals expire. Posts already published stay up. The chat keeps working.</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  {stopped ? (
                    canDecide ? (
                      <Button variant="lime" size="sm" onClick={reactivate} disabled={waking} data-agent-activate>
                        <Play className="h-4 w-4" aria-hidden />
                        {waking ? "Working…" : "Activate"}
                      </Button>
                    ) : (
                      <p className="text-[13px] text-muted-foreground">Only the owner or a manager can activate it.</p>
                    )
                  ) : (
                    <Button variant="danger" size="sm" onClick={() => (setOpen(false), setAsk(true))} data-agent-stop aria-label="Pause the agent (emergency stop)">
                      <OctagonX className="h-4 w-4" aria-hidden />
                      Pause automation
                    </Button>
                  )}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          {onSettings && (
            <button type="button" className={HEAD_BTN} onClick={onSettings} aria-label="Agent settings">
              <Settings2 className="h-5 w-5" aria-hidden />
            </button>
          )}
          {activity && (
            <button type="button" className={HEAD_BTN} aria-label={activity.count > 0 ? `${activity.open ? "Hide" : "Show"} activity, ${activity.count} waiting` : `${activity.open ? "Hide" : "Show"} activity`} aria-expanded={activity.open} aria-controls={activity.controls} onClick={activity.onToggle} data-agent-activity-toggle>
              <PanelRight className="h-5 w-5" aria-hidden />
              {activity.count > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-warning px-1 text-[11px] font-semibold tabular-nums text-background">{activity.count}</span>}
            </button>
          )}
        </div>
      </header>

      <ConfirmDialog
        open={ask}
        onOpenChange={(o) => !busy && setAsk(o)}
        title="Pause automation?"
        body="Every task is paused, waiting steps are cancelled and pending reply approvals expire. Nothing new runs until someone activates it again. You can keep chatting and preparing changes."
        confirmLabel="Pause now"
        cancelLabel="Keep running"
        busy={busy}
        onConfirm={stop}
        extra={
          <label className="mt-4 flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="h-5 w-5 accent-[hsl(var(--destructive))]" checked={unschedule} onChange={(e) => setUnschedule(e.target.checked)} />
            Also unschedule posts the agent scheduled
          </label>
        }
      />
    </>
  );
}
