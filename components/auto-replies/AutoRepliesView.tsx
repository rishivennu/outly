"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { api } from "@/lib/client/api";
import { ruleTitle, type HitView, type RuleView } from "@/lib/auto-replies/core";
import { Funnel } from "@/components/ui/stacks/Funnel";
import type { AutoRepliesHome } from "@/lib/auto-replies/store";
import { cn } from "@/lib/utils";
import { CARD, SMALL_BTN, StatusText, When } from "@/components/agent/bits";
import { RuleBuilder } from "./RuleBuilder";
import { arApi, errWords, Toggle } from "./parts";
import { Overview } from "./Overview";

/** R1455: keyword auto-replies. The list of rules with what they sent, the builder, and the latest answers. R1464: its own
 * studio section, with the dashboard (Overview) on top and, on wide screens, the latest answers beside the rules. */

const HIT_LABEL: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "idle" }> = {
  pending: { label: "Waiting", tone: "idle" },
  sending: { label: "Sending", tone: "idle" },
  sent: { label: "Sent", tone: "ok" },
  failed: { label: "Not sent", tone: "bad" },
  expired: { label: "Too late", tone: "warn" },
  skipped: { label: "Skipped", tone: "warn" },
};

function hitParts(h: HitView): string {
  const parts: string[] = [];
  if (h.dmStatus === "sent") parts.push("message sent");
  if (h.replyStatus === "sent") parts.push("public reply posted");
  if (h.dmStatus === "unknown" || h.replyStatus === "unknown") parts.push("Instagram did not confirm one part");
  if (h.clicks > 0) parts.push(h.clicks === 1 ? "button tapped" : `button tapped ${h.clicks} times`);
  return parts.join(", ");
}

function postLine(r: RuleView): string {
  if (r.postMode === "any") return "Any post or reel";
  if (r.postMode === "next") return r.mediaId ? `Next post: ${r.mediaTitle || "found"}` : "Your next post (waiting for it)";
  return r.mediaTitle ? `Post: ${r.mediaTitle}` : "One post";
}

