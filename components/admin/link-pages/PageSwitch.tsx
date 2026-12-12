"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";

/** R1457: turn a creator's link page off (with a note they will see) or back on. */
export function PageSwitch({ userId, handle, off }: { userId: string; handle: string | null; off: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const router = useRouter();
  const send = async (turnOff: boolean) => {
    setBusy(true);
    try {
      await api(`/api/admin/link-pages/${userId}`, { method: "POST", json: { off: turnOff, note } });
      toast(turnOff ? "Page turned off." : "Page back on.", "ok");
      setOpen(false);
      router.refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "That didn't go through.", "error");
    } finally {
      setBusy(false);
    }
  };
  if (off)
    return (
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void send(false)}>
        Turn back on
      </Button>
    );
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)}>Turn off</Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Turn off ${handle ? "@" + handle : "this page"}?`}
        body="Visitors get a page-not-found message. The creator keeps their buttons and sees your note in the editor."
        confirmLabel="Turn off"
        busy={busy}
        onConfirm={() => void send(true)}
        extra={
          <label className="mt-3 block text-[13px]">
            <span className="mb-1 block text-muted-foreground">Note for the creator (optional)</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={3} className="w-full rounded-[14px] bg-secondary/40 p-3 text-[13.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </label>
        }
      />
    </>
  );
}
