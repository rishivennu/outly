"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, ShieldCheck } from "lucide-react";
import { SmartActionButton } from "@/components/shared/validation/SmartActionButton";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { PLATFORMS, type Platform } from "@/lib/domain";
import type { ChangeLine, OperationView, TaskView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText, SectionTitle, SMALL_BTN, StatusText } from "./bits";
import { platformName, TONE_DOT } from "./agent-core";
import { approveView, blockedLine, changeStatus, codeLabel, countRows, fieldLabel, isEditableRow, reapproveText, reviewGroups, unsavedIssues, type ApproveMiss, type ReviewGroup } from "./task-card-core";

const isPlatform = (p: string | null): p is Platform => !!p && (PLATFORMS as readonly string[]).includes(p);
const FIELD = "w-full min-w-0 resize-y rounded-xl bg-background px-3 py-2 text-[16px] leading-6 text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60 sm:text-[14px]";
const fieldId = (rowId: string) => `agent-caption-${rowId}`;
const PAGE = 20;

type Props = {
  task: TaskView;
  op: OperationView;
  busy: string | null;
  locked: string | null;
  lockedLabel: string;
  status: React.ReactNode;
  asked: React.ReactNode;
  miss: ApproveMiss | null;
  missId: string | undefined;
  missLine: React.ReactNode;
  onLocked: () => void;
  onApprove: () => void;
  onRetry: () => void;
  onCancel: () => void;
  /** Opens the access sheet for posts held back on accounts the agent may not use yet. */
  onAccess: (() => void) | null;
  /** The task after an edit: the preview's totals and version move with it. */
  onTask: (t: TaskView) => void;
};