export function AutoRepliesView({ initial, canEdit }: { initial: AutoRepliesHome | null; canEdit: boolean }) {
  const toast = useToast();
  const [home, setHome] = useState<AutoRepliesHome | null>(initial);
  const [problem, setProblem] = useState(false);
  const [editing, setEditing] = useState<RuleView | "new" | null>(null);
  const [removing, setRemoving] = useState<RuleView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setHome(await api<AutoRepliesHome>("/api/auto-replies"));
      setProblem(false);
    } catch {
      setProblem(true);
    }
  }, []);
  useEffect(() => {
    if (!initial) void refresh();
  }, [initial, refresh]);
  // New answers show up while the page is open.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  if (!home)
    return (
      <div className="page-frame pb-20">
        <Header canCreate={false} onCreate={() => {}} />
        <p className={cn(CARD, "mt-6 text-sm text-muted-foreground")} role="status">
          {problem ? "Auto-replies can't load right now. Try again in a minute." : "Loading"}
        </p>
      </div>
    );

  const { access, accounts, rules, hits } = home;
  const real = accounts.filter((a) => !a.practice);
  const canCreate = canEdit && access.allowed && real.length > 0;
  const byId = new Map(rules.map((r) => [r.id, r]));
  const handle = (id: string) => accounts.find((a) => a.id === id)?.username ?? "Instagram";

  const setActive = async (r: RuleView, active: boolean) => {
    setBusy(r.id);
    try {
      const { rule } = await arApi<{ rule: RuleView }>(`/api/auto-replies/${r.id}`, { method: "PATCH", json: { active } });
      setHome((h) => (h ? { ...h, rules: h.rules.map((x) => (x.id === rule.id ? rule : x)) } : h));
      toast(active ? "Auto-reply on." : "Auto-reply off. Nothing more is sent for it.", "ok");
    } catch (e) {
      toast(errWords(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(removing.id);
    try {
      await arApi(`/api/auto-replies/${removing.id}`, { method: "DELETE" });
      setHome((h) => (h ? { ...h, rules: h.rules.filter((x) => x.id !== removing.id), hits: h.hits.filter((x) => x.ruleId !== removing.id) } : h));
      toast("Auto-reply deleted.", "ok");
      setRemoving(null);
    } catch (e) {
      toast(errWords(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const onSaved = (rule: RuleView) => {
    setHome((h) => (h ? { ...h, rules: h.rules.some((x) => x.id === rule.id) ? h.rules.map((x) => (x.id === rule.id ? rule : x)) : [rule, ...h.rules] } : h));
    setEditing(null);
  };

  return (
    <div className="page-frame pb-20">
      <Header canCreate={canCreate} onCreate={() => setEditing("new")} />

      {!access.allowed && (
        <section className={cn(CARD, "mt-6")} aria-labelledby="ar-locked">
          <h2 id="ar-locked" className="text-[15px] font-semibold tracking-tight">{access.words}</h2>
          {access.lock === "plan" && (
            <Button asChild variant="lime" size="sm" className="mt-3">
              <Link href="/billing">See plans</Link>
            </Button>
          )}
        </section>
      )}
      {access.allowed && access.preview && <p className="mt-4 text-[13px] text-muted-foreground">Preview: only studios of super admins can use this until it is opened to every paid plan.</p>}
      {!canEdit && <p className="mt-4 text-[13px] text-muted-foreground">Only the owner or a manager can change auto-replies.</p>}

      {access.allowed && real.length === 0 && (
        <section className={cn(CARD, "mt-6")} aria-labelledby="ar-connect">
          <h2 id="ar-connect" className="text-[15px] font-semibold tracking-tight">Connect an Instagram account to set up auto-replies</h2>
          <p className="mt-1 text-sm text-muted-foreground">It needs a professional (creator or business) account.</p>
          <Button asChild variant="lime" size="sm" className="mt-3">
            <Link href="/accounts">Go to Accounts</Link>
          </Button>
        </section>
      )}

      {rules.length === 0 && access.allowed && real.length > 0 && (
        <section className={cn(CARD, "mt-6")} aria-labelledby="ar-empty">
          <h2 id="ar-empty" className="text-[15px] font-semibold tracking-tight">No auto-replies yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">When someone comments a word you pick, Outlly replies under the comment and sends them a message with your link.</p>
          {canCreate && (
            <Button variant="lime" size="sm" className="mt-3" onClick={() => setEditing("new")}>
              <Plus className="h-4 w-4" aria-hidden="true" /> New auto-reply
            </Button>
          )}
        </section>
      )}

      {access.allowed && home.summary && (rules.length > 0 || hits.length > 0) && <Overview summary={home.summary} />}

      <div className={cn("mt-4", rules.length > 0 && hits.length > 0 && "lg:grid lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:items-start lg:gap-4")}>
      {rules.length > 0 && (
        <section aria-labelledby="ar-rules" className="min-w-0">
        <h2 id="ar-rules" className="mb-3 mt-2 text-[15px] font-semibold tracking-tight">
          Your auto-replies <span className="font-normal text-muted-foreground">({rules.length})</span>
        </h2>
        <ul className="grid grid-cols-1 gap-3" aria-label="Auto-replies">
          {rules.map((r) => (
            <li key={r.id} className={CARD}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-[15px] font-semibold tracking-tight [overflow-wrap:anywhere]">{ruleTitle(r)}</h3>
                  <p className="mt-0.5 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
                    {handle(r.socialAccountId)} · {postLine(r)}
                  </p>
                </div>
                <Toggle on={r.active} onChange={(v) => void setActive(r, v)} label={`${ruleTitle(r)}: ${r.active ? "on" : "off"}`} disabled={!canEdit || busy === r.id || (!r.active && !access.allowed)} />
              </div>
              {r.keywords.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Keywords">
                  {r.keywords.map((k) => (
                    <li key={k} className="rounded-full bg-secondary/70 px-2.5 py-1 text-[12.5px] font-medium">{k}</li>
                  ))}
                </ul>
              )}
              <dl className="mt-3 grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-4">
                <Stat label="Matched" value={r.stats.matched} />
                <Stat label="Messages" value={r.stats.dms} />
                <Stat label="Public replies" value={r.stats.replies} />
                <Stat label="Button taps" value={r.stats.clicks} />
              </dl>
              {/* R1456: where answered comments go, from the match to the message to a tap on its button. */}
              {r.stats.matched > 0 && (
                <Funnel
                  className="mt-4"
                  title="From comment to tap"
                  stages={[
                    { label: "Matched", value: r.stats.matched },
                    { label: "Messages", value: r.stats.dms },
                    { label: "Button taps", value: r.stats.clicks },
                  ]}
                  height={132}
                  unit=""
                  summaryLabel="matched to tapped"
                  label={`${ruleTitle(r)}: from comment to tap`}
                />
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {canEdit && (
                  <>
                    <button type="button" className={SMALL_BTN} onClick={() => setEditing(r)} disabled={!access.allowed}>Edit</button>
                    <button type="button" className={SMALL_BTN} onClick={() => setRemoving(r)}>Delete</button>
                  </>
                )}
                {r.stats.failed > 0 && <span className="text-[12.5px] text-muted-foreground">{r.stats.failed} not sent</span>}
                {r.stats.lastAt && (
                  <span className="text-[12.5px] text-muted-foreground">
                    Last match <When at={r.stats.lastAt} />
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
        </section>
      )}

      {hits.length > 0 && (
        <section className={cn("min-w-0", rules.length > 0 && "mt-6 lg:mt-0")} aria-labelledby="ar-latest">
          <h2 id="ar-latest" className="mb-3 mt-2 text-[15px] font-semibold tracking-tight">Latest answers</h2>
          <ul className={cn(CARD, "grid grid-cols-1 gap-2")}>
            {hits.map((h) => {
              const s = HIT_LABEL[h.status] ?? HIT_LABEL.pending;
              const rule = byId.get(h.ruleId);
              const parts = hitParts(h);
              return (
                <li key={h.id} className="rounded-2xl bg-secondary/40 px-3 py-2.5 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                      {h.fromName || "Someone"}
                      {rule && <span className="font-normal text-muted-foreground"> · {ruleTitle(rule)}</span>}
                    </span>
                    <span className="flex items-center gap-2 text-muted-foreground">
                      <StatusText tone={s.tone} label={s.label} className="text-[12.5px]" />
                      <When at={h.at} className="text-[12px]" />
                    </span>
                  </div>
                  {parts && <p className="mt-0.5 text-muted-foreground">{parts}</p>}
                  {h.error && h.status !== "sent" && <p className="mt-0.5 text-muted-foreground [overflow-wrap:anywhere]">{h.error}</p>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      </div>

      {editing && (
        <RuleBuilder
          open
          onOpenChange={(o) => !o && setEditing(null)}
          rule={editing === "new" ? null : editing}
          accounts={real}
          onSaved={onSaved}
        />
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Delete this auto-reply?"
        body="It stops answering comments. Messages and replies already sent stay on Instagram."
        confirmLabel="Delete"
        busy={!!removing && busy === removing.id}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-2xl bg-secondary/40 px-3 py-2">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="text-[15px] font-semibold tabular-nums">{value.toLocaleString()}</dd>
    </div>
  );
}

function Header({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return (
    <header className="mt-8 flex flex-wrap items-end justify-between gap-4 lg:mt-12">
      <div className="min-w-0">
        <h1 className="display st-title">Auto-replies</h1>
        <p className="mt-2 text-[14px] text-muted-foreground pwa:hidden">Comment keywords that reply and send a message on Instagram. No monthly limit on paid plans.</p>
      </div>
      {canCreate && (
        <Button variant="lime" onClick={onCreate}>
          <Plus className="h-4 w-4" aria-hidden="true" /> New auto-reply
        </Button>
      )}
    </header>
  );
}
