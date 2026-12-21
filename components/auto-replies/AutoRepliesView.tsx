"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Plus, RefreshCw, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Sheet } from "@/components/shared/Sheet";
import { ScopePicker } from "@/components/shared/ScopePicker";
import { useToast } from "@/components/shared/Toast";
import { api } from "@/lib/client/api";
import { LIMITS, ruleTitle, SUMMARY_RANGES, type RuleView, type SummaryRange } from "@/lib/auto-replies/core";
import { copyName, isRuleFilter, radioStep, isRuleSort, matchesFilter, matchesQuery, RULE_FILTER_LABEL, RULE_FILTERS, RULE_SORT_LABEL, RULE_SORTS, ruleHealth, sortRules, type RuleFilter, type RuleSort } from "@/lib/auto-replies/view-core";
import { ALL_SCOPE, scopeGroups, validScope } from "@/lib/scope-core";
import type { AutoRepliesHome } from "@/lib/auto-replies/store";
import { cn } from "@/lib/utils";
import { CARD, SMALL_BTN } from "@/components/agent/bits";
import { RuleBuilder } from "./RuleBuilder";
import { arApi, errWords } from "./parts";
import { Overview, RangePicker } from "./Overview";
import { RuleCard } from "./RuleCard";
import { ActivityPanel } from "./ActivityPanel";

/** R1455: keyword auto-replies. The list of rules with what they sent, the builder, and the latest answers. R1464: its own
 * studio section, with the dashboard (Overview) on top and, on wide screens, the latest answers beside the rules.
 * R1552 (12-21): the redesign. A compact header (account, range, refresh, New automation), four KPI cards and the
 * activity chart, then the management workspace: filter pills, search and sort over compact automation cards, and a
 * Recent activity panel that folds away. Switches are optimistic and roll back when the server says no; duplicates
 * start paused; deleting asks first. The account choice narrows the server read (?account=), never only the screen. */

const UI_KEY = "outlly:ar-ui";
const PANEL_KEY = "outlly:ar-activity";
type Ui = { filter: RuleFilter; sort: RuleSort; q: string; range: SummaryRange };
const UI_DEFAULT: Ui = { filter: "all", sort: "recent", q: "", range: 7 };

function readUi(): Ui {
  try {
    const v = JSON.parse(sessionStorage.getItem(UI_KEY) ?? "{}") as Partial<Ui>;
    return {
      filter: isRuleFilter(v.filter) ? v.filter : "all",
      sort: isRuleSort(v.sort) ? v.sort : "recent",
      q: typeof v.q === "string" ? v.q.slice(0, 80) : "",
      range: (SUMMARY_RANGES as readonly number[]).includes(v.range as number) ? (v.range as SummaryRange) : 7,
    };
  } catch {
    return UI_DEFAULT;
  }
}

const homeUrl = (account: string | null, hits?: number) => {
  const q = new URLSearchParams();
  if (account) q.set("account", account);
  if (hits) q.set("hits", String(hits));
  const s = q.toString();
  return `/api/auto-replies${s ? `?${s}` : ""}`;
};