/** R1628: a rewrite before the yes: what each caption is, what it becomes, reworded or left out one by one. */
export function CaptionReview({ task, op, busy, locked, lockedLabel, status, asked, miss, missId, missLine, onLocked, onApprove, onRetry, onCancel, onAccess, onTask }: Props) {
  const titleId = `agent-task-${task.id}`;
  const [tab, setTab] = useState("all");
  const [lines, setLines] = useState<ChangeLine[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const shown = useRef(PAGE);
  const focusOn = useRef<string | null>(null);
  const url = `/api/agent/tasks/${encodeURIComponent(task.id)}/changes`;

  const load = useCallback(
    (cursor: number | null, take: number) => {
      const q = new URLSearchParams({ filter: tab === "problems" ? "problems" : "all", take: String(take) });
      if (isPlatform(tab)) q.set("platform", tab);
      if (cursor !== null) q.set("cursor", String(cursor));
      return agentApi<{ lines: ChangeLine[]; next: number | null }>(`${url}?${q}`);
    },
    [url, tab],
  );

  useEffect(() => {
    let off = false;
    setProblem(null);
    load(null, Math.min(100, Math.max(PAGE, shown.current)))
      .then((r) => {
        if (off) return;
        setLines(r.lines);
        setNext(r.next);
      })
      .catch((e) => !off && setProblem(errText(e)));
    return () => {
      off = true;
    };
  }, [load, op.id, op.rev]);

  useEffect(() => {
    shown.current = lines?.length ?? PAGE;
    if (!focusOn.current || !lines) return;
    document.getElementById(fieldId(focusOn.current))?.focus();
    focusOn.current = null;
  }, [lines]);

  const pick = (t: string) => {
    if (t === tab) return;
    shown.current = PAGE;
    setLines(null);
    setTab(t);
  };
  const showMore = async () => {
    if (next === null) return;
    setMore(true);
    try {
      const r = await load(next, PAGE);
      setLines((xs) => [...(xs ?? []), ...r.lines.filter((l) => !(xs ?? []).some((x) => x.id === l.id))]);
      setNext(r.next);
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setMore(false);
    }
  };
  const drop = (id: string) => setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== id)));
  const edit = async (key: string, body: { rowId: string; after: string } | { postId: string; selected: boolean }) => {
    setSaving(key);
    setFailed(null);
    try {
      const r = await agentApi<{ task: TaskView }>(url, { method: "PATCH", json: body });
      if ("rowId" in body) {
        // The saved words stay on screen while the list is read again with its new check.
        setLines((xs) => (xs ?? []).map((l) => (l.id === body.rowId ? { ...l, after: body.after.trim() } : l)));
        drop(body.rowId);
      }
      onTask(r.task);
    } catch (e) {
      setFailed({ key, text: errText(e) });
    } finally {
      setSaving(null);
    }
  };

  const unsaved = Object.keys(drafts);
  const groups = reviewGroups(lines ?? []);
  const blocked = blockedLine(op);
  const retry = (op.result?.reasons ?? []).find((r) => r.code === "not_written");
  const look = op.counts.flagged + op.counts.skipped + (op.counts.blocked ?? 0);
  const tabs = [{ id: "all", label: "All" }, ...(op.platforms.length > 1 ? op.platforms.map((p) => ({ id: p, label: platformName(p) })) : []), ...(look > 0 ? [{ id: "problems", label: `Needs a look (${look})` }] : [])];
  const still = busy !== null || saving !== null || !!locked;
  const goToEdit = () => {
    const id = unsaved[0];
    if (!id) return;
    const el = document.getElementById(fieldId(id));
    if (el) return el.focus();
    focusOn.current = id;
    pick("all");
  };

  return (
    <section className={CARD} aria-labelledby={titleId} data-agent-caption-review>
      <SectionTitle id={titleId} aside={status}>Review caption changes</SectionTitle>
      {asked}
      <p className="mt-2 text-sm font-medium [overflow-wrap:anywhere]">{op.what}</p>
      <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{op.scope}</p>
      {op.accounts.length > 0 && <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{op.accounts.join(", ")}</p>}

      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {countRows(op.counts, "preview").map((r) => (
          <div key={r.key} className="min-w-0 rounded-2xl bg-secondary/40 px-3 py-2 hairline">
            <dt className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[r.tone].replace(" motion-safe:animate-pulse", ""))} />
              <span className="min-w-0 truncate">{r.label}</span>
            </dt>
            <dd className="text-lg font-semibold tabular-nums">{r.value}</dd>
          </div>
        ))}
      </dl>

      {blocked && (
        <div role="note" className="mt-3 rounded-2xl bg-warning/10 px-3 py-2 text-[13px] text-warning-ink [overflow-wrap:anywhere]" data-agent-blocked>
          <p>{blocked}</p>
          {onAccess && (
            <button type="button" className={cn(SMALL_BTN, "mt-2")} disabled={still} aria-haspopup="dialog" onClick={onAccess}>
              <ShieldCheck className="h-4 w-4" aria-hidden /> Allow access
            </button>
          )}
        </div>
      )}
      {retry && (
        <div role="note" className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl bg-warning/10 px-3 py-2 text-[13px] text-warning-ink">
          <p className="min-w-0 flex-1 basis-48">{retry.posts === 1 ? "1 caption couldn't be written." : `${retry.posts} posts have a caption that couldn't be written.`}</p>
          <button type="button" className={SMALL_BTN} disabled={still || unsaved.length > 0} onClick={onRetry}>
            <RotateCcw className="h-4 w-4" aria-hidden /> {busy === "retry" ? "Trying again…" : "Try writing again"}
          </button>
        </div>
      )}
      {op.truncated && <p className="mt-3 text-[13px] text-warning-ink">More posts matched than one change can take. The rest are left out; run it again for them once this one is done.</p>}

      {tabs.length > 1 && (
        <div role="group" aria-label="Which captions to show" className="mt-4 flex flex-wrap gap-2">
          {tabs.map((t) => (
            <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => pick(t.id)} className={cn(SMALL_BTN, tab === t.id && "bg-foreground text-background [@media(hover:hover)]:hover:bg-foreground")}>
              {isPlatform(t.id) && <PlatformGlyph platform={t.id} className="h-4 w-4 shrink-0" />}
              {t.label}
            </button>
          ))}
        </div>
      )}

      {problem && <p role="alert" className="mt-3 text-[13px] text-destructive">{problem}</p>}
      {!problem && lines === null && <p className="mt-3 text-[13px] text-muted-foreground" aria-busy="true">Loading the captions…</p>}
      {lines && !lines.length && <p className="mt-3 text-[13px] text-muted-foreground">No captions here.</p>}
      {groups.length > 0 && (
        <ul className="mt-3 grid grid-cols-1 gap-3">
          {groups.map((g) => (
            <PostReview key={g.postId} g={g} still={still} saving={saving} failed={failed} drafts={drafts} onDraft={(id, v, saved) => (v === saved ? drop(id) : setDrafts((d) => ({ ...d, [id]: v })))} onDiscard={drop} onSave={(id, after) => void edit(id, { rowId: id, after })} onInclude={(selected) => void edit(g.postId, { postId: g.postId, selected })} />
          ))}
        </ul>
      )}
      {next !== null && lines && (
        <button type="button" className={cn(SMALL_BTN, "mt-3")} disabled={more} onClick={() => void showMore()}>{more ? "Loading…" : "Show more"}</button>
      )}

      {op.unchanged.length > 0 && <p className="mt-4 text-[13px] text-muted-foreground">Stays as it is: {op.unchanged.join(", ")}.</p>}
      {reapproveText(op.reapprove) && <p className="mt-2 text-[13px] text-warning-ink">{reapproveText(op.reapprove)}</p>}
      {locked && <p className="mt-3 text-[13px] text-muted-foreground">{locked}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {!locked && (
          <SmartActionButton
            size="sm"
            view={approveView({ busy: busy === "approve", pending: op.counts.pending, risk: op.risk, miss, issues: unsavedIssues(unsaved) })}
            labels={{ ready: "Approve caption changes", processing: "Starting…", done: "Started", locked: lockedLabel }}
            disabled={saving !== null || (busy !== null && busy !== "approve")}
            describedBy={missId}
            onRun={onApprove}
            onResolve={unsaved.length ? goToEdit : onApprove}
            onLocked={onLocked}
          />
        )}
        <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={onCancel}>{busy === "cancel" ? "Cancelling…" : "Cancel"}</button>
      </div>
      {missLine}
    </section>
  );
}

