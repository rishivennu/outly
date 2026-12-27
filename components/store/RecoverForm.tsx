"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";

/** R1594 "Find my purchase": fresh links go to the inbox that bought. The answer is the same for any address. */
export function RecoverForm() {
  const id = useId();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const mail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mail)) {
      setMsg({ text: "Enter the email address you bought with.", bad: true });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/store/recover", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: mail }) });
      const b = await r.json().catch(() => ({}));
      setMsg({ text: typeof (r.ok ? b.message : b.error) === "string" ? (r.ok ? b.message : b.error) : "That didn't work. Please try again.", bad: !r.ok });
    } catch {
      setMsg({ text: "You seem to be offline. Try again in a moment.", bad: true });
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} noValidate className="max-w-md">
      <Label htmlFor={`${id}-email`}>Email you bought with</Label>
      <Input id={`${id}-email`} type="email" inputMode="email" autoComplete="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} aria-describedby={`${id}-msg`} placeholder="you@example.com" />
      <Button type="submit" variant="lime" size="lg" className="mt-4 w-full sm:w-auto" disabled={busy}>
        {busy ? "Sending…" : "Email me my download links"}
      </Button>
      <p id={`${id}-msg`} role="status" className={msg ? `mt-4 text-[15px] leading-relaxed ${msg.bad ? "font-medium" : "text-muted-foreground"}` : "sr-only"}>
        {msg?.text}
      </p>
    </form>
  );
}
