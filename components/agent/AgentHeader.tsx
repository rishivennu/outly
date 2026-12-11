"use client";
import { useState } from "react";
import Link from "next/link";
import { MessageSquareReply, OctagonX, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { agentApi, errText, StatusText, When } from "./bits";
import type { AgentPill } from "./agent-core";

/**
 * The title, the one status word and the Stop button. Stop is rendered in every state (locked, stopped, idle) so it
 * is always where the creator expects it; every team member may press it.
 */
export function AgentHeader({ pill, stoppedAt, stopReason, canDecide, onChanged, onSettings, autoReplies = false }: { pill: AgentPill; stoppedAt: string | null; stopReason: string | null; canDecide: boolean; onChanged: () => void; onSettings: (() => void) | null; autoReplies?: boolean }) {
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const [unschedule, setUnschedule] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(false);
  const stopped = !!stoppedAt;

  const stop = async () => {
    setBusy(true);
    try {
      await agentApi("/api/agent/emergency-stop", { method: "POST", json: { unscheduleAgentPosts: unschedule } });
      toast("The agent is stopped. Nothing new will run until you reactivate it.", "ok");
      setAsk(false);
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
      toast("The agent is back on. Paused runs stay paused until you resume them.", "ok");
      onChanged();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setWaking(false);
    }
  };

  return (
    <>
      <header className="mt-8 flex flex-wrap items-start justify-between gap-4 lg:mt-12">
        <div className="min-w-0">
          <h1 className="display st-title">Agent</h1>
          <div className="mt-2" aria-live="polite">
            <StatusText tone={pill.tone} label={pill.label} className="text-muted-foreground" />
          </div>
        </div>
        <div className="flex items-center gap-2">
          {/* R1455: keyword auto-replies live on their own page; shown once they are open (or to a super admin trying them). */}
          {autoReplies && (
            <Button asChild variant="subtle" size="sm">
              <Link href="/agent/auto-replies" aria-label="Keyword auto-replies">
                <MessageSquareReply className="h-4 w-4" aria-hidden />
                <span className="hidden sm:inline">Auto-replies</span>
              </Link>
            </Button>
          )}
          {onSettings && (
            <Button variant="subtle" size="sm" onClick={onSettings} aria-label="Agent settings">
              <Settings2 className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Settings</span>
            </Button>
          )}
          <Button variant="danger" size="sm" onClick={() => setAsk(true)} disabled={stopped} data-agent-stop>
            <OctagonX className="h-4 w-4" aria-hidden />
            {stopped ? "Stopped" : "Stop"}
          </Button>
        </div>
      </header>

      {stopped && (
        <div role="status" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[24px] border border-destructive/30 bg-destructive/10 p-4">
          <div className="min-w-0 text-sm">
            <p className="font-semibold">The agent is stopped</p>
            <p className="mt-0.5 text-muted-foreground">
              {stopReason ? `${stopReason}. ` : ""}Stopped <When at={stoppedAt} />.
            </p>
          </div>
          {canDecide ? (
            <Button variant="primary" size="sm" onClick={reactivate} disabled={waking}>
              {waking ? "Working…" : "Reactivate"}
            </Button>
          ) : (
            <p className="text-[13px] text-muted-foreground">Only the owner or a manager can reactivate it.</p>
          )}
        </div>
      )}

      <ConfirmDialog
        open={ask}
        onOpenChange={(o) => !busy && setAsk(o)}
        title="Stop the agent?"
        body="Every run is paused, waiting steps are cancelled and pending reply approvals expire. Nothing new runs until someone reactivates it."
        confirmLabel="Stop now"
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
