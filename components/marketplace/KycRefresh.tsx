"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { api } from "@/lib/client/api";

/* R1597 ask Razorpay for the payout account's state now (it sends no notice when an account is activated). */
export function KycRefresh() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await api("/api/sell/kyc", { method: "POST" });
          toast("Checked with Razorpay.", "ok");
          router.refresh();
        } catch (e) {
          toast((e as Error).message, "error");
        }
        setBusy(false);
      }}
    >
      <RefreshCw className="h-4 w-4" aria-hidden /> {busy ? "Checking…" : "Check with Razorpay"}
    </Button>
  );
}
