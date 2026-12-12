"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";

/** R1458: turn one tracked short link off (a tap goes to the home page; for abuse such as phishing) or back on. */
export function ShortSwitch({ id, code, off }: { id: string; code: string; off: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const router = useRouter();
  const send = async (turnOff: boolean) => {
    setBusy(true);
    try {
      await api(`/api/admin/short-links/${id}`, { method: "POST", json: { off: turnOff, note } });
      toast(turnOff ? "Short link turned off." : "Short link back on.", "ok");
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
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void send(false)} aria-label={`Turn /l/${code} back on`}>
        Turn back on
      </Button>
    );
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)} aria-label={`Turn off /l/${code}`}>Turn off</Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Turn off /l/${code}?`}
        body="A tap on it goes to the Outlly home page instead. The creator sees your note on their Links tab."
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
