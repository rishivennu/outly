"use client";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import type { InboxStatus } from "@/lib/agent/types";
import type { InboxItemView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText, PracticeTag, SMALL_BTN, StatusText, When } from "./bits";
import { INBOX_TABS, isUnconfirmedAnswer, platformName, resendPlan, RISK_LABEL, RISK_TONE } from "./agent-core";

type SyncResult = { added: number; drafted: number; escalated: number; sent: number; problems: { platform: string; message: string }[] };

/** Comments and DMs the agent has looked at, by what happened to them. Sync reads new ones on request only. */
export function InboxPanel({ canDecide }: { canDecide: boolean }) {
  const toast = useToast();
  const [status, setStatus] = useState<InboxStatus>("new");
  const [items, setItems] = useState<InboxItemView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [sync, setSync] = useState<SyncResult | null>(null);

  const load = useCallback(async (st: InboxStatus, cursor?: string) => {
    try {
      const r = await agentApi<{ items: InboxItemView[]; next: string | null }>(`/api/agent/inbox?status=${st}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      setItems((old) => (cursor && old ? [...old, ...r.items] : r.items));
      setNext(r.next);
      setProblem(null);
    } catch (e) {
      setProblem(errText(e));
      if (!cursor) setItems([]);
    }
  }, []);

  useEffect(() => {
    setItems(null);
    void load(status);
  }, [status, load]);

  const runSync = async () => {
    setSyncing(true);
    try {
      const r = await agentApi<SyncResult>("/api/agent/inbox/sync", { method: "POST" });
      setSync(r);
      void load(status);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setSyncing(false);
    }
  };

  const replace = (it: InboxItemView) => setItems((xs) => (xs ?? []).map((x) => (x.id === it.id ? it : x)).filter((x) => x.status === status));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Inbox status" className="scrollbar-none flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {INBOX_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={status === t.id} onClick={() => setStatus(t.id)} className={cn(SMALL_BTN, "shrink-0", status === t.id ? "bg-foreground text-background [@media(hover:hover)]:hover:bg-foreground/90" : "text-muted-foreground")}>
              {t.label}
            </button>
          ))}
        </div>
        <Button variant="subtle" size="sm" onClick={runSync} disabled={syncing}>
          <RefreshCw className={cn("h-4 w-4", syncing && "motion-safe:animate-spin")} aria-hidden />
          {syncing ? "Syncing…" : "Sync"}
        </Button>
      </div>

      {sync && (
        <div role="status" className="mt-3 rounded-2xl bg-secondary/40 p-3 text-[13px] hairline">
          <p>{sync.added} new · {sync.drafted} drafted · {sync.escalated} sent to you · {sync.sent} replied</p>
          {sync.problems.map((p, i) => (
            <p key={i} className="mt-1 text-warning-ink">{platformName(p.platform)}: {p.message}</p>
          ))}
        </div>
      )}

      {problem && <p className="mt-3 text-sm text-destructive">{problem}</p>}
      {items === null && <p className="mt-3 text-sm text-muted-foreground">Loading…</p>}
      {items && items.length === 0 && !problem && <p className="mt-3 text-sm text-muted-foreground">Nothing here.</p>}
      <ul className="mt-3 grid grid-cols-1 gap-2">
        {items?.map((it) => <InboxRow key={it.id} it={it} canDecide={canDecide} onItem={replace} />)}
      </ul>
      {next && (
        <button type="button" className={cn(SMALL_BTN, "mt-3")} onClick={() => load(status, next)}>Load more</button>
      )}
    </div>
  );
}

function InboxRow({ it, canDecide, onItem }: { it: InboxItemView; canDecide: boolean; onItem: (it: InboxItemView) => void }) {
  const toast = useToast();
  const [text, setText] = useState(it.draft ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [askResend, setAskResend] = useState(false);
  const open = ["new", "drafted", "awaiting_approval", "escalated", "failed"].includes(it.status);
  const plan = resendPlan(it);

  const act = async (what: "send" | "resolve" | "ignore", confirmResend = false) => {
    setBusy(what);
    try {
      const body = what === "send" ? (confirmResend ? { text: text.trim(), confirmResend: true } : { text: text.trim() }) : {};
      const r = await agentApi<{ item: InboxItemView; practice?: boolean }>(`/api/agent/inbox/${encodeURIComponent(it.id)}/${what}`, { method: "POST", json: body });
      setAskResend(false);
      if (what === "send") toast(r.item.status === "replied" ? (r.practice ? "Replied on the practice account. Nothing went to a real platform." : "Reply sent.") : "Saved. The reply has not gone out yet.", r.item.status === "replied" ? "ok" : "info");
      onItem(r.item);
    } catch (e) {
      // The server knows of a send it could not confirm: a failed one gets the resend question, any other may still be in flight.
      if (what === "send" && !confirmResend && isUnconfirmedAnswer(e)) {
        const known = resendPlan({ unconfirmed: true, platform: it.platform, status: it.status });
        if (known.canSend) setAskResend(true);
        else toast(known.warn!, "error");
      } else toast(errText(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const send = () => (plan.confirm ? setAskResend(true) : void act("send"));

  return (
    <li className="rounded-[20px] bg-secondary/40 p-3 hairline">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <PlatformGlyph platform={it.platform} className="h-4 w-4" />
        <span className="font-semibold">{it.author ?? (it.kind === "dm" ? "Message" : "Comment")}</span>
        <span className="text-muted-foreground">{it.kind === "dm" ? "DM" : "Comment"} · <When at={it.createdAt} /></span>
        {it.risk && <StatusText tone={RISK_TONE[it.risk]} label={RISK_LABEL[it.risk]} className="ml-auto" />}
        {it.practice && <PracticeTag />}
      </div>
      {it.text && <p className="mt-1.5 text-sm [overflow-wrap:anywhere]">{it.text}</p>}
      {it.category && <p className="mt-1 text-[12px] text-muted-foreground">Looks like: {it.category.replace(/_/g, " ")}</p>}
      {plan.warn && <p role="status" className="mt-2 text-[13px] font-medium text-warning-ink">{plan.warn}</p>}
      {it.status === "replied" && it.replyText && <p className="mt-2 rounded-2xl bg-background/60 px-3 py-2 text-[13px]">You replied: {it.replyText}</p>}
      {open && canDecide && it.status !== "awaiting_approval" && (
        <div className="mt-2 grid grid-cols-1 gap-2">
          {plan.canSend && <Textarea aria-label="Reply" rows={2} maxLength={2200} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a reply" />}
          <div className="flex flex-wrap gap-2">
            {plan.canSend && <Button variant="primary" size="sm" disabled={!text.trim() || !!busy} onClick={send}>{busy === "send" ? "Sending…" : plan.sendLabel}</Button>}
            <button type="button" className={SMALL_BTN} disabled={!!busy} onClick={() => act("resolve")}>Mark done</button>
            <button type="button" className={SMALL_BTN} disabled={!!busy} onClick={() => act("ignore")}>Ignore</button>
          </div>
        </div>
      )}
      {it.status === "awaiting_approval" && <p className="mt-2 text-[13px] text-muted-foreground">The draft is waiting in Approvals.</p>}
      {open && !canDecide && <p className="mt-2 text-[13px] text-muted-foreground">Only the owner or a manager can reply from here.</p>}
      <ConfirmDialog
        open={askResend}
        onOpenChange={(o) => busy !== "send" && setAskResend(o)}
        title="Send this reply again?"
        body={resendPlan({ unconfirmed: true, platform: it.platform, status: "failed" }).warn!}
        confirmLabel="Send again"
        cancelLabel="Don't send"
        tone="primary"
        busy={busy === "send"}
        onConfirm={() => void act("send", true)}
      />
    </li>
  );
}
