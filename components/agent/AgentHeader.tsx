"use client";
import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, History, OctagonX, PanelRight, Play, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { cn } from "@/lib/utils";
import { agentApi, errText, SMALL_BTN, StatusText, When } from "./bits";
import type { AgentStatus } from "./agent-core";

/**
 * R1554: the title, one compact status control and the emergency stop. Pausing is the workspace stop
 * (emergency-stop): the control says what it holds, and Pause is rendered in every state (locked, paused, idle) so
 * it is always where the creator expects it; every team member may press it. Activating is for owners and managers.
 */
export function AgentHeader({ status, stoppedAt, canDecide, onChanged, onSettings, onHistory, onPanel, pending = 0 }: { status: AgentStatus; stoppedAt: string | null; canDecide: boolean; onChanged: () => void; onSettings: (() => void) | null; onHistory?: (() => void) | null; onPanel?: (() => void) | null; pending?: number }) {
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const [unschedule, setUnschedule] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(false);
  const [open, setOpen] = useState(false);
  const stopped = !!stoppedAt;

  const stop = async () => {
    setBusy(true);
    try {
      await agentApi("/api/agent/emergency-stop", { method: "POST", json: { unscheduleAgentPosts: unschedule } });
      toast("The agent is paused. Nothing new runs until it is activated.", "ok");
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
      toast("The agent is active again. Paused tasks stay paused until you resume them.", "ok");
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
      <header className="mt-8 flex flex-wrap items-center justify-between gap-3 lg:mt-12">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="display st-title">Agent</h1>
          <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                className="inline-flex min-h-[36px] touch:min-h-11 items-center gap-2 rounded-full bg-secondary/60 px-3 text-[13px] font-medium hairline transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <span aria-live="polite"><StatusText tone={status.tone} label={status.label} /></span>
                <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
                <span className="sr-only">Agent status details</span>
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="bottom"
                align="start"
                sideOffset={8}
                collisionPadding={12}
                aria-label="Agent status"
                className="glass hairline z-[65] max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-[20px] p-4 text-sm shadow-[0_18px_40px_-20px_rgb(0_0_0/.5)] outline-none"
                data-lenis-prevent
                onCloseAutoFocus={(e) => ask && e.preventDefault()}
              >
                <p className="font-semibold">{status.label}</p>
                <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{status.line}</p>
                {stopped && <p className="mt-1 text-[12px] text-muted-foreground">Paused <When at={stoppedAt} />.</p>}
                <p className="mt-3 text-[12px] text-muted-foreground">Pausing stops every task for the whole workspace: running tasks pause, waiting steps are cancelled and pending reply approvals expire. Posts already published stay up.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {stopped ? (
                    canDecide ? (
                      <Button variant="lime" size="sm" onClick={reactivate} disabled={waking}>
                        <Play className="h-4 w-4" aria-hidden />
                        {waking ? "Working…" : "Activate"}
                      </Button>
                    ) : (
                      <p className="text-[13px] text-muted-foreground">Only the owner or a manager can activate it.</p>
                    )
                  ) : (
                    <button type="button" className={SMALL_BTN} onClick={() => (setOpen(false), setAsk(true))}>
                      <OctagonX className="h-4 w-4" aria-hidden /> Pause agent
                    </button>
                  )}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onHistory && (
            <Button variant="subtle" size="sm" className="xl:hidden" onClick={onHistory} aria-label="Chats and tasks">
              <History className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Chats</span>
            </Button>
          )}
          {onPanel && (
            <Button variant="subtle" size="sm" className="xl:hidden" onClick={onPanel} aria-label={pending > 0 ? `Approvals and activity, ${pending} waiting` : "Approvals and activity"}>
              <PanelRight className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Approvals</span>
              {pending > 0 && <span className="rounded-full bg-warning/20 px-1.5 text-[12px] tabular-nums text-warning-ink">{pending}</span>}
            </Button>
          )}
          {onSettings && (
            <Button variant="subtle" size="sm" onClick={onSettings} aria-label="Agent settings">
              <Settings2 className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Settings</span>
            </Button>
          )}
          {stopped ? (
            canDecide ? (
              <Button variant="lime" size="sm" onClick={reactivate} disabled={waking} data-agent-activate>
                <Play className="h-4 w-4" aria-hidden />
                {waking ? "Working…" : "Activate"}
              </Button>
            ) : null
          ) : (
            <Button variant="danger" size="sm" onClick={() => setAsk(true)} data-agent-stop aria-label="Pause the agent (emergency stop)">
              <OctagonX className="h-4 w-4" aria-hidden />
              Pause
            </Button>
          )}
        </div>
      </header>

      <ConfirmDialog
        open={ask}
        onOpenChange={(o) => !busy && setAsk(o)}
        title="Pause the agent?"
        body="Every task is paused, waiting steps are cancelled and pending reply approvals expire. Nothing new runs until someone activates it again."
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
