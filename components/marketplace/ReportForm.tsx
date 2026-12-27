"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";

/* R1597 a buyer or rights holder reports a seller product. Nothing changes on the page until an admin acts. */

export function ReportForm({ productId }: { productId: string }) {
  const id = useId();
  const [kind, setKind] = useState<"abuse" | "copyright">("abuse");
  const [email, setEmail] = useState("");
  const [details, setDetails] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/sell/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ productId, kind, email, details, evidenceUrl }) });
      const b = await r.json().catch(() => ({}));
      if (r.ok) setDone(typeof b.message === "string" ? b.message : "Thanks. Your report was sent.");
      else setError(typeof b.error === "string" ? b.error : "The report couldn't be sent. Please try again.");
    } catch {
      setError("You seem to be offline. Check your connection and try again.");
    }
    setBusy(false);
  }

  if (done)
    return (
      <p role="status" className="rounded-2xl bg-secondary px-4 py-3 text-[15px] leading-relaxed">
        {done}
      </p>
    );

  return (
    <form onSubmit={submit} noValidate aria-labelledby={`${id}-h`} className="space-y-4">
      <h3 id={`${id}-h`} className="text-[17px] font-semibold">
        Report this product
      </h3>
      <fieldset>
        <legend className="text-[14px] font-medium">What is wrong?</legend>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1">
          {(
            [
              ["abuse", "It breaks the rules (scam, harmful, misleading)"],
              ["copyright", "It copies my work (copyright)"],
            ] as const
          ).map(([v, t]) => (
            <label key={v} className="flex min-h-11 cursor-pointer items-center gap-2 text-[15px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
              <input type="radio" name={`${id}-kind`} value={v} checked={kind === v} onChange={() => setKind(v)} className="h-5 w-5 accent-lime-ink" />
              {t}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <Label htmlFor={`${id}-email`}>Your email</Label>
        <Input id={`${id}-email`} type="email" autoComplete="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div>
        <Label htmlFor={`${id}-details`}>Details</Label>
        <Textarea id={`${id}-details`} required minLength={20} maxLength={4000} rows={4} value={details} onChange={(e) => setDetails(e.target.value)} />
      </div>
      {kind === "copyright" && (
        <div>
          <Label htmlFor={`${id}-url`}>Link to your original work (optional)</Label>
          <Input id={`${id}-url`} type="url" inputMode="url" maxLength={500} value={evidenceUrl} onChange={(e) => setEvidenceUrl(e.target.value)} placeholder="https://" />
        </div>
      )}
      {error && (
        <p role="alert" className="text-[14px] font-medium text-[hsl(0_72%_38%)] dark:text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? "Sending…" : "Send report"}
      </Button>
    </form>
  );
}