export function AutoRepliesView({ initial, canEdit }: { initial: AutoRepliesHome | null; canEdit: boolean }) {
  const toast = useToast();
  const [home, setHome] = useState<AutoRepliesHome | null>(initial);
  const [problem, setProblem] = useState(false);
  const [loading, setLoading] = useState(false);
  const [account, setAccount] = useState<string | null>(initial?.account ?? null);
  const [ui, setUi] = useState<Ui>(UI_DEFAULT);
  const [panel, setPanel] = useState(true);
  const [logsOf, setLogsOf] = useState<string | null>(null);
  const [hitsWanted, setHitsWanted] = useState<number | undefined>(undefined);
  const [editing, setEditing] = useState<RuleView | "new" | null>(null);
  const [removing, setRemoving] = useState<RuleView | null>(null);
  const [renaming, setRenaming] = useState<RuleView | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const panelRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  // Only the newest read may land: a slow poll or the read for the account picked before never overwrites this one.
  const seq = useRef(0);
  const busyRef = useRef(0);
  // R1552 review: a change (switch, copy, delete) made while a read is out makes that read stale. Its answer is not
  // shown; the read is asked again once every change has its answer, so the account picked is never left on old data.
  const changes = useRef(0);
  const again = useRef<[string | null, number | undefined, boolean] | null>(null);

  // The filters, sort, search and range survive a visit to another page and back (this tab only); read after mount.
  useEffect(() => {
    setUi(readUi());
    try {
      setPanel(localStorage.getItem(PANEL_KEY) !== "closed");
    } catch {}
    restored.current = true;
  }, []);
  useEffect(() => {
    if (!restored.current) return;
    try {
      sessionStorage.setItem(UI_KEY, JSON.stringify(ui));
    } catch {}
  }, [ui]);
  const setPanelOpen = (o: boolean) => {
    setPanel(o);
    try {
      localStorage.setItem(PANEL_KEY, o ? "open" : "closed");
    } catch {}
  };

  const refresh = useCallback(async function read(acct: string | null, hits?: number, quiet = false): Promise<void> {
    const n = ++seq.current;
    const at = changes.current;
    again.current = null; // this read is newer than any waiting to be asked again
    if (!quiet) setLoading(true);
    let rerun = false;
    try {
      const h = await api<AutoRepliesHome>(homeUrl(acct, hits));
      if (n !== seq.current) return; // a newer read is out; it lands instead
      if (changes.current !== at) {
        rerun = true;
        if (busyRef.current === 0) void read(acct, hits, quiet);
        else again.current = [acct, hits, quiet];
        return;
      }
      setHome(h);
      // The server says which account it really narrowed to (none when the id is not listed), and so does the address.
      setAccount(h.account ?? null);
      if (acct && !h.account) {
        const url = new URL(window.location.href);
        url.searchParams.delete("account");
        window.history.replaceState(window.history.state, "", url);
      }
      setProblem(false);
    } catch {
      if (n === seq.current) setProblem(true);
    } finally {
      // Only the newest read ends the wait, and not while it is being asked again.
      if (n === seq.current && !rerun) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!initial) void refresh(account);
    // The first read only; later reads are asked for by the controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // New answers show up while the page is open.
  useEffect(() => {
    // Not while a switch, copy or delete is on its way: its own answer comes first.
    const t = setInterval(() => document.visibilityState === "visible" && busyRef.current === 0 && void refresh(account, hitsWanted, true), 30_000);
    return () => clearInterval(t);
  }, [refresh, account, hitsWanted]);

  const pickAccount = (id: string) => {
    const next = id === ALL_SCOPE ? null : id;
    setAccount(next);
    setLogsOf(null);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("account", next);
    else url.searchParams.delete("account");
    window.history.replaceState(window.history.state, "", url);
    void refresh(next, hitsWanted);
  };

  const accounts = home?.accounts ?? [];
  const lost = home?.lost ?? [];
  const groups = useMemo(
    () => scopeGroups([...accounts, ...lost].filter((a) => !a.practice).map((a) => ({ id: a.id, platform: "instagram", label: a.username, avatar: a.avatar, sub: lost.some((l) => l.id === a.id) ? "Signed out" : "Instagram" })), { instagram: "Instagram" }, { allLabel: "All Instagram accounts", platforms: false }),
    [accounts, lost],
  );
  const lostIds = useMemo(() => new Set(lost.map((a) => a.id)), [lost]);
  const allowed = !!home?.access.allowed;
  const health = useMemo(() => new Map((home?.rules ?? []).map((r) => [r.id, ruleHealth(r, { allowed, lostAccounts: lostIds })])), [home?.rules, allowed, lostIds]);
  const who = (id: string | undefined) => {
    const a = [...accounts, ...lost].find((x) => x.id === id);
    return { username: a?.username ?? "Instagram", avatar: a?.avatar ?? null };
  };
  const counts = useMemo(() => {
    const c: Record<RuleFilter, number> = { all: 0, active: 0, paused: 0, attention: 0 };
    for (const h of health.values()) for (const f of RULE_FILTERS) if (matchesFilter(h.state, f)) c[f]++;
    return c;
  }, [health]);
  const visible = useMemo(() => {
    const rules = (home?.rules ?? []).filter((r) => matchesFilter(health.get(r.id)!.state, ui.filter) && matchesQuery(r, who(r.socialAccountId).username, ui.q));
    return sortRules(rules, ui.sort);
    // who reads the same lists as above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home?.rules, health, ui.filter, ui.q, ui.sort, accounts, lost]);

  if (!home)
    return (
      <div className="page-frame pb-20">
        <Header canCreate={false} onCreate={() => {}} />
        <p className={cn(CARD, "mt-6 text-sm text-muted-foreground")} role="status">
          {problem ? "Auto-replies can't load right now. Try again in a minute." : "Loading"}
        </p>
        {problem && (
          <Button variant="subtle" size="sm" className="mt-3" onClick={() => void refresh(account)}>
            Try again
          </Button>
        )}
      </div>
    );

  const { access, rules, hits } = home;
  const real = accounts.filter((a) => !a.practice);
  // Narrowed to one account, a new automation is for that account, so it has to be connected.
  const builderAccounts = account ? real.filter((a) => a.id === account) : real;
  const canCreate = canEdit && access.allowed && builderAccounts.length > 0;
  const byId = new Map(rules.map((r) => [r.id, r]));
  const lostWithRules = lost.filter((a) => rules.some((r) => r.socialAccountId === a.id));
  const mark = (id: string, on: boolean) => {
    busyRef.current = Math.max(0, busyRef.current + (on ? 1 : -1));
    if (on) changes.current++; // a read already on its way shows the state from before this change
    markSet(id, on);
    if (!on && busyRef.current === 0 && again.current) {
      const [a, h, q] = again.current;
      again.current = null;
      void refresh(a, h, q);
    }
  };
  const markSet = (id: string, on: boolean) => setBusy((s) => {
    const n = new Set(s);
    if (on) n.add(id);
    else n.delete(id);
    return n;
  });
  const putRule = (rule: RuleView) => setHome((h) => (h ? { ...h, rules: h.rules.some((x) => x.id === rule.id) ? h.rules.map((x) => (x.id === rule.id ? rule : x)) : [rule, ...h.rules] } : h));

  // Optimistic: the switch moves at once; the server's answer is the truth, and a refusal puts it back.
  const setActive = async (r: RuleView, active: boolean) => {
    mark(r.id, true);
    putRule({ ...r, active });
    try {
      const { rule } = await arApi<{ rule: RuleView }>(`/api/auto-replies/${r.id}`, { method: "PATCH", json: { active } });
      putRule(rule);
      toast(active ? "Automation on." : "Automation paused. Nothing more is sent for it.", "ok");
    } catch (e) {
      putRule(r);
      toast(errWords(e), "error");
    } finally {
      mark(r.id, false);
    }
  };

  const duplicate = async (r: RuleView) => {
    mark(r.id, true);
    try {
      const { rule } = await arApi<{ rule: RuleView }>("/api/auto-replies", {
        method: "POST",
        json: { socialAccountId: r.socialAccountId, name: copyName(r.name, ruleTitle(r), LIMITS.name), postMode: r.postMode, mediaId: r.postMode === "specific" ? r.mediaId : null, mediaTitle: r.postMode === "specific" ? r.mediaTitle : null, mediaUrl: r.postMode === "specific" ? r.mediaUrl : null, keywords: r.keywords, replies: r.replies, dmText: r.dmText, buttonLabel: r.buttonLabel, buttonUrl: r.buttonUrl, active: false },
      });
      putRule(rule);
      toast("Duplicated. The copy is paused until you switch it on.", "ok");
    } catch (e) {
      toast(errWords(e), "error");
    } finally {
      mark(r.id, false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    const r = removing;
    mark(r.id, true);
    try {
      await arApi(`/api/auto-replies/${r.id}`, { method: "DELETE" });
      setHome((h) => (h ? { ...h, rules: h.rules.filter((x) => x.id !== r.id), hits: h.hits.filter((x) => x.ruleId !== r.id) } : h));
      if (logsOf === r.id) setLogsOf(null);
      toast("Automation deleted.", "ok");
      setRemoving(null);
    } catch (e) {
      toast(errWords(e), "error");
    } finally {
      mark(r.id, false);
    }
  };

  const showLogs = (r: RuleView) => {
    setLogsOf(r.id);
    setPanelOpen(true);
    requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  };

  const onSaved = (rule: RuleView) => {
    // Narrowed to one account, a rule made for another belongs to a list that is not on screen.
    if (!account || rule.socialAccountId === account) putRule(rule);
    setEditing(null);
  };

  const filtered = ui.filter !== "all" || !!ui.q.trim();
  const showPanel = hits.length > 0 || rules.length > 0;

  return (
    <div className="page-frame pb-20" aria-busy={loading}>
      <Header
        canCreate={canCreate}
        onCreate={() => setEditing("new")}
        tools={
          <>
            {groups.reduce((n, g) => n + g.options.length, 0) > 2 && <ScopePicker groups={groups} value={validScope(groups, account)} onChange={pickAccount} label="Account" />}
            {access.allowed && (rules.length > 0 || hits.length > 0) && <RangePicker value={ui.range} onChange={(range) => setUi((u) => ({ ...u, range }))} />}
            <button type="button" aria-label="Refresh" onClick={() => void refresh(account, hitsWanted)} disabled={loading} className={cn(SMALL_BTN, "h-11 w-11 justify-center px-0")}>
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
            </button>
          </>
        }
      />

      {problem && <p className="mt-4 rounded-2xl bg-destructive/10 px-4 py-3 text-[13px] font-medium text-destructive hairline" role="alert">That refresh did not load. What you see is from the last read.</p>}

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
      {lostWithRules.length > 0 && (
        <p role="status" className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-warning/[0.12] px-4 py-3 text-[13px] text-warning-ink hairline">
          <span className="min-w-0 flex-1">
            Instagram signed out {lostWithRules.map((a) => a.username).join(", ")}. {lostWithRules.length === 1 ? "Its" : "Their"} automations can&apos;t send until you reconnect.
          </span>
          <Link href="/accounts" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Reconnect</Link>
        </p>
      )}

      {access.allowed && real.length === 0 && (
        <section className={cn(CARD, "mt-6")} aria-labelledby="ar-connect">
          <h2 id="ar-connect" className="text-[15px] font-semibold tracking-tight">Connect an Instagram account to set up auto-replies</h2>
          <p className="mt-1 text-sm text-muted-foreground">It needs a professional (creator or business) account.</p>
          <Button asChild variant="lime" size="sm" className="mt-3">
            <Link href="/accounts">Go to Accounts</Link>
          </Button>
        </section>
      )}

      {rules.length === 0 && !account && access.allowed && real.length > 0 && (
        <section className={cn(CARD, "mt-6")} aria-labelledby="ar-empty">
          <h2 id="ar-empty" className="text-[15px] font-semibold tracking-tight">No automations yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">When someone comments a word you pick, Outlly replies under the comment and sends them a message with your link.</p>
          {canCreate && (
            <Button variant="lime" size="sm" className="mt-3" onClick={() => setEditing("new")}>
              <Plus className="h-4 w-4" aria-hidden="true" /> New automation
            </Button>
          )}
        </section>
      )}

      {access.allowed && home.summary && (rules.length > 0 || hits.length > 0) && <Overview summary={home.summary} range={ui.range} />}

      {(rules.length > 0 || (account && access.allowed)) && (
        <section aria-labelledby="ar-rules" className="mt-6 min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 id="ar-rules" className="text-[15px] font-semibold tracking-tight">
              Automations <span className="font-normal text-muted-foreground">({visible.length.toLocaleString("en-US")}{filtered ? ` of ${rules.length.toLocaleString("en-US")}` : ""})</span>
            </h2>
            <div
              role="radiogroup"
              aria-label="Show"
              onKeyDown={(e) => {
                const n = radioStep(RULE_FILTERS, ui.filter, e.key);
                if (n === null) return;
                e.preventDefault();
                setUi((u) => ({ ...u, filter: n }));
                e.currentTarget.querySelector<HTMLElement>(`[data-v="${n}"]`)?.focus();
              }}
              className="scrollbar-none flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-full bg-secondary/60 p-1 hairline">
              {RULE_FILTERS.map((f) => {
                const on = ui.filter === f;
                return (
                  <button
                    key={f}
                    type="button"
                    role="radio"
                    data-v={f}
                    aria-checked={on}
                    tabIndex={on ? 0 : -1}
                    onClick={() => setUi((u) => ({ ...u, filter: f }))}
                    className={cn(
                      "inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-medium transition-colors duration-menu touch:min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
                      on ? "bg-lime text-[hsl(var(--lime-foreground))]" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
                    )}
                  >
                    {RULE_FILTER_LABEL[f]}
                    <span className="tabular-nums opacity-80">{counts[f]}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
              <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-full bg-secondary/60 px-3.5 hairline sm:max-w-[18rem]">
                <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="sr-only">Search automations</span>
                <input value={ui.q} onChange={(e) => setUi((u) => ({ ...u, q: e.target.value.slice(0, 80) }))} placeholder="Search automations" className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted-foreground" />
                {ui.q && (
                  <button type="button" aria-label="Clear search" onClick={() => setUi((u) => ({ ...u, q: "" }))} className="-mr-2 grid h-9 w-9 place-items-center rounded-full text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </label>
              <label className="inline-flex min-h-11 items-center gap-2 rounded-full bg-secondary/60 pl-3.5 pr-2 text-[13px] hairline">
                <span className="text-muted-foreground">Sort</span>
                <select value={ui.sort} onChange={(e) => isRuleSort(e.target.value) && setUi((u) => ({ ...u, sort: e.target.value as RuleSort }))} className="min-h-9 rounded-full bg-transparent pr-1 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {RULE_SORTS.map((s) => (
                    <option key={s} value={s}>
                      {RULE_SORT_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className={cn("mt-4 grid min-w-0 items-start gap-4", showPanel && panel && "lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]")}>
            <div className="min-w-0">
              {visible.length ? (
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,400px),1fr))] gap-3" aria-label="Automations">
                  {visible.map((r) => {
                    const w = who(r.socialAccountId);
                    return (
                      <RuleCard
                        key={r.id}
                        rule={r}
                        username={w.username}
                        avatar={w.avatar}
                        health={health.get(r.id)!}
                        canEdit={canEdit}
                        allowed={access.allowed}
                        busy={busy.has(r.id)}
                        onToggle={(v) => void setActive(r, v)}
                        onEdit={() => setEditing(r)}
                        onDuplicate={() => void duplicate(r)}
                        onRename={() => setRenaming(r)}
                        onLogs={() => showLogs(r)}
                        onDelete={() => setRemoving(r)}
                      />
                    );
                  })}
                </ul>
              ) : (
                <div className={cn(CARD, "text-sm text-muted-foreground")}>
                  <p>{rules.length ? "No automation matches these filters." : "This account has no automations yet."}</p>
                  {filtered && (
                    <button type="button" className={cn(SMALL_BTN, "mt-3")} onClick={() => setUi((u) => ({ ...u, filter: "all", q: "" }))}>
                      Clear filters
                    </button>
                  )}
                </div>
              )}
            </div>
            {showPanel && (
              <div ref={panelRef} className={cn("min-w-0", !panel && "lg:col-span-full lg:row-start-1")}>
                <ActivityPanel
                  hits={hits}
                  rules={byId}
                  accountName={(id) => who(id).username}
                  open={panel}
                  onOpenChange={setPanelOpen}
                  ruleFilter={logsOf}
                  onClearRule={() => setLogsOf(null)}
                  more={{
                    can: hits.length >= (hitsWanted ?? 30) && (hitsWanted ?? 30) < 100,
                    loading,
                    onMore: () => {
                      setHitsWanted(100);
                      void refresh(account, 100);
                    },
                  }}
                />
              </div>
            )}
          </div>
        </section>
      )}

      {editing && (
        <RuleBuilder
          open
          onOpenChange={(o) => !o && setEditing(null)}
          rule={editing === "new" ? null : editing}
          // The picked account comes first, so a new automation starts on the account in view.
          // Narrowed to one account, the builder works on that account only: its clash check and count read the rules on screen.
          accounts={builderAccounts}
          rules={rules}
          onSaved={onSaved}
        />
      )}
      {renaming && <RenameSheet rule={renaming} onClose={() => setRenaming(null)} onSaved={(r) => (putRule(r), setRenaming(null))} />}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Delete this automation?"
        body="It stops answering comments and its history here goes with it. Messages and replies already sent stay on Instagram."
        confirmLabel="Delete"
        busy={!!removing && busy.has(removing.id)}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

/** Rename only: the name is saved by the server before the card shows it. */
function RenameSheet({ rule, onClose, onSaved }: { rule: RuleView; onClose: () => void; onSaved: (r: RuleView) => void }) {
  const [name, setName] = useState(rule.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const { rule: saved } = await arApi<{ rule: RuleView }>(`/api/auto-replies/${rule.id}`, { method: "PATCH", json: { name: name.trim() } });
      onSaved(saved);
    } catch (err) {
      setError(errWords(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Sheet open onOpenChange={(o) => !o && !saving && onClose()} title="Rename automation" side="center" className="lg:top-0 lg:bottom-0 lg:my-auto lg:h-fit lg:w-[min(480px,calc(100vw-4rem))]">
      <form onSubmit={save} className="grid gap-3 pt-1">
        <div>
          <Label htmlFor="ar-rename">Name</Label>
          <Input id="ar-rename" value={name} maxLength={LIMITS.name} onChange={(e) => setName(e.target.value)} placeholder={ruleTitle({ ...rule, name: "" })} autoFocus />
          <p className="mt-1.5 text-[12.5px] text-muted-foreground">Left empty, the automation is named after its keywords.</p>
        </div>
        {error && <p role="alert" className="text-[13px] font-medium text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="subtle" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="lime" disabled={saving || name.trim() === rule.name.trim()}>
            {saving ? "Saving" : "Save name"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

function Header({ canCreate, onCreate, tools }: { canCreate: boolean; onCreate: () => void; tools?: React.ReactNode }) {
  return (
    <header className="mt-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 lg:mt-12">
      <div className="min-w-0">
        <h1 className="display st-title">Auto-replies</h1>
        <p className="mt-2 text-[14px] text-muted-foreground pwa:hidden">Turn comments into conversations, automatically.</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {tools}
        {canCreate && (
          <Button variant="lime" onClick={onCreate}>
            <Plus className="h-4 w-4" aria-hidden="true" /> New automation
          </Button>
        )}
      </div>
    </header>
  );
}
