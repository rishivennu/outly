"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Lock, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { POLICY_LINKS, STORE_POLICY_VERSION, UTM_KEYS, money } from "@/lib/store/core";
import { cn } from "@/lib/utils";

/*
 * R1594 the purchase box at the foot of a product page. No account: an email (where the PDF goes), an optional name
 * and an affirmative tick of the purchase terms. The price sent is only the one this page showed, so the server
 * can say "the price changed" instead of charging a surprise; the server charges its own figure either way.
 */

type Props = {
  slug: string;
  title: string;
  currency: string;
  chargeMinor: number;
  priceMinor: number;
  onPromo: boolean;
  buyable: boolean;
  /** The admin preview token from the page address, so a test purchase works from a preview link. */
  preview: string | null;
  testMode: boolean;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function BuyBox(p: Props) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [field, setField] = useState<"email" | "accept" | null>(null);
  const [charge, setCharge] = useState(p.chargeMinor);
  const [changed, setChanged] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const acceptRef = useRef<HTMLInputElement>(null);
  const [utm, setUtm] = useState<Record<string, string>>({});
  const [referrer, setReferrer] = useState("");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const u: Record<string, string> = {};
    for (const k of UTM_KEYS) {
      const v = q.get(k);
      if (v) u[k] = v.slice(0, 100);
    }
    setUtm(u);
    try {
      const r = document.referrer ? new URL(document.referrer) : null;
      setReferrer(r && r.host !== window.location.host ? `${r.origin}${r.pathname}`.slice(0, 300) : "");
    } catch {
      setReferrer("");
    }
  }, []);

  const price = money(charge, p.currency);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setField(null);
    const mail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(mail)) {
      setField("email");
      setError("Enter the email address the PDF should go to.");
      emailRef.current?.focus();
      return;
    }
    if (!accept) {
      setField("accept");
      setError("Please accept the purchase terms to continue.");
      acceptRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/store/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: p.slug, email: mail, name: name.trim(), accept: true, policyVersion: STORE_POLICY_VERSION, priceMinor: charge, preview: p.preview ?? undefined, utm, referrer: referrer || undefined }),
      });
      const b = await r.json().catch(() => ({}));
      if (r.ok && typeof b.url === "string" && /^https:\/\//.test(b.url)) {
        window.location.assign(b.url);
        return; // keep the button busy while the browser leaves
      }
      if (b.code === "PRICE_CHANGED" && typeof b.priceMinor === "number") {
        setCharge(b.priceMinor);
        setChanged(true);
      }
      setError(typeof b.error === "string" ? b.error : "We couldn't open the secure payment page. Nothing was charged. Please try again.");
    } catch {
      setError("You seem to be offline. Nothing was charged. Check your connection and try again.");
    }
    setBusy(false);
  }

  if (!p.buyable) {
    return (
      <div className="rounded-[1.6rem] border border-foreground/10 bg-card p-6 sm:p-8">
        <p className="text-[17px] font-semibold">This product isn&apos;t on sale right now.</p>
        <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">Please check back soon.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate aria-labelledby={`${id}-h`} className="rounded-[1.6rem] border border-foreground/10 bg-card p-5 shadow-[0_24px_60px_-40px_rgb(0_0_0/.45)] sm:p-8">
      <h2 id={`${id}-h`} className="text-[22px] font-semibold leading-tight sm:text-[26px]">
        Get the PDF
      </h2>
      <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">One-time payment. No account, no subscription. The PDF is emailed to you as soon as the payment is confirmed.</p>

      {p.testMode && (
        <p className="mt-4 rounded-2xl bg-secondary px-4 py-3 text-[14px] leading-relaxed">
          <span className="font-semibold">Test mode.</span> Payments use Dodo Payments&apos; test cards; no real money moves.
        </p>
      )}

      <dl className="mt-6 divide-y divide-foreground/10 rounded-2xl border border-foreground/10 text-[15px]">
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <dt className="text-muted-foreground">Product</dt>
          <dd className="min-w-0 text-right font-medium">{p.title}</dd>
        </div>
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <dt className="text-muted-foreground">Price</dt>
          <dd className="text-right tabular-nums">
            {p.onPromo && !changed && <s className="mr-2 text-muted-foreground">{money(p.priceMinor, p.currency)}</s>}
            <span className="font-medium">{price}</span>
          </dd>
        </div>
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <dt className="text-muted-foreground">Taxes</dt>
          <dd className="max-w-[16rem] text-right text-[14px] leading-snug text-muted-foreground">Included where they apply. The breakdown is shown before you pay and on your receipt.</dd>
        </div>
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <dt className="font-semibold">Total</dt>
          <dd className="text-right text-[18px] font-semibold tabular-nums">{price}</dd>
        </div>
      </dl>
      {changed && (
        <p role="status" className="mt-3 text-[14px] font-medium">
          The price was updated to {price}. Press the button again to continue at this price.
        </p>
      )}

      <div className="mt-6 space-y-4">
        <div>
          <Label htmlFor={`${id}-email`}>Email for delivery</Label>
          <Input
            ref={emailRef}
            id={`${id}-email`}
            type="email"
            inputMode="email"
            autoComplete="email"
            required
            maxLength={200}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={field === "email" || undefined}
            aria-describedby={`${id}-email-hint${field === "email" ? ` ${id}-err` : ""}`}
            placeholder="you@example.com"
          />
          <p id={`${id}-email-hint`} className="mt-2 text-[13px] leading-snug text-muted-foreground">
            Use the same email at the payment step. The PDF and the download link go here.
          </p>
        </div>
        <div>
          <Label htmlFor={`${id}-name`}>Your name (optional)</Label>
          <Input id={`${id}-name`} autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl py-1 text-[14px] leading-snug has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
          <input
            ref={acceptRef}
            type="checkbox"
            checked={accept}
            onChange={(e) => {
              setAccept(e.target.checked);
              if (e.target.checked && field === "accept") {
                setField(null);
                setError("");
              }
            }}
            aria-invalid={field === "accept" || undefined}
            aria-describedby={field === "accept" ? `${id}-err` : undefined}
            className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-lime-ink"
          />
          <span>
            I agree to the{" "}
            <Link href="/store/terms" target="_blank" className="underline underline-offset-2">
              purchase terms
            </Link>
            , including the{" "}
            <Link href="/store/terms#refunds" target="_blank" className="underline underline-offset-2">
              refund policy
            </Link>
            , and understand this is a digital PDF delivered by email.
          </span>
        </label>
      </div>

      <p id={`${id}-err`} role="alert" className={cn("text-[14px] font-medium text-[hsl(0_72%_38%)] dark:text-destructive", error ? "mt-4" : "sr-only")}>
        {error}
      </p>

      <Button type="submit" variant="lime" size="lg" className="mt-6 w-full" disabled={busy} aria-busy={busy || undefined}>
        <Lock size={18} aria-hidden="true" />
        {busy ? "Opening secure payment…" : "Proceed to Secure Payment"}
      </Button>
      <p className="mt-4 flex items-start gap-2 text-[13px] leading-snug text-muted-foreground">
        <ShieldCheck size={16} className="mt-px shrink-0" aria-hidden="true" />
        <span>Payment is handled by Dodo Payments, the merchant of record. Outlly never sees your card or UPI details.</span>
      </p>
      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-[13px]">
        {POLICY_LINKS.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className="text-muted-foreground underline underline-offset-2 hover:text-foreground">
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </form>
  );
}
