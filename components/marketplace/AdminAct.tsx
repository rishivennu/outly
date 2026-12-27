"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";

/*
 * R1597 one admin action button. With `confirm` it asks first, and `reason` makes a written reason part of the
 * request (the seller sees moderation notes; every action is audited server-side).
 */
type Props = {
  url: string;
  body: Record<string, unknown>;
  label: string;
  variant?: "lime" | "outline" | "ghost" | "danger";
  size?: "sm" | "md";
  disabled?: boolean;
  confirm?: { title: string; body: string; confirmLabel?: string; tone?: "danger" | "primary" };
  reason?: { field: string; label: string; required?: boolean };
};

export function AdminAct({ url, body, label, variant = "outline", size = "sm", disabled, confirm, reason }: Props) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    try {
      const r = await adminApi<{ message?: string }>(url, { method: "POST", json: reason ? { ...body, [reason.field]: text.trim() } : body });
      toast(r.message || "Done.", "ok");
      setOpen(false);
      setText("");
      router.refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
    setBusy(false);
  }

  const needDialog = !!confirm || !!reason;
  return (
    <>
      <Button type="button" variant={variant} size={size} disabled={disabled || busy} onClick={() => (needDialog ? setOpen(true) : void go())}>
        {busy && !needDialog ? "Working…" : label}
      </Button>
      {needDialog && (
        <ConfirmDialog
          open={open}
          onOpenChange={(o) => !busy && setOpen(o)}
          title={confirm?.title ?? label}
          body={confirm?.body ?? ""}
          confirmLabel={confirm?.confirmLabel ?? label}
          cancelLabel="Cancel"
          tone={confirm?.tone ?? "danger"}
          busy={busy}
          disabled={!!reason?.required && text.trim().length < 3}
          onConfirm={() => void go()}
          extra={
            reason ? (
              <div className="mt-4 grid gap-1.5">
                <Label htmlFor={`${id}-r`}>{reason.label}</Label>
                <Textarea id={`${id}-r`} rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
              </div>
            ) : undefined
          }
        />
      )}
    </>
  );
}
