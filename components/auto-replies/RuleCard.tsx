"use client";
import { useId, useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown, CircleAlert, CircleCheck, CirclePause, Copy, ExternalLink, Lock, PencilLine, ScrollText, Trash2, type LucideIcon } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PopMenu, type PopMenuItem } from "@/components/shared/PopMenu";
import { ruleTitle, type RuleView } from "@/lib/auto-replies/core";
import { ruleFlow, stageRate, type HealthView, type RuleHealth } from "@/lib/auto-replies/view-core";
import { cn } from "@/lib/utils";
import { SMALL_BTN, When } from "@/components/agent/bits";
import { Toggle } from "./parts";

/**
 * R1552 (12-21): one automation as a compact management card: who it answers for, what it listens to, its state and
 * switch, the four counts, the comment to tap flow with honest rates, and the rest (duplicate, rename, logs, delete)
 * in a more options menu. The counts are all time; the page header's range is for the dashboard above.
 */

export function postLine(r: Pick<RuleView, "postMode" | "mediaId" | "mediaTitle">): string {
  if (r.postMode === "any") return "Any post or reel";
  if (r.postMode === "next") return r.mediaId ? `Next post: ${r.mediaTitle || "found"}` : "Your next post (waiting for it)";
  return r.mediaTitle ? `Post: ${r.mediaTitle}` : "One post";
}

const STATE_ICON: Record<RuleHealth, LucideIcon> = { active: CircleCheck, paused: CirclePause, attention: CircleAlert, restricted: Lock };
const STATE_STYLE: Record<RuleHealth, string> = {
  active: "bg-lime text-[hsl(var(--lime-foreground))]",
  paused: "bg-secondary text-foreground",
  attention: "bg-warning/[0.16] text-warning-ink",
  restricted: "bg-secondary text-muted-foreground",
};

export function StateChip({ health }: { health: Pick<HealthView, "state" | "label"> }) {
  const Icon = STATE_ICON[health.state];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold hairline", STATE_STYLE[health.state])}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {health.label}
    </span>
  );
}

export function AccountAvatar({ username, avatar, size = 40 }: { username: string; avatar: string | null; size?: number }) {
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      {avatar ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={avatar} alt="" referrerPolicy="no-referrer" loading="lazy" className="h-full w-full rounded-full object-cover hairline" />
      ) : (
        <span className="grid h-full w-full place-items-center rounded-full bg-secondary text-[14px] font-semibold uppercase hairline">{username.replace(/^@/, "").slice(0, 1) || "?"}</span>
      )}
      <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-card p-[1px]">
        <PlatformOrb platform="instagram" size={14} />
      </span>
    </span>
  );
}

const KEYWORDS_SHOWN = 3;

