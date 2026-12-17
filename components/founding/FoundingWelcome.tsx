"use client";
import { FX } from "@/lib/motion/tokens";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { useUser } from "@/components/shell/UserContext";
import { useToast } from "@/components/shared/Toast";
import { tourKey } from "@/components/onboarding/Tour";
import { welcomeKey } from "@/components/onboarding/WelcomeSubscribe";
import { afterPrivacy } from "@/components/shared/PrivacyNotice";
import { APP_SELLS_PLANS, isApp } from "@/lib/app-mode";
import { api } from "@/lib/client/api";
import { track } from "@/lib/analytics/track";
import type { TrialView } from "@/components/billing/offer-core";
import { FoundingOfferCard, type FoundingPromo, type PromoTrial } from "./FoundingOfferCard";

export type { FoundingPromo } from "./FoundingOfferCard";

export const foundingPromoKey = (id: string) => `outlly:founding-promo:${id}`;

/** R1507: only a trial this account can start right now rides along in the popup. */
export const promoTrialOf = (t: TrialView | null | undefined): PromoTrial | null =>
  t && t.status === "none" && !t.block && t.days > 0 ? { days: t.days, planName: t.planName } : null;

/**
 * 1067: the founding invitation, shown once. Only rendered for accounts the server says are eligible (never
 * paid, a seat open for them, or a seat held from before) and haven't closed it on any device. Closing it is
 * stored on the account and in this browser, so it never comes back. It also stands in for the generic
 * subscribe greeting, and like that one it waits for the tour, the privacy notice and any open dialog.
 * R1507: "Subscribe now" is the main action; with the admin's trial switch on, the free trial sits beside it.
 * A trial never holds a seat: the first payment (during the trial or after it) earns one if any are left.
 */
export function FoundingWelcome({ promo, trial = null }: { promo: FoundingPromo; trial?: TrialView | null }) {
  const user = useUser();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const offerTrial = promoTrialOf(trial);

  useEffect(() => {
    if (localStorage.getItem(foundingPromoKey(user.id))) return;
    if (isApp() && !APP_SELLS_PLANS) return; // no plan offers inside the Android app (Google Play billing rules)
    document.documentElement.dataset.onboarding = "founding"; // "What's new" waits for the next visit
    let t: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const show = () => {
      t = setTimeout(() => {
        if (document.querySelector('[role="dialog"]') && ++tries < 150) return show();
        setOpen(true);
      }, 600);
    };
    let unPrivacy = () => {};
    if (localStorage.getItem(tourKey(user.id))) unPrivacy = afterPrivacy(user.id, show);
    const onClosed = () => { unPrivacy(); unPrivacy = afterPrivacy(user.id, show); };
    window.addEventListener("outly:tour-closed", onClosed, { once: true });
    return () => {
      if (t) clearTimeout(t);
      delete document.documentElement.dataset.onboarding;
      unPrivacy();
      window.removeEventListener("outly:tour-closed", onClosed);
    };
  }, [user.id]);

  const close = (o: boolean) => {
    if (o) return;
    const at = new Date().toISOString();
    localStorage.setItem(foundingPromoKey(user.id), at);
    localStorage.setItem(welcomeKey(user.id), at); // it was the welcome: the generic greeting doesn't follow it
    delete document.documentElement.dataset.onboarding;
    setOpen(false);
    // Remembered on the account too, so another browser or a cleared cache never shows it again.
    api("/api/founding", { method: "POST", json: { action: "dismiss" }, keepalive: true }).catch(() => {});
  };

  async function startTrial() {
    if (!offerTrial || busy) return;
    setBusy(true);
    try {
      await api("/api/billing/trial", { method: "POST", json: { action: "start", source: "welcome" } });
      track("trial_started", { source: "welcome" });
      toast(`Your ${offerTrial.planName} trial has started.`, "ok");
      setBusy(false);
      close(false); // the trial is on: the invitation is done (the seat still waits for a first payment)
      router.refresh();
    } catch (e) {
      toast((e as Error).message, "error");
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !busy && close(o)}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-[3px] dark:bg-black/60" {...FX.scrim} />
            </Dialog.Overlay>
            <Dialog.Content asChild forceMount aria-describedby="founding-welcome-body">
              <div className="fixed inset-0 z-[71] grid place-items-center overflow-y-auto p-4 pb-[max(1rem,var(--sa-b))]" data-lenis-prevent onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) close(false); }}>
                <motion.div
                  {...FX.dialog}
                  className="glass-strong relative w-full max-w-[440px] overflow-hidden rounded-[30px] bg-card/[0.94] p-6 shadow-2xl sm:p-7"
                >
                  <FoundingOfferCard
                    promo={promo}
                    trial={offerTrial}
                    Title={Dialog.Title}
                    bodyId="founding-welcome-body"
                    onClose={() => !busy && close(false)}
                    onSubscribe={() => close(false)}
                    onTrial={startTrial}
                    trialBusy={busy}
                  />
                </motion.div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
