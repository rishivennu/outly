"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, LogOut, MailCheck, Trash2, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { adminApi } from "@/lib/client/admin-api";
import { SuspendControl } from "../SuspendControl";

type Action = "reset_2fa" | "sign_out" | "send_confirm" | "delete";

type Props = {
  userId: string;
  name: string;
  email: string;
  suspendedAt: string | null;
  twoStep: boolean;
  proven: boolean;
  sessions: number;
  /** Support and super admins: reset two-step sign-in, sign out everywhere. */
  canSecure: boolean;
  canDelete: boolean;
};

/**
 * R1539: the support fixes on the customer page, next to the hold switch. Each one asks first, says what will
 * happen to the customer, and sends the reason to the audit trail. Delete needs their email typed out.
 */
export function CustomerActions(p: Props) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState<Action | null>(null);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const first = p.name.trim().split(/\s+/)[0] || p.email.split("@")[0];

  const rows: { id: Action; icon: LucideIcon; title: string; body: string; show: boolean; confirmLabel: string; danger?: boolean; needsReason?: boolean }[] = [
    { id: "reset_2fa", icon: KeyRound, title: "Reset two-step sign-in", body: `For when ${first} lost their phone and recovery codes. It turns two-step sign-in off and forgets remembered devices. They get an email saying so.`, show: p.twoStep && p.canSecure, confirmLabel: "Reset two-step", needsReason: true },
    { id: "sign_out", icon: LogOut, title: "Sign out of every device", body: `Ends every session${p.sessions ? ` (${p.sessions} now)` : ""}, the app included. ${first} signs in again as usual.`, show: p.canSecure, confirmLabel: "Sign out everywhere" },
    { id: "send_confirm", icon: MailCheck, title: "Send the confirm-email link", body: `Emails ${p.email} a one-tap link (7 days, works once). Proving the inbox starts any plan granted to this address.`, show: !p.proven, confirmLabel: "Send link" },
    { id: "delete", icon: Trash2, title: "Delete the account", body: `Deletes ${first}'s studio, posts, files and connected accounts for good. Invoices stay only as long as tax law needs them. This can't be undone.`, show: p.canDelete, confirmLabel: "Delete for good", danger: true, needsReason: true },
  ];
  const cur = rows.find((r) => r.id === open) ?? null;
  const ready = !cur || ((!cur.needsReason || reason.trim().length >= 4) && (cur.id !== "delete" || confirm.trim().toLowerCase() === p.email.toLowerCase()));

  async function go() {
    if (!cur) return;
    setBusy(true);
    try {
      const r = await adminApi<{ message: string }>(`/api/admin/users/${encodeURIComponent(p.userId)}/support`, { method: "POST", json: { action: cur.id, reason, ...(cur.id === "delete" ? { confirm } : {}) } });
      toast(r.message);
      setOpen(null);
      setReason("");
      setConfirm("");
      if (cur.id === "delete") router.push("/admin/users");
      else router.refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <SuspendControl userId={p.userId} suspendedAt={p.suspendedAt} onChanged={() => router.refresh()} />
      <ul className="mt-3 divide-y divide-[hsl(var(--cx-edge))]">
        {rows.filter((r) => r.show).map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
            <span aria-hidden className="cx-icon grid size-9 shrink-0 place-items-center rounded-full"><r.icon className="size-4" strokeWidth={1.8} /></span>
            <span className="min-w-0 flex-1 basis-48">
              <span className="block text-[13.5px] font-semibold">{r.title}</span>
              <span className="block text-[12px] text-muted-foreground">{r.body}</span>
            </span>
            <Button type="button" size="sm" variant={r.danger ? "danger" : "outline"} className="min-h-11" onClick={() => { setReason(""); setConfirm(""); setOpen(r.id); }}>
              {r.confirmLabel}
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={!!cur}
        onOpenChange={(o) => !busy && !o && setOpen(null)}
        title={cur ? `${cur.title}?` : ""}
        body={cur?.body ?? ""}
        confirmLabel={cur?.confirmLabel ?? "Confirm"}
        cancelLabel="Cancel"
        tone={cur?.danger ? "danger" : "primary"}
        busy={busy}
        disabled={!ready}
        onConfirm={() => void go()}
        extra={
          <div className="mt-3 grid gap-3">
            {cur?.id === "delete" && (
              <div>
                <Label htmlFor="ca-confirm">Type their email to confirm</Label>
                <Input id="ca-confirm" value={confirm} autoComplete="off" spellCheck={false} onChange={(e) => setConfirm(e.target.value)} placeholder={p.email} />
              </div>
            )}
            <div>
              <Label htmlFor="ca-reason">{cur?.needsReason ? "Reason" : "Reason (optional)"}</Label>
              <Input id="ca-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="For the audit trail" />
            </div>
          </div>
        }
      />
    </div>
  );
}
