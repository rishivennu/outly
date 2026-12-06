"use client";
import { useState } from "react";
import { PauseCircle, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { adminApi } from "@/lib/client/admin-api";
import { Pill, fmtDate } from "./ui";

/**
 * R1388b: put one account on hold, or restore it. On hold means the Free floor and no new purchases; nothing is
 * cancelled, so a restore brings the same plan straight back. The server writes who did it and why to the audit log.
 */
export function SuspendControl({ userId, suspendedAt, onChanged }: { userId: string; suspendedAt: string | null; onChanged?: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const held = !!suspendedAt;

  async function go() {
    setBusy(true);
    try {
      await adminApi(`/api/admin/users/${encodeURIComponent(userId)}/suspend`, { method: "POST", json: { suspend: !held, reason } });
      toast(held ? "Account restored." : "Account put on hold.");
      setOpen(false);
      setReason("");
      onChanged?.();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-border/60 p-4">
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-center gap-2 text-[13px] font-semibold">
          Account status {held ? <Pill tone="bad">On hold since {fmtDate(suspendedAt!)}</Pill> : <Pill tone="ok">Active</Pill>}
        </p>
        <p className="mt-1 text-[12px] text-muted-foreground">
          {held ? "They get the Free plan and can't buy plans or packs. Their subscription is kept." : "Putting an account on hold gives them the Free plan and blocks new purchases. Nothing is cancelled."}
        </p>
      </div>
      <Button type="button" variant={held ? "primary" : "outline"} className="h-11" onClick={() => setOpen(true)}>
        {held ? <PlayCircle className="h-4 w-4" aria-hidden /> : <PauseCircle className="h-4 w-4" aria-hidden />} {held ? "Restore" : "Put on hold"}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !busy && setOpen(o)}
        title={held ? "Restore this account?" : "Put this account on hold?"}
        body={held ? "Their plan comes back right away." : "They drop to the Free plan and can't buy anything until you restore them."}
        confirmLabel={held ? "Restore" : "Put on hold"}
        cancelLabel="Cancel"
        tone={held ? "primary" : "danger"}
        busy={busy}
        onConfirm={() => void go()}
        extra={
          <div className="mt-3">
            <Label htmlFor="sc-reason">Reason (optional)</Label>
            <Input id="sc-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="For the audit trail" />
          </div>
        }
      />
    </div>
  );
}