export function RuleCard(p: {
  rule: RuleView;
  username: string;
  avatar: string | null;
  health: HealthView;
  canEdit: boolean;
  allowed: boolean;
  busy: boolean;
  onToggle: (on: boolean) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onRename: () => void;
  onLogs: () => void;
  onDelete: () => void;
}) {
  const { rule: r, health } = p;
  const [open, setOpen] = useState(false);
  const insights = useId();
  const title = ruleTitle(r);
  const flow = ruleFlow(r.stats);
  const replyRate = stageRate(r.stats.replies, r.stats.matched);
  const extra = r.keywords.length - KEYWORDS_SHOWN;
  const items: PopMenuItem[] = [
    { id: "logs", label: "View logs", icon: ScrollText, onSelect: p.onLogs },
    ...(p.canEdit
      ? [
          { id: "duplicate", label: "Duplicate (paused)", icon: Copy, disabled: !p.allowed || p.busy, onSelect: p.onDuplicate },
          { id: "rename", label: "Rename", icon: PencilLine, disabled: !p.allowed || p.busy, onSelect: p.onRename },
          { id: "delete", label: "Delete", icon: Trash2, danger: true, disabled: p.busy, onSelect: p.onDelete },
        ]
      : []),
  ];
  return (
    <li className="glass flex min-w-0 flex-col rounded-[24px] p-4 sm:p-5" data-rule={r.id}>
      <div className="flex items-start gap-3">
        <AccountAvatar username={p.username} avatar={p.avatar} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] font-semibold tracking-tight" title={title}>{title}</h3>
          <p className="mt-0.5 truncate text-[12.5px] text-muted-foreground">
            {p.username} · {postLine(r)}
          </p>
        </div>
        <Toggle on={r.active} onChange={(v) => p.onToggle(v)} label={`${title}: ${r.active ? "on" : "off"}`} disabled={!p.canEdit || p.busy || (!r.active && !p.allowed)} />
        <PopMenu label={`More options for ${title}`} items={items} className="-mr-2 -mt-1.5" />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <StateChip health={health} />
        {r.keywords.length ? (
          <ul className="contents" aria-label="Keywords">
            {r.keywords.slice(0, KEYWORDS_SHOWN).map((k) => (
              <li key={k} className="max-w-[12rem] truncate rounded-full bg-secondary/70 px-2.5 py-1 text-[12px] font-medium">{k}</li>
            ))}
            {extra > 0 && <li className="rounded-full px-1.5 py-1 text-[12px] text-muted-foreground">+{extra} more</li>}
          </ul>
        ) : (
          <span className="rounded-full bg-secondary/70 px-2.5 py-1 text-[12px] font-medium">Any comment</span>
        )}
      </div>
      {health.cause === "failures" && health.why && <p className="mt-2 text-[12.5px] text-warning-ink">{health.why}</p>}
      {health.cause === "account" && health.fix && (
        <p className="mt-2 text-[12.5px] text-muted-foreground">
          Account signed out.{" "}
          <Link href={health.fix.href} className="font-medium text-foreground underline underline-offset-4">{health.fix.label}</Link>
        </p>
      )}

      <dl className="mt-4 grid grid-cols-4 gap-1.5 text-center">
        {[
          ["Matched", r.stats.matched],
          ["Messages", r.stats.dms],
          ["Replies", r.stats.replies],
          ["Taps", r.stats.clicks],
        ].map(([label, value]) => (
          <div key={label as string} className="min-w-0 rounded-2xl bg-secondary/40 px-1.5 py-2">
            <dt className="truncate text-[11.5px] text-muted-foreground">{label}</dt>
            <dd className="text-[15px] font-semibold tabular-nums">{(value as number).toLocaleString("en-US")}</dd>
          </div>
        ))}
      </dl>

      {/* R1552: the compact flow replaces the tall funnel. A rate with nothing before it reads "Not available yet", never 0% or 100%. */}
      <ol className="mt-3 flex items-stretch gap-1" aria-label={`${title}: from comment to tap`}>
        {flow.map((s, i) => (
          <li key={s.label} className="flex min-w-0 flex-1 items-center gap-1">
            {i > 0 && <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-[11.5px] text-muted-foreground">{s.label}</p>
              <p className="text-[13px] font-semibold tabular-nums">
                {s.value === null ? "Not counted" : s.value.toLocaleString("en-US")}
                {i > 0 && <span className="ml-1 text-[11.5px] font-medium text-muted-foreground">{s.rate === null ? "(rate not available yet)" : `(${s.rate}%)`}</span>}
              </p>
              {i > 0 && (
                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
                  <span className="block h-full rounded-full bg-lime" style={{ width: `${s.rate ?? 0}%` }} />
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
        <span className="mr-auto text-[12px] text-muted-foreground">{r.stats.lastAt ? <>Last triggered <When at={r.stats.lastAt} /></> : "Not triggered yet"}</span>
        <button type="button" className={SMALL_BTN} aria-expanded={open} aria-controls={insights} onClick={() => setOpen((o) => !o)}>
          Insights
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
        </button>
        {p.canEdit && (
          <button type="button" className={SMALL_BTN} onClick={p.onEdit} disabled={!p.allowed}>
            <PencilLine className="h-3.5 w-3.5" aria-hidden="true" /> Edit
          </button>
        )}
      </div>
      <div id={insights} hidden={!open}>
        {open && (
          <dl className="mt-3 grid gap-1.5 rounded-2xl bg-secondary/40 p-3 text-[12.5px]">
            <Insight term="Public replies" value={replyRate === null ? `${r.stats.replies.toLocaleString("en-US")} posted` : `${r.stats.replies.toLocaleString("en-US")} posted, ${replyRate}% of matched comments`} />
            <Insight term="Button taps" value={typeof r.stats.tapped === "number" ? `${r.stats.clicks.toLocaleString("en-US")} in all, from ${r.stats.tapped.toLocaleString("en-US")} ${r.stats.tapped === 1 ? "person" : "people"}` : `${r.stats.clicks.toLocaleString("en-US")} in all`} />
            <Insight term="Not sent" value={r.stats.failed ? `${r.stats.failed.toLocaleString("en-US")} answers` : "None"} />
            <Insight term="Counted" value="Since this automation was made" />
            {r.mediaUrl && (
              <div className="pt-1">
                <a href={r.mediaUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 font-medium underline underline-offset-4">
                  Open the post on Instagram <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            )}
          </dl>
        )}
      </div>
    </li>
  );
}

function Insight({ term, value }: { term: string; value: string }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-2">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}
