"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { api } from "@/lib/client/api";

/*
 * R1597 apply to sell. PAN and bank details go straight to Razorpay, which creates the payout (linked) account and
 * checks them; Outlly keeps only the last four characters. Re-submitting after a failed attempt is safe.
 */

const STATES: [string, string][] = [
  ["AN", "Andaman and Nicobar Islands"], ["AP", "Andhra Pradesh"], ["AR", "Arunachal Pradesh"], ["AS", "Assam"], ["BR", "Bihar"], ["CH", "Chandigarh"], ["CT", "Chhattisgarh"],
  ["DH", "Dadra and Nagar Haveli and Daman and Diu"], ["DL", "Delhi"], ["GA", "Goa"], ["GJ", "Gujarat"], ["HR", "Haryana"], ["HP", "Himachal Pradesh"], ["JK", "Jammu and Kashmir"],
  ["JH", "Jharkhand"], ["KA", "Karnataka"], ["KL", "Kerala"], ["LA", "Ladakh"], ["LD", "Lakshadweep"], ["MP", "Madhya Pradesh"], ["MH", "Maharashtra"], ["MN", "Manipur"],
  ["ML", "Meghalaya"], ["MZ", "Mizoram"], ["NL", "Nagaland"], ["OR", "Odisha"], ["PY", "Puducherry"], ["PB", "Punjab"], ["RJ", "Rajasthan"], ["SK", "Sikkim"], ["TN", "Tamil Nadu"],
  ["TG", "Telangana"], ["TR", "Tripura"], ["UP", "Uttar Pradesh"], ["UT", "Uttarakhand"], ["WB", "West Bengal"],
];

const SELECT = "h-11 w-full rounded-2xl border border-border/60 bg-secondary/50 px-3 text-[14px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Props = { termsVersion: string; email: string; displayName: string; handle: string; lastError: string };

export function SellApply(p: Props) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [f, setF] = useState({ legalName: "", displayName: p.displayName, email: p.email, supportEmail: "", phone: "", stateCode: "", pan: "", gstin: "", method: "bank_account" as "bank_account" | "upi", accountNumber: "", ifsc: "", beneficiaryName: "", vpa: "" });
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(p.lastError);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!accept) return setError("Please read and accept the seller terms.");
    setBusy(true);
    setError("");
    const payout = f.method === "upi" ? { method: "upi", vpa: f.vpa } : { method: "bank_account", accountNumber: f.accountNumber.replace(/\s/g, ""), ifsc: f.ifsc, beneficiaryName: f.beneficiaryName || f.legalName };
    try {
      await api("/api/sell/apply", {
        method: "POST",
        json: { legalName: f.legalName, displayName: f.displayName, email: f.email, supportEmail: f.supportEmail.trim(), phone: f.phone.replace(/[\s-]/g, ""), stateCode: f.stateCode, pan: f.pan, gstin: f.gstin.trim() || null, payout, acceptTerms: true, termsVersion: p.termsVersion },
      });
      toast("Sent to Razorpay. Check your payout setup for what they need next.", "ok");
      router.push("/sell/payouts");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  const field = (k: keyof typeof f, label: string, o: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`${id}-${k}`}>{label}</Label>
      <Input id={`${id}-${k}`} value={f[k]} onChange={set(k)} {...o} />
    </div>
  );

  return (
    <form onSubmit={submit} noValidate className="grid gap-5" aria-describedby={error ? `${id}-err` : undefined}>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-[15px] font-semibold">You</legend>
        {field("legalName", "Legal name (as on your PAN)", { required: true, maxLength: 120, autoComplete: "name" })}
        {field("displayName", "Shop name buyers see", { required: true, maxLength: 60 })}
        {field("email", "Email for sales and payouts", { required: true, type: "email", maxLength: 200, autoComplete: "email" })}
        {field("supportEmail", "Public email for buyer complaints (optional)", { type: "email", maxLength: 200, "aria-describedby": `${id}-support-hint` })}
        <p id={`${id}-support-hint`} className="-mt-2 text-[12.5px] text-muted-foreground sm:col-span-2">Shown on your shop. Leave it empty to show no email; the email above stays private.</p>
        {field("phone", "Mobile number", { required: true, type: "tel", inputMode: "tel", maxLength: 16, autoComplete: "tel", placeholder: "+91" })}
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-state`}>State</Label>
          <select id={`${id}-state`} value={f.stateCode} onChange={set("stateCode")} required className={SELECT}>
            <option value="">Choose your state</option>
            {STATES.map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
          </select>
        </div>
        {field("pan", "PAN", { required: true, maxLength: 10, autoCapitalize: "characters", spellCheck: false })}
        {field("gstin", "GSTIN (optional)", { maxLength: 15, autoCapitalize: "characters", spellCheck: false })}
      </fieldset>

      <fieldset className="grid gap-4">
        <legend className="mb-2 text-[15px] font-semibold">Where Razorpay pays you</legend>
        <div className="flex flex-wrap gap-x-6">
          {(
            [
              ["bank_account", "Bank account"],
              ["upi", "UPI ID"],
            ] as const
          ).map(([v, t]) => (
            <label key={v} className="flex min-h-11 cursor-pointer items-center gap-2 text-[15px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
              <input type="radio" name={`${id}-method`} value={v} checked={f.method === v} onChange={() => setF((x) => ({ ...x, method: v }))} className="h-5 w-5 accent-lime-ink" />
              {t}
            </label>
          ))}
        </div>
        {f.method === "bank_account" ? (
          <div className="grid gap-4 sm:grid-cols-3">
            {field("accountNumber", "Account number", { required: true, inputMode: "numeric", maxLength: 24, autoComplete: "off" })}
            {field("ifsc", "IFSC", { required: true, maxLength: 11, autoCapitalize: "characters", spellCheck: false })}
            {field("beneficiaryName", "Account holder name", { maxLength: 120, placeholder: f.legalName })}
          </div>
        ) : (
          <div className="max-w-sm">{field("vpa", "UPI ID", { required: true, maxLength: 100, autoComplete: "off", placeholder: "name@bank" })}</div>
        )}
        <p className="text-[13px] text-muted-foreground">These details go to Razorpay to create your payout account. Outlly keeps only the last four characters.</p>
      </fieldset>

      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-[14px] leading-snug has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
        <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-lime-ink" />
        <span>
          I have read and accept the{" "}
          <Link href="/sell-terms" target="_blank" className="underline underline-offset-2">
            seller terms
          </Link>{" "}
          (version {p.termsVersion}), and I agree that Outlly creates a Razorpay linked account for me with these details. My shop address will be outlly.com/store/{p.handle}.
        </span>
      </label>

      {error && (
        <p id={`${id}-err`} role="alert" className="text-[14px] font-medium text-[hsl(0_72%_38%)] dark:text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" variant="lime" disabled={busy}>
          {busy ? "Sending to Razorpay…" : "Apply to sell"}
        </Button>
      </div>
    </form>
  );
}
