"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Download, Loader2, Mail, Receipt, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { downloadError } from "@/lib/store/core";
import type { BuyerOrder } from "@/lib/store/orders";

/*
 * R1594 the page Dodo sends the buyer back to. It never trusts the trip back: it asks the server, which answers
 * "paid" only after the signed webhook (or Dodo's own record, read server side) says so. Until then it waits and
 * asks again: every 2.5 s for two minutes, then every 15 s up to 15 minutes, then on request.
 */

const FAST_MS = 2_500;
const SLOW_MS = 15_000;
const FAST_FOR = 2 * 60_000;
const STOP_AT = 15 * 60_000;

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "");

export function OrderStatus({ o, k, e }: { o: string; k: string; e: string | null }) {
  const [order, setOrder] = useState<BuyerOrder | null>(null);
  const [missing, setMissing] = useState(false);
  const [offline, setOffline] = useState(false);
  const [slow, setSlow] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [resend, setResend] = useState<{ busy: boolean; msg: string; bad: boolean }>({ busy: false, msg: "", bad: false });
  const started = useRef(Date.now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const q = `o=${encodeURIComponent(o)}&k=${encodeURIComponent(k)}`;

  const load = useCallback(async (): Promise<BuyerOrder | null | "gone"> => {
    try {
      const r = await fetch(`/api/store/order?${q}`, { cache: "no-store" });
      if (r.status === 404) return "gone";
      if (!r.ok) throw new Error(String(r.status));
      setOffline(false);
      return (await r.json()) as BuyerOrder;
    } catch {
      setOffline(true);
      return null;
    }
  }, [q]);

  const tick = useCallback(async () => {
    const r = await load();
    if (r === "gone") {
      setMissing(true);
      return;
    }
    if (r) setOrder(r);
    if (r && r.state !== "processing") return;
    const spent = Date.now() - started.current;
    if (spent > FAST_FOR) setSlow(true);
    if (spent > STOP_AT) {
      setStopped(true);
      return;
    }
    timer.current = setTimeout(tick, spent > FAST_FOR ? SLOW_MS : FAST_MS);
  }, [load]);

  useEffect(() => {
    void tick();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [tick]);

  function again() {
    started.current = Date.now();
    setStopped(false);
    setSlow(false);
    void tick();
  }

  async function sendAgain() {
    setResend({ busy: true, msg: "", bad: false });
    try {
      const r = await fetch("/api/store/order/resend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ o, k }) });
      const b = await r.json().catch(() => ({}));
      if (r.ok) setResend({ busy: false, msg: `Sent again to ${b.to}. It can take a minute or two; check spam too.`, bad: false });
      else setResend({ busy: false, msg: typeof b.error === "string" ? b.error : "That didn't work. Please try again.", bad: true });
    } catch {
      setResend({ busy: false, msg: "You seem to be offline. Try again in a moment.", bad: true });
    }
  }

  if (missing) {
    return (
      <Panel>
        <h1 className="text-[28px] font-semibold leading-tight sm:text-[34px]">We couldn&apos;t find that order</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">
          The link may be incomplete. Use the link in your email, or get a fresh one with the email you bought with.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button asChild variant="lime">
            <Link href="/store/recover">Find my purchase</Link>
          </Button>
        </div>
      </Panel>
    );
  }

  if (!order || order.state === "processing") {
    return (
      <Panel>
        <div role="status" aria-live="polite">
          <Loader2 size={32} className="animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
          <h1 className="mt-5 text-[28px] font-semibold leading-tight sm:text-[34px]">We&apos;re confirming your payment. Please wait a moment.</h1>
          <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">
            {slow
              ? "This is taking longer than usual. If you paid, your PDF is emailed as soon as the payment is confirmed, even if you close this page."
              : "This usually takes a few seconds. Keep this page open."}
          </p>
          {offline && <p className="mt-3 text-[15px] font-medium">You seem to be offline. We&apos;ll keep trying.</p>}
        </div>
        {order && <Facts order={order} />}
        {stopped && (
          <div className="mt-6 flex flex-wrap gap-3">
            <Button variant="lime" onClick={again}>
              Check again
            </Button>
            <Button asChild variant="outline">
              <Link href={order?.product.url ?? "/store"}>Back to the product</Link>
            </Button>
          </div>
        )}
        <Support email={order?.supportEmail} ref_={order?.ref} />
      </Panel>
    );
  }

  if (order.state === "paid") {
    const err = downloadError(e);
    return (
      <Panel>
        <CheckCircle2 size={36} className="text-lime-ink" aria-hidden="true" />
        <h1 className="mt-5 text-[28px] font-semibold leading-tight sm:text-[34px]">Thank you for your purchase! Your PDF is ready.</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">
          {order.delivery.status === "sent"
            ? `We've emailed it to ${order.email}.`
            : order.delivery.status === "failed"
              ? "We couldn't deliver the email. Download it below, or press Resend email."
              : `We're emailing it to ${order.email} now.`}
        </p>
        {order.mode === "test" && <p className="mt-3 rounded-2xl bg-secondary px-4 py-3 text-[14px]">Test-mode purchase: no real money moved.</p>}
        {err && (
          <p role="alert" className="mt-4 rounded-2xl bg-secondary px-4 py-3 text-[15px] font-medium">
            {err}
          </p>
        )}
        <Facts order={order} />
        <div className="mt-6 flex flex-wrap gap-3">
          {order.canDownload ? (
            <Button asChild variant="lime" size="lg">
              <a href={`/api/store/download?${q}`} rel="nofollow noreferrer">
                <Download size={18} aria-hidden="true" />
                Download your PDF
              </a>
            </Button>
          ) : (
            <p className="text-[15px] text-muted-foreground">Use the download button in your email. This page&apos;s download works for 7 days after payment.</p>
          )}
          {order.canResend && (
            <Button variant="outline" size="lg" onClick={sendAgain} disabled={resend.busy}>
              <Mail size={18} aria-hidden="true" />
              {resend.busy ? "Sending…" : "Resend email"}
            </Button>
          )}
          {order.receipt && (
            <Button asChild variant="outline" size="lg">
              <a href={`/api/store/order/receipt?${q}`} rel="nofollow noreferrer">
                <Receipt size={18} aria-hidden="true" />
                Receipt
              </a>
            </Button>
          )}
        </div>
        <p role="status" className={resend.msg ? `mt-3 text-[14px] ${resend.bad ? "font-medium" : "text-muted-foreground"}` : "sr-only"}>
          {resend.msg}
        </p>
        {order.canDownload && order.downloadsLeft < 10 && <p className="mt-3 text-[13px] text-muted-foreground">{order.downloadsLeft} downloads left in the next 24 hours.</p>}
        <Support email={order.supportEmail} ref_={order.ref} />
      </Panel>
    );
  }

  const words: Record<string, { h: string; p: string }> = {
    failed: { h: "Your payment didn't go through", p: "Nothing was charged for this order. You can try again from the product page." },
    cancelled: { h: "The payment was cancelled", p: "Nothing was charged for this order. You can try again from the product page." },
    expired: { h: "This checkout expired", p: "Nothing was charged for this order. You can start again from the product page." },
    refunded: { h: "This order was refunded", p: "The payment was returned, so the download is no longer available." },
    disputed: { h: "This payment is under review", p: "A dispute was opened with the bank, so downloads are paused until it is settled." },
  };
  const w = words[order.state] ?? words.failed;
  return (
    <Panel>
      <XCircle size={36} className="text-muted-foreground" aria-hidden="true" />
      <h1 className="mt-5 text-[28px] font-semibold leading-tight sm:text-[34px]">{w.h}</h1>
      <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">{w.p}</p>
      <Facts order={order} />
      {["failed", "cancelled", "expired"].includes(order.state) && (
        <div className="mt-6">
          <Button asChild variant="lime" size="lg">
            <Link href={order.product.url}>Try again</Link>
          </Button>
        </div>
      )}
      <Support email={order.supportEmail} ref_={order.ref} />
    </Panel>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-2xl rounded-[1.6rem] border border-foreground/10 bg-card p-6 shadow-[0_24px_60px_-40px_rgb(0_0_0/.45)] sm:p-10">{children}</div>;
}

function Facts({ order }: { order: BuyerOrder }) {
  const rows = [
    { k: "Product", v: order.product.title },
    { k: "Amount", v: order.amount },
    { k: "Order reference", v: order.ref },
    { k: "Status", v: order.statusLabel },
    { k: "Email", v: order.email },
    ...(order.state === "paid" ? [{ k: "Email delivery", v: order.delivery.sentAt ? `${order.delivery.label}, ${fmt(order.delivery.sentAt)}` : order.delivery.label }] : []),
    ...(order.paidAt ? [{ k: "Paid", v: fmt(order.paidAt) }] : []),
  ];
  return (
    <dl className="mt-6 divide-y divide-foreground/10 rounded-2xl border border-foreground/10 text-[15px]">
      {rows.map((r) => (
        <div key={r.k} className="flex items-start justify-between gap-4 px-4 py-3">
          <dt className="text-muted-foreground">{r.k}</dt>
          <dd className="min-w-0 break-words text-right font-medium">{r.v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Support({ email, ref_ }: { email?: string; ref_?: string }) {
  if (!email) return null;
  return (
    <p className="mt-8 text-[14px] leading-relaxed text-muted-foreground">
      Need help? Write to{" "}
      <a className="underline underline-offset-2" href={`mailto:${email}${ref_ ? `?subject=${encodeURIComponent(`Order ${ref_}`)}` : ""}`}>
        {email}
      </a>
      {ref_ ? ` with your order reference ${ref_}.` : "."}
    </p>
  );
}
