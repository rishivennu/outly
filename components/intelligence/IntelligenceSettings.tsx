"use client";
import Link from "next/link";
import { Sheet } from "@/components/shared/Sheet";
import { SharingRow } from "./SharingRow";

/**
 * R1553: Intelligence settings. "Help improve Outlly AI" (SharingRow, unchanged: never preselected, owner-only
 * change, its own explanation, contribution record, withdraw and removal request) moved here from the cards, and a
 * plain word on what personalises this page. A client view reads that client's numbers, so the creator's own
 * consent is not offered there.
 */
export function IntelligenceSettings({ open, onOpenChange, personal, client }: { open: boolean; onOpenChange: (o: boolean) => void; personal: boolean; client: string | null }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Intelligence settings" description="What this page learns from, and what you share.">
      <div className="grid gap-5">
        <section aria-labelledby="intel-set-personal" className="grid gap-1.5">
          <h3 id="intel-set-personal" className="text-sm font-semibold">Personalization</h3>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {personal
              ? "Your baselines and personal recommendations learn from your own measured posts only. Nothing else about you is used, and nothing is shared by this."
              : "On your plan this page compares your posts with your own earlier posts. Baselines that learn from your measured posts are part of paid plans."}
          </p>
        </section>
        <section aria-labelledby="intel-set-share" className="grid gap-1.5">
          <h3 id="intel-set-share" className="text-sm font-semibold">Contribution</h3>
          {client ? (
            <p className="text-[13px] leading-relaxed text-muted-foreground">This view reads a client's numbers. Your own sharing choice is set from your own brand view or in Settings.</p>
          ) : (
            <SharingRow />
          )}
        </section>
        <p className="text-[13px] text-muted-foreground">
          Your data choices, exports and deletion live in{" "}
          <Link href="/settings?tab=privacy" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Settings, Data &amp; Privacy
          </Link>
          .
        </p>
      </div>
    </Sheet>
  );
}
