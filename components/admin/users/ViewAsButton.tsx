"use client";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Eye } from "lucide-react";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { Label, Textarea } from "@/components/ui/field";
import { api, ApiError } from "@/lib/client/api";
import { VIEW_AS_REASON_MAX, VIEW_AS_REASON_MIN } from "@/lib/view-as-words";

/** R1459: Admin, Users. Opens this creator's studio, read only, for 30 minutes. The reason goes in the audit log. */
export function ViewAsButton({ userId, name }: { userId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const id = useId();
  const ok = reason.trim().length >= VIEW_AS_REASON_MIN;
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)} aria-label={`View as ${name}`} className="mt-1 gap-1.5 rounded-full">
        <Eye className="h-3.5 w-3.5" aria-hidden /> View as
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !busy && setOpen(o)}
        title={`View Outlly as ${name}?`}
        body="You see their studio as they do, read only, for 30 minutes. Nothing can be changed, sent or connected. They are not told; the audit log keeps who looked and why."
        tone="primary"
        confirmLabel="View as"
        cancelLabel="Cancel"
        busy={busy}
        disabled={!ok}
        layout="stack"
        extra={
          <div className="mt-3">
            <Label htmlFor={`${id}-r`}>Reason</Label>
            <Textarea id={`${id}-r`} rows={2} maxLength={VIEW_AS_REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ticket 1234: posts not showing on the calendar" />
          </div>
        }
        onConfirm={async () => {
          setBusy(true);
          try {
            const r = await api<{ to: string }>("/api/admin/view-as", { method: "POST", json: { userId, reason: reason.trim() } });
            window.location.assign(r.to);
          } catch (e) {
            toast(e instanceof ApiError ? e.message : "That didn't go through. Check your connection and try again.", "error");
            setBusy(false);
          }
        }}
      />
    </>
  );
}
