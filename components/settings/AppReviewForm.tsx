"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/client/api";
import type { OwnAppReview } from "@/lib/marketing/app-review-core";

export function AppReviewForm({ initial, blocked }: { initial: OwnAppReview | null; blocked: string | null }) {
  const [review, setReview] = useState(initial);
  const [quote, setQuote] = useState(initial?.quote ?? "");
  const [byline, setByline] = useState(initial?.byline ?? "");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [withdrawn, setWithdrawn] = useState(false);
  const path = "/api/settings/app-review";

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !consent || blocked) return;
    setBusy(true); setError("");
    try {
      const next = await api<{ review: OwnAppReview }>(path, { method: "PUT", json: { quote, byline, consent } });
      setReview(next.review); setQuote(next.review.quote); setByline(next.review.byline); setConsent(false); setWithdrawn(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await api(path, { method: "DELETE" });
      setReview(null); setQuote(""); setByline(""); setConsent(false); setWithdrawn(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const changed = !review || review.quote !== quote.trim() || review.byline !== byline.trim();
  const status = review?.status === "published" ? "Published on the Outlly homepage. Edits take it down until they’re approved."
    : review?.status === "pending" ? "Submitted. Your review is not public yet." : review ? "Your review is not public." : withdrawn ? "Review withdrawn." : "";
  return (
    <div className="glass rounded-[28px] p-5 sm:p-8">
      <p role="status" className={status ? "mb-4 text-sm font-semibold" : "sr-only"}>{status}</p>
      {blocked ? <p className="text-sm text-muted-foreground">{blocked}</p> : (
        <form onSubmit={save} className="grid gap-4">
          <label className="grid gap-2 text-sm font-medium" htmlFor="review-byline">
            Public display name
            <input id="review-byline" className="min-h-11 rounded-xl border bg-background px-3" value={byline} onChange={(e) => setByline(e.target.value)} maxLength={60} required />
          </label>
          <label className="grid gap-2 text-sm font-medium" htmlFor="review-quote">
            Your experience with Outlly
            <textarea id="review-quote" className="min-h-28 rounded-xl border bg-background p-3" value={quote} onChange={(e) => setQuote(e.target.value)} minLength={20} maxLength={420} required />
          </label>
          <label className="flex min-h-11 items-start gap-3 text-sm" htmlFor="review-consent">
            <input id="review-consent" type="checkbox" className="mt-0.5 size-5 shrink-0" required checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>Outlly may publish this review and display name on its homepage. I can withdraw it here at any time.</span>
          </label>
          <Button variant="primary" type="submit" className="w-fit" disabled={busy || !consent || !changed}>Submit for review</Button>
        </form>
      )}
      {review && <Button type="button" variant="outline" className="mt-4" disabled={busy} onClick={() => void withdraw()}>Withdraw review</Button>}
      {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
    </div>
  );
}
