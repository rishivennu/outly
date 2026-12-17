"use client";
import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { AlertTriangle, MailCheck, Sparkles, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Switch } from "./Switch";
import { adminApi } from "@/lib/client/admin-api";
import { cn } from "@/lib/utils";
import { Card, CardTitle, Empty, Pill, StatusBadge, Table, ago } from "./ui";
import type { FoundingState } from "@/lib/founding";
import { gatewayWarning, type FoundingGateway, type FoundingTrial } from "@/lib/founding-config";
import { FoundingOfferCard } from "@/components/founding/FoundingOfferCard";

type R = FoundingState & { claimed?: number; invited?: number };

/** Founding program: switch, seat count, lifetime discount, Gmail rule, the welcome popup and the numbered members. */
export function FoundingPanel({ initial, gateway, trial }: { initial: FoundingState; gateway: FoundingGateway; trial: FoundingTrial }) {
  const toast = useToast();
  const [st, setSt] = useState<FoundingState>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<null | "off" | "backfill" | { id: string; label: string }>(null);
  const [limit, setLimit] = useState(String(initial.config.limit));
  const [pct, setPct] = useState(String(initial.config.discountPct));

  async function run(key: string, init: { method: "PUT" | "POST"; json: unknown }, msg?: (r: R) => string) {
    setBusy(key);
    try {
      const r = await adminApi<R>("/api/admin/founding", init);
      setSt(r);
      if (msg) toast(msg(r));
      return r;
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
      setAsk(null);
    }
  }

  const cfg = st.config;
  const on = cfg.enabled;
  const c = st.counts;
  const n = Math.max(0, Math.min(100_000, Math.floor(Number(limit) || 0)));
  const d = Math.max(1, Math.min(90, Math.floor(Number(pct) || 30)));
  const dirty = n !== cfg.limit || d !== cfg.discountPct;
  const turn = (v: boolean) => run("switch", { method: "PUT", json: { enabled: v } }, () => (v ? "Founding seats are open. Signup shows how many are left." : "Founding seats are closed. Members keep their discount."));
  const warn = gatewayWarning(gateway);
  // The preview follows the offer fields as they are typed, before Save.
  const previewLeft = Math.max(0, n - c.used);
  const previewTrial = cfg.showTrial ? trial : null;
  const previewState = !on ? "Seats are closed, so nobody sees this popup right now." : previewLeft === 0 ? "Every seat is taken, so new accounts get the regular welcome instead." : null;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      {warn && (
        <div className="flex items-start gap-3 rounded-[20px] bg-warning/15 p-4 lg:col-span-2">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0">
            <p className="font-display text-[15px] font-semibold">{warn.title}</p>
            <p className="mt-0.5 text-[13px] text-foreground/80">
              {warn.body}{" "}
              <Link href="/admin/payments" className="font-semibold underline underline-offset-2">Set up payments</Link>
            </p>
          </div>
        </div>
      )}
      <Card>
        <CardTitle hint="Signup page seat counter, the one-time invitation on Home, the badge for paying members." action={<StatusBadge status={on ? "open" : "canceled"} label={on ? undefined : "Closed"} />}>
          Founding seats
        </CardTitle>
        <div className={cn("flex flex-wrap items-center justify-between gap-4 rounded-[20px] p-4", on ? "bg-accent/10" : "bg-secondary/40")}>
          <div className="flex items-center gap-3">
            <Image src="/brand/founding/01-rocket-badge.webp" alt="" width={48} height={48} className="h-12 w-12 shrink-0 object-contain" />
            <div>
              <p className="font-display text-[15px] font-semibold">{on ? `${c.left} of ${cfg.limit} seats left` : "No new founding members"}</p>
              <p className="text-[12.5px] text-muted-foreground">{on ? "A seat goes with each first payment (confirmed inbox only), in the order they pay." : "Turn on to show the counter on signup and start numbering members."}</p>
            </div>
          </div>
          <Switch on={on} onChange={() => (on ? setAsk("off") : turn(true))} label="Founding seats open" disabled={!!busy} />
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-[20px] bg-secondary/40 p-4">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-2xl bg-secondary" aria-hidden><MailCheck className="h-5 w-5" /></span>
            <div>
              <p className="font-display text-[15px] font-semibold">{cfg.gmailOnly ? "Gmail addresses only" : "Any confirmed address"}</p>
              <p className="text-[12.5px] text-muted-foreground">Dots and +tags in a Gmail address count as the same inbox, so one person gets one seat.</p>
            </div>
          </div>
          <Switch on={cfg.gmailOnly} onChange={() => run("gmail", { method: "PUT", json: { gmailOnly: !cfg.gmailOnly } }, (r) => (r.config.gmailOnly ? "Only Gmail inboxes can claim a seat." : "Any confirmed inbox can claim a seat."))} label="Gmail addresses only" disabled={!!busy} />
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-[20px] bg-secondary/40 p-4">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-2xl bg-secondary" aria-hidden><Sparkles className="h-5 w-5" /></span>
            <div>
              <p className="font-display text-[15px] font-semibold">{cfg.showTrial ? "Free trial next to the offer" : "Offer only, no free trial"}</p>
              <p className="text-[12.5px] text-muted-foreground">
                {trial
                  ? `The popup can start the ${trial.days}-day ${trial.planName} trial. A trial holds no seat: paying during it or after earns one while seats last.`
                  : "The free trial is off in Subscriptions, so the popup shows the offer only."}
              </p>
            </div>
          </div>
          <Switch on={cfg.showTrial} onChange={() => run("trial", { method: "PUT", json: { showTrial: !cfg.showTrial } }, (r) => (r.config.showTrial ? "The welcome popup offers the free trial too." : "The welcome popup shows the founding offer only."))} label="Show the free trial in the welcome popup" disabled={!!busy} />
        </div>
      </Card>

      <Card>
        <CardTitle hint="A seat needs a successful payment for a paid plan and a confirmed inbox. Free accounts are never seated.">Seats</CardTitle>
        <dl className="grid grid-cols-3 gap-3">
          {[
            ["Taken", c.used],
            ["Left", c.left],
            ["Held, unpaid", c.unpaid],
          ].map(([k, v]) => (
            <div key={k} className="rounded-2xl bg-secondary/50 p-3">
              <dt className="text-[12px] font-semibold text-muted-foreground">{k}</dt>
              <dd className="mt-1 font-display text-[1.9rem] font-bold leading-none tabular">{v}</dd>
            </div>
          ))}
        </dl>
        <Button type="button" variant="subtle" className="mt-4 w-full" disabled={!!busy || !on || c.left === 0 || c.payers === 0} title={on ? (c.payers === 0 ? "Every paying customer already has a seat" : undefined) : "Open founding seats first"} onClick={() => setAsk("backfill")}>
          <Users className="h-4 w-4" aria-hidden /> Seat paying customers without one, oldest first
        </Button>
      </Card>

      <Card className="lg:col-span-2">
        <CardTitle hint="A member keeps the discount they claimed with, even if you change it later.">Offer</CardTitle>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="f-limit">Number of founding seats</Label>
            <Input id="f-limit" type="number" inputMode="numeric" min={0} max={100000} value={limit} onChange={(e) => setLimit(e.target.value)} aria-describedby="f-limit-hint" />
            <p id="f-limit-hint" className="mt-1 text-[12px] text-muted-foreground">{n < c.used ? `Below the ${c.used} already taken: nobody loses a seat, new claims just stop.` : `Signup will show ${Math.max(0, n - c.used)} of ${n} left.`}</p>
          </div>
          <div>
            <Label htmlFor="f-pct">Lifetime discount (%)</Label>
            <Input id="f-pct" type="number" inputMode="numeric" min={1} max={90} value={pct} onChange={(e) => setPct(e.target.value)} />
            <p className="mt-1 text-[12px] text-muted-foreground">Off every paid plan, monthly and yearly, applied at checkout.</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="button" variant="lime" disabled={!!busy || !dirty} onClick={() => run("offer", { method: "PUT", json: { limit: n, discountPct: d } }, (r) => `Saved. ${r.config.limit} seats, ${r.config.discountPct}% off for life.`)}>
            {busy === "offer" ? "Saving…" : "Save offer"}
          </Button>
          <p className="text-[13px] text-muted-foreground">Now: {cfg.limit} seats at {cfg.discountPct}% off{on ? "" : " (closed)"}.</p>
        </div>
      </Card>

      <Card className="lg:col-span-2">
        <CardTitle hint="What a free account that has never paid sees once on Home, after setup. It follows the offer fields above as you type.">Welcome popup</CardTitle>
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,440px)] md:items-start">
          <ul className="flex flex-col gap-3 text-[13.5px] leading-relaxed text-foreground/85">
            <li><b className="font-semibold">Subscribe now</b> opens the plans at the founding price. The first successful payment takes the next seat.</li>
            <li>
              {previewTrial
                ? <><b className="font-semibold">Start {previewTrial.days}-day free trial</b> starts {previewTrial.planName} with no card. The seat isn&apos;t held: it comes with their first payment, if any are left.</>
                : trial ? "The free trial button is hidden. Turn on “Free trial next to the offer” to show it." : "No trial button: the free trial is off in Subscriptions."}
            </li>
            <li><b className="font-semibold">Maybe later</b> or closing it hides the popup on every device. Billing still shows the seat offer.</li>
            {cfg.gmailOnly && <li>Only Gmail accounts see it, because only Gmail inboxes can hold a seat.</li>}
            {previewState && <li><Pill tone="warn">{previewState}</Pill></li>}
          </ul>
          <figure className="m-0">
            <div className="grid place-items-center rounded-[24px] bg-secondary/50 p-3 sm:p-5">
              <div inert aria-hidden className={cn("glass-strong relative w-full max-w-[440px] select-none overflow-hidden rounded-[30px] bg-card/[0.94] p-6 shadow-xl sm:p-7", previewState && "opacity-60")}>
                <FoundingOfferCard promo={{ kind: "offer", left: previewLeft, limit: n, pct: d, proven: true }} trial={previewTrial} bodyId="founding-preview-body" preview />
              </div>
            </div>
            <figcaption className="mt-2 text-center text-[12px] text-muted-foreground">Preview only, with the seat count and discount above.</figcaption>
          </figure>
        </div>
      </Card>

      <Card className="lg:col-span-2">
        <CardTitle hint="In seat order. Revoking takes the discount away and retires the number.">Founding members</CardTitle>
        {st.members.length === 0 ? (
          <Empty title="No founding members yet" body="Open the seats. Customers are numbered as their first payment goes through." />
        ) : (
          <Table label="Founding members" lead={1} head={["No.", "Member", "Discount", "Joined", <span key="a" className="sr-only">Action</span>]}>
            {st.members.map((m) => (
              <tr key={m.id}>
                <td className="whitespace-nowrap font-display text-[15px] font-semibold tabular">#{m.no}</td>
                <td className="max-w-[320px] truncate">{m.name ? `${m.name} (${m.email})` : m.email}</td>
                <td className="text-muted-foreground sm:whitespace-nowrap">
                  {m.pct}% for life
                  {!m.paid && <Pill className="ml-2" tone="muted">held, unpaid: badge hidden</Pill>}
                </td>
                <td className="whitespace-nowrap text-muted-foreground">{ago(m.at)}</td>
                <td className="text-right">
                  <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => setAsk({ id: m.id, label: `#${m.no} ${m.email}` })} aria-label={`Revoke founding seat #${m.no}`}>
                    Revoke
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <ConfirmDialog
        open={ask === "off"}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Close founding seats?"
        body="The counter leaves the signup page and nobody new can claim. Existing members keep their number and their discount."
        confirmLabel="Close seats"
        tone="primary"
        busy={busy === "switch"}
        onConfirm={() => turn(false)}
      />
      <ConfirmDialog
        open={ask === "backfill"}
        onOpenChange={(o) => !o && setAsk(null)}
        title={`Offer up to ${c.left} seat${c.left === 1 ? "" : "s"} to existing members?`}
        body="Oldest first, paying customers only. Those whose inbox is already confirmed get a seat and the welcome email now. The rest get the claim link, and the seat goes to whoever confirms first."
        confirmLabel="Offer seats"
        tone="primary"
        busy={busy === "backfill"}
        onConfirm={() => run("backfill", { method: "POST", json: { action: "backfill" } }, (r) => (r.claimed || r.invited ? `${r.claimed} seated, ${r.invited} sent the claim link` : "Nobody new to offer a seat to"))}
      />
      <ConfirmDialog
        open={typeof ask === "object" && ask !== null}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Revoke this founding seat?"
        body={`${typeof ask === "object" && ask ? ask.label : ""} loses the founding discount on future payments. Plans already paid for are not touched.`}
        confirmLabel="Revoke seat"
        tone="danger"
        busy={!!busy?.startsWith("rv:")}
        onConfirm={() => typeof ask === "object" && ask && run(`rv:${ask.id}`, { method: "POST", json: { action: "revoke", id: ask.id } }, () => "Seat revoked")}
      />
    </div>
  );
}