type PostProps = {
  g: ReviewGroup;
  still: boolean;
  saving: string | null;
  failed: { key: string; text: string } | null;
  drafts: Record<string, string>;
  onDraft: (rowId: string, value: string, saved: string) => void;
  onDiscard: (rowId: string) => void;
  onSave: (rowId: string, after: string) => void;
  onInclude: (selected: boolean) => void;
};

function PostReview({ g, still, saving, failed, drafts, onDraft, onDiscard, onSave, onInclude }: PostProps) {
  return (
    <li className="min-w-0 rounded-2xl bg-secondary/40 p-3 hairline">
      <div className="flex min-w-0 items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {g.thumb ? <img src={g.thumb} alt="" loading="lazy" decoding="async" className="h-10 w-10 shrink-0 rounded-lg bg-secondary object-cover" /> : null}
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{g.title}</span>
        {g.editable && (
          <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" className="h-5 w-5 accent-[hsl(var(--lime-ink))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" checked={g.included} disabled={still} aria-label={`Change ${g.title}`} onChange={(e) => onInclude(e.target.checked)} />
            Change
          </label>
        )}
      </div>
      {failed?.key === g.postId && <p role="alert" className="mt-2 text-[12px] text-destructive">{failed.text}</p>}
      <div className="mt-2 grid grid-cols-1 gap-3 divide-y divide-border/60">
        {g.lines.map((l) => (
          <Row key={l.id} l={l} still={still} saving={saving === l.id} failed={failed?.key === l.id ? failed.text : null} draft={drafts[l.id]} onDraft={(v) => onDraft(l.id, v, l.after)} onDiscard={() => onDiscard(l.id)} onSave={(v) => onSave(l.id, v)} />
        ))}
      </div>
    </li>
  );
}

function Row({ l, still, saving, failed, draft, onDraft, onDiscard, onSave }: { l: ChangeLine; still: boolean; saving: boolean; failed: string | null; draft: string | undefined; onDraft: (v: string) => void; onDiscard: () => void; onSave: (v: string) => void }) {
  const open = isEditableRow(l);
  const held = codeLabel(l.code);
  const s = held && l.status !== "pending" && l.status !== "deselected" ? { label: held, tone: "warn" as const } : l.status === "pending" ? { label: "Will change", tone: "busy" as const } : changeStatus(l.status);
  const value = draft ?? l.after;
  const dirty = draft !== undefined;
  const id = fieldId(l.id);
  const why = failed ?? l.reason;
  return (
    <div className="min-w-0 pt-3 first:pt-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
        <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
          {isPlatform(l.platform) && <PlatformGlyph platform={l.platform} className="h-4 w-4 shrink-0" />}
          <span className="min-w-0 truncate">{l.account ?? (l.platform ? platformName(l.platform) : "")}</span>
        </span>
        <StatusText tone={s.tone} label={s.label} className="shrink-0 text-[12px]" />
      </div>
      <div className={cn("mt-2 grid grid-cols-1 gap-3", open && "sm:grid-cols-2")}>
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-muted-foreground">{open ? `${fieldLabel(l.field)} before` : fieldLabel(l.field)}</p>
          <p className={cn("mt-1 whitespace-pre-wrap text-[14px] leading-6 [overflow-wrap:anywhere]", !l.before && "text-muted-foreground")}>{l.before || "Empty"}</p>
        </div>
        {open && (
          <div className="min-w-0">
            <label htmlFor={id} className="text-[12px] font-medium text-muted-foreground">After</label>
            <textarea id={id} dir="auto" value={value} rows={Math.min(12, Math.max(3, value.split("\n").length + Math.floor(value.length / 48)))} disabled={still || l.status === "deselected"} aria-invalid={l.status === "flagged" || undefined} aria-describedby={why ? `${id}-why` : undefined} onChange={(e) => onDraft(e.target.value)} className={cn(FIELD, "mt-1")} />
            {dirty && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" className={SMALL_BTN} disabled={still} onClick={() => onSave(value)}>{saving ? "Saving…" : "Save"}</button>
                <button type="button" className={SMALL_BTN} disabled={still} onClick={onDiscard}>Discard</button>
              </div>
            )}
          </div>
        )}
      </div>
      {why && <p id={`${id}-why`} role={failed ? "alert" : undefined} className={cn("mt-2 text-[12px] [overflow-wrap:anywhere]", failed || l.status === "flagged" ? "text-destructive" : "text-muted-foreground")}>{why}</p>}
    </div>
  );
}
