"use client";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { api } from "@/lib/client/api";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** R1597 the public grievance email on the seller's pages. Empty shows none; the login email is never shown. */
export function SellerContact({ initial }: { initial: string }) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [v, setV] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const next = v.trim().toLowerCase();
    if (next && !EMAIL_RE.test(next)) return setError("Enter a valid email address, or leave it empty.");
    setBusy(true);
    setError("");
    try {
      const r = await api<{ supportEmail: string }>("/api/sell/me", { method: "PATCH", json: { supportEmail: next } });
      setV(r.supportEmail);
      setSaved(r.supportEmail);
      toast(r.supportEmail ? "Contact email saved." : "Contact email removed.", "ok");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-1.5">
      <Label htmlFor={`${id}-se`}>Public email for buyer complaints</Label>
      <div className="flex flex-wrap gap-2">
        <Input id={`${id}-se`} type="email" autoComplete="email" maxLength={200} value={v} onChange={(e) => setV(e.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-err` : `${id}-hint`} className="min-w-0 flex-1" />
        <Button type="submit" variant="outline" disabled={busy || v.trim().toLowerCase() === saved}>
          {busy ? "Saving..." : "Save"}
        </Button>
      </div>
      {error ? (
        <p id={`${id}-err`} role="alert" className="text-[13px] text-[hsl(0_72%_38%)] dark:text-destructive">{error}</p>
      ) : (
        <p id={`${id}-hint`} className="text-[12.5px] text-muted-foreground">Shown on your shop and product pages. Leave it empty to show no email.</p>
      )}
    </form>
  );
}
