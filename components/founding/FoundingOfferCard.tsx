import Link from "next/link";
import { ArrowRight, Loader2, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FoundingStamp } from "./FoundingStamp";

export type FoundingPromo =
  | { kind: "offer"; left: number; limit: number; pct: number; proven: boolean }
  | { kind: "reserved"; no: number; pct: number };

/** The free trial offered next to the seat. A trial never holds a seat: only the first payment earns one. */
export type PromoTrial = { days: number; planName: string };

/** What the small print under the buttons says. Pure, so the admin preview and the popup always agree. */
export function promoNote(promo: FoundingPromo, trial: PromoTrial | null) {
  const unproven = promo.kind === "offer" && !promo.proven;
  if (trial) {
    return promo.kind === "offer"
      ? `The trial needs no card. Pay during it or after, while seats last, and the seat is yours${unproven ? " after a one-tap Gmail check" : ""}.`
      : "The trial needs no card. Your seat stays held, and the badge appears with your first payment.";
  }
  return unproven ? "The seat is confirmed after your first payment, with a one-tap Gmail check." : "The badge appears once your first payment goes through.";
}

/**
 * R1507: the face of the founding invitation: the seat counter, "Subscribe now" and (when the admin allows it)
 * the free trial beside it. No state and no dialog of its own, so Home wraps it in the popup and the admin page
 * shows the very same card as a preview (`preview`: nothing in it can be focused or clicked).
 */
export function FoundingOfferCard({
  promo,
  trial = null,
  Title = "h2",
  bodyId,
  onClose,
  onSubscribe,
  onTrial,
  trialBusy = false,
  preview = false,
}: {
  promo: FoundingPromo;
  trial?: PromoTrial | null;
  Title?: React.ElementType<{ className?: string; children?: React.ReactNode }>;
  bodyId: string;
  onClose?: () => void;
  onSubscribe?: () => void;
  onTrial?: () => void;
  trialBusy?: boolean;
  preview?: boolean;
}) {
  const offer = promo.kind === "offer" ? promo : null;
  const taken = offer ? offer.limit - offer.left : 0;
  return (
    <>
      <span aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-44 w-44 rounded-full bg-lime/20 blur-3xl" />
      <Button type="button" size="icon-sm" variant="ghost" className="absolute right-3 top-3 h-11 w-11" aria-label="Close the founding member invitation" onClick={onClose}>
        <X className="h-4 w-4" aria-hidden />
      </Button>
      <FoundingStamp size={64} className="mb-3" />
      <p className="eyebrow mb-2 pr-12 text-foreground/70">Founding member</p>
      <Title className="pr-10 font-display text-[1.5rem] font-bold leading-tight tracking-[-0.03em]">
        {offer ? `Be one of Outlly's first ${offer.limit}` : <>Seat <span className="tabular">#{promo.kind === "reserved" ? promo.no : ""}</span> is still yours</>}
      </Title>
      <p id={bodyId} className="mt-2.5 text-[15px] leading-relaxed text-foreground/80">
        {offer
          ? `Subscribe to any paid plan while seats last and you become a Founding Member: a numbered badge on your profile and ${offer.pct}% off every paid plan, for life.`
          : `You joined early, so we held a founding seat for you. Subscribe to any paid plan and it becomes your Founding Member badge, with ${promo.pct}% off every paid plan for life.`}
      </p>
      {offer && (
        <div className="mt-5">
          <p className="text-[13px] font-semibold">Only <span className="tabular">{offer.left}</span> of <span className="tabular">{offer.limit}</span> seats left</p>
          <div role="progressbar" aria-label="Founding seats taken" aria-valuemin={0} aria-valuemax={offer.limit} aria-valuenow={taken} className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-lime" style={{ width: `${Math.min(100, Math.round((taken / Math.max(1, offer.limit)) * 100))}%` }} />
          </div>
        </div>
      )}
      <div className="mt-6 flex flex-col gap-2">
        <Button asChild variant="lime" className="min-h-[44px] w-full">
          <Link href="/billing#plans" onClick={onSubscribe} autoFocus={!preview}>
            Subscribe now: {promo.pct}% off for life <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </Button>
        {trial && (
          <Button type="button" variant="outline" className="min-h-[44px] w-full" onClick={onTrial} disabled={trialBusy}>
            {trialBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
            {trialBusy ? "Starting trial\u2026" : `Start ${trial.days}-day free trial`}
          </Button>
        )}
        <Button type="button" variant="ghost" className="min-h-[44px] w-full text-foreground/85" onClick={onClose}>Maybe later</Button>
      </div>
      <p className="mt-3 text-center text-[12px] text-foreground/65">{promoNote(promo, trial)}</p>
    </>
  );
}
