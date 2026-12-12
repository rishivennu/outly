"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminApi } from "@/lib/client/admin-api";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "./ui";

type Review = { userId: string; revision: string; status: string; quote: string; byline: string; user: { name: string; email: string } };

export function AppReviewModeration({ reviews }: { reviews: Review[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [finished, setFinished] = useState("");
  const [error, setError] = useState("");

  async function decide(r: Review, action: "publish" | "hide") {
    setBusy(r.revision); setFinished(""); setError("");
    try {
      await adminApi(`/api/admin/landing/reviews/${encodeURIComponent(r.userId)}`, { method: "PATCH", json: { revision: r.revision, action } });
      setFinished(action === "publish" ? "Review published." : "Review hidden.");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardTitle hint="The homepage shows only approved reviews with the author’s permission. Do not publish private information or promotional spam.">App reviews</CardTitle>
      {reviews.length === 0 ? <p className="text-sm text-muted-foreground">No pending or published reviews.</p> : (
        <ul className="divide-y divide-border">
          {reviews.map((r) => (
            <li key={r.revision} className="py-4">
              <p className="text-sm font-semibold [overflow-wrap:anywhere]">{r.byline} <span className="ml-1 font-normal text-muted-foreground">· {r.status === "pending" ? "Pending" : "Published"}</span></p>
              <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">Account: {r.user.name} ({r.user.email})</p>
              <blockquote className="mt-2 text-sm [overflow-wrap:anywhere]">{r.quote}</blockquote>
              <div className="mt-3 flex flex-wrap gap-2">
                {r.status === "pending" && <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => void decide(r, "publish")}>Publish</Button>}
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(r, "hide")}>Hide</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {finished && <p role="status" className="mt-3 text-sm">{finished}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
    </Card>
  );
}
