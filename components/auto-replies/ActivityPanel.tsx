"use client";
import { useId, useMemo, useState } from "react";
import { ChevronDown, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import { ruleTitle, type HitView, type RuleView } from "@/lib/auto-replies/core";
import { ACTIVITY_FILTERS, DELIVERY_LABEL, DELIVERY_TONE, deliveryOf, hitActions, retryWords, type ActivityFilter, radioStep } from "@/lib/auto-replies/view-core";
import { cn } from "@/lib/utils";
import { SMALL_BTN, StatusText, When } from "@/components/agent/bits";

/**
 * R1552 (12-21): Recent activity, in place of "Latest answers". Each answered comment shows who, on which account, by
 * which automation, what was done and whether it was delivered (Delivered, Pending, Failed, Skipped); a tap opens what
 * was configured, when it went, why it did not and whether Outlly tries again. Filters by state and, from a card's
 * View logs, by automation. Folds away so the automations take the whole width.
 */

const FILTER_LABEL: Record<ActivityFilter, string> = { all: "All", ...DELIVERY_LABEL };

export function ActivityPanel(p: {
  hits: HitView[];
  rules: ReadonlyMap<string, RuleView>;
  accountName: (id: string | undefined) => string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  ruleFilter: string | null;
  onClearRule: () => void;
  more: { can: boolean; loading: boolean; onMore: () => void };
}) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const body = useId();
  const forRule = p.ruleFilter ? p.hits.filter((h) => h.ruleId === p.ruleFilter) : p.hits;
  const counts = useMemo(() => {
    const c: Record<ActivityFilter, number> = { all: forRule.length, delivered: 0, pending: 0, failed: 0, skipped: 0 };
    for (const h of forRule) c[deliveryOf(h.status)]++;
    return c;
  }, [forRule]);
  const shown = filter === "all" ? forRule : forRule.filter((h) => deliveryOf(h.status) === filter);
  const ruleName = p.ruleFilter ? p.rules.get(p.ruleFilter) : undefined;

  if (!p.open)
    return (
      <div className="glass flex min-h-14 flex-wrap items-center justify-between gap-2 rounded-[24px] px-4 py-2">
        <h2 className="text-[15px] font-semibold tracking-tight">
          Recent activity <span className="font-normal text-muted-foreground">({p.hits.length.toLocaleString("en-US")})</span>
        </h2>
        <button type="button" className={SMALL_BTN} aria-expanded={false} onClick={() => p.onOpenChange(true)}>
          <PanelRightOpen className="h-4 w-4" aria-hidden="true" /> Show
        </button>
      </div>
    );

  return (
    <section aria-labelledby="ar-activity" className="glass flex min-w-0 flex-col rounded-[24px] p-4 sm:p-5 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)]">
      <div className="flex items-center justify-between gap-2">
        <h2 id="ar-activity" className="text-[15px] font-semibold tracking-tight">
          Recent activity <span className="font-normal text-muted-foreground">({p.hits.length.toLocaleString("en-US")})</span>
        </h2>
        <button type="button" className={SMALL_BTN} aria-expanded aria-controls={body} onClick={() => p.onOpenChange(false)}>
          <PanelRightClose className="h-4 w-4" aria-hidden="true" /> Hide
        </button>
      </div>
      {ruleName && (
        <p className="mt-2 flex items-center gap-2 rounded-full bg-secondary/60 py-1 pl-3 pr-1 text-[12.5px] hairline">
          <span className="min-w-0 flex-1 truncate">Logs of {ruleTitle(ruleName)}</span>
          <button type="button" aria-label="Show every automation" onClick={p.onClearRule} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground touch:h-11 touch:w-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [@media(hover:hover)]:hover:bg-secondary">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </p>
      )}
      <div
        role="radiogroup"
        aria-label="Delivery"
        onKeyDown={(e) => {
          const n = radioStep(ACTIVITY_FILTERS, filter, e.key);
          if (n === null) return;
          e.preventDefault();
          setFilter(n);
          e.currentTarget.querySelector<HTMLElement>(`[data-v="${n}"]`)?.focus();
        }}
        className="scrollbar-none mt-3 flex gap-1 overflow-x-auto"
      >
        {ACTIVITY_FILTERS.map((f) => {
          const on = f === filter;
          return (
            <button
              key={f}
              type="button"
              role="radio"
              data-v={f}
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              onClick={() => setFilter(f)}
              className={cn(
                "inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12.5px] font-medium transition-colors duration-menu touch:min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
                on ? "bg-lime text-[hsl(var(--lime-foreground))]" : "bg-secondary/50 text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
              )}
            >
              {FILTER_LABEL[f]} <span className="tabular-nums opacity-80">{counts[f]}</span>
            </button>
          );
        })}
      </div>

      <div id={body} data-lenis-prevent className="-mx-1 mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1">
        {shown.length === 0 ? (
          <p className="rounded-2xl bg-secondary/40 px-3 py-4 text-[13px] text-muted-foreground">{forRule.length ? "Nothing in this state." : p.ruleFilter ? "This automation has not answered a comment yet." : "No answered comments yet. New ones show up here as they come in."}</p>
        ) : (
          <ul className="grid gap-1.5">
            {shown.map((h) => {
              const d = deliveryOf(h.status);
              const rule = p.rules.get(h.ruleId);
              const actions = hitActions(h);
              const expanded = openId === h.id;
              const name = h.fromName || "Someone";
              return (
                <li key={h.id} className="rounded-2xl bg-secondary/40 text-[13px]">
                  <button type="button" aria-expanded={expanded} aria-controls={`hit-${h.id}`} onClick={() => setOpenId(expanded ? null : h.id)} className="flex w-full items-start gap-2.5 rounded-2xl px-3 py-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-background text-[12px] font-semibold uppercase hairline" aria-hidden="true">{name.replace(/^@/, "").slice(0, 1)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate font-medium">{name}</span>
                        <When at={h.at} className="shrink-0 text-[12px] text-muted-foreground" />
                      </span>
                      <span className="block truncate text-[12px] text-muted-foreground">
                        {p.accountName(h.socialAccountId)}
                        {rule ? ` · ${ruleTitle(rule)}` : ""}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <StatusText tone={DELIVERY_TONE[d]} label={DELIVERY_LABEL[d]} className="text-[12px] font-medium" />
                        {actions[0] && <span className="min-w-0 truncate text-[12px] text-muted-foreground">{actions.join(", ")}</span>}
                      </span>
                    </span>
                    <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none", expanded && "rotate-180")} aria-hidden="true" />
                  </button>
                  {expanded && (
                    <dl id={`hit-${h.id}`} className="grid gap-1.5 border-t border-border/50 px-3 pb-3 pt-2.5 text-[12.5px]">
                      <Row term="Comment" value="Outlly answers the comment but does not keep its text." />
                      {rule && rule.replies.length > 0 && <Row term="Public reply" value={rule.replies.length === 1 ? rule.replies[0]! : `One of ${rule.replies.length} versions, picked at random`} />}
                      {rule && rule.dmText && <Row term="Message" value={rule.dmText} />}
                      {rule && rule.buttonLabel && <Row term="Button" value={`${rule.buttonLabel}: ${rule.buttonUrl}`} />}
                      {rule && <Row term="" value="As this automation reads now; an edit after this answer changes what is shown here." muted />}
                      <Row term="Delivered" value={h.sentAt ? null : d === "delivered" ? "Time not recorded" : "Not delivered"} at={h.sentAt ?? null} />
                      {h.error && d !== "delivered" && <Row term="Why" value={h.error} />}
                      <Row term="Retry" value={retryWords(h)} />
                    </dl>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {p.more.can && (
          <button type="button" className={cn(SMALL_BTN, "mt-3 w-full justify-center")} disabled={p.more.loading} onClick={p.more.onMore}>
            {p.more.loading ? "Loading" : "View all recent activity"}
          </button>
        )}
      </div>
    </section>
  );
}

function Row({ term, value, at, muted }: { term: string; value: string | null; at?: string | null; muted?: boolean }) {
  return (
    <div className="grid grid-cols-[5.5rem_1fr] gap-2">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className={cn("min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]", muted ? "text-[12px] text-muted-foreground" : "font-medium")}>{at ? <When at={at} long /> : value}</dd>
    </div>
  );
}
