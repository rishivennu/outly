"use client";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { Label, Textarea } from "@/components/ui/field";
import { api, ApiError } from "@/lib/client/api";

/** R1460: Admin, Errors. Mark a bug fixed (a note is optional) or open it again. */
export function ResolveButton({ id, title, resolved }: { id: string; title: string; resolved: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const router = useRouter();
  const fid = useId();
  const send = async (to: boolean) => {
    setBusy(true);
    try {
      await api(`/api/admin/errors/${id}`, { method: "POST", json: { resolved: to, note } });
      toast(to ? "Marked fixed. It opens again if it happens after now." : "Open again.", "ok");
      setOpen(false);
      router.refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "That didn't go through.", "error");
    } finally {
      setBusy(false);
    }
  };
  const short = title.length > 60 ? `${title.slice(0, 57)}...` : title;
  if (resolved)
    return (
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void send(false)} aria-label={`Open again: ${short}`}>
        Open again
      </Button>
    );
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} aria-label={`Mark fixed: ${short}`}>
        Mark fixed
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !busy && setOpen(o)}
        title="Mark this error fixed?"
        body="It moves to Resolved. If it happens again after now, it comes back to Open, marked Back again."
        tone="primary"
        confirmLabel="Mark fixed"
        cancelLabel="Cancel"
        busy={busy}
        layout="stack"
        onConfirm={() => void send(true)}
        extra={
          <div className="mt-3">
            <Label htmlFor={`${fid}-n`}>Note (optional)</Label>
            <Textarea id={`${fid}-n`} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Fixed in the 12 Dec release" />
          </div>
        }
      />
    </>
  );
}
