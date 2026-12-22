"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowRight, ClipboardCheck, Film, PenLine, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { SmartErrorResolutionModal, ResolutionSection } from "@/components/shared/validation/SmartErrorResolutionModal";
import { InlineCaptionEditor, type CaptionFixAsk } from "@/components/shared/validation/InlineCaptionEditor";
import { AccountReconnectPanel } from "@/components/shared/validation/AccountReconnectPanel";
import { InlineScheduleEditor } from "@/components/shared/validation/InlineScheduleEditor";
import { fixStatus, resolverProgress, type FixStatus, type FixTrack, type Issue } from "@/lib/client/validation-core";
import { PLATFORM_META, PLATFORMS, type Platform } from "@/lib/domain";
import { DEST_STATUS_LABEL, choicesOn, scheduleProblem, type DestAccount, type Destination, type Picks } from "./publish";
import type { Draft } from "./types";

type Drafts = Record<Platform, Draft>;
export type DraftEdits = Partial<Record<Platform, Partial<Draft>>>;

/** The popup's edits laid over the drafts, so the same checks can run on what the popup holds. */
export function withEdits(drafts: Drafts, edits: DraftEdits): Drafts {
  const out = { ...drafts };
  for (const p of Object.keys(edits) as Platform[]) out[p] = { ...drafts[p], ...edits[p] };
  return out;
}

/**
 * What Save fixes writes. A caption fixed here was read in full in the approval popup, so saving it approves it,
 * but only once its own checks pass. A caption approved here without a change is approved as it is.
 */
export function commitPatches(drafts: Drafts, edits: DraftEdits, live: readonly Issue[]): DraftEdits {
  const out: DraftEdits = {};
  for (const p of Object.keys(edits) as Platform[]) {
    const e = { ...edits[p] };
    const words = (["title", "caption", "description", "hashtags", "firstComment"] as const).some((k) => e[k] !== undefined && e[k] !== drafts[p][k]);
    // Only the words' own problems hold the approval back; an account or video issue there is fixed on its own.
    const clean = !live.some((i) => i.platform === p && i.area === "caption" && i.severity === "blocking");
    if ((words || e.reviewed) && clean) Object.assign(e, { reviewed: true, edited: false, reopened: false });
    else if (!clean) delete e.reviewed;
    out[p] = e;
  }
  return out;
}

const worst = (xs: FixStatus[]): FixStatus => (["failed", "validating", "editing", "unresolved"] as const).find((s) => xs.includes(s)) ?? "resolved";
const names = (ps: readonly Platform[]) => {
  const xs = ps.map((p) => PLATFORM_META[p].name);
  return xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? "");
};

export interface CreateResolverProps {
  open: boolean;
  onClose: () => void;
  /** Every issue when the popup opened. New ones that turn up while it is open are added. */
  opened: readonly Issue[];
  drafts: Drafts;
  /** The same checks the page runs, over the popup's edits. */
  check: (drafts: Drafts) => Issue[];
  dests: readonly Destination[];
  pool: readonly DestAccount[];
  picks: Picks;
  poster: string | null;
  mode: "now" | "schedule";
  when: Date;
  tz: string;
  online: boolean;
  /** Edits to restore (back from connecting an account). */
  restore?: DraftEdits | null;
  /** How the last connect round trip went, and for which platform. */
  outcome?: { platform: string; result: "connected" | "failed" | "unknown" } | null;
  /** The server is checking it again. */
  checking: boolean;
  focusId?: string | null;
  onCommit: (patches: DraftEdits) => Promise<void> | void;
  onAccept: (p: Platform) => void;
  onReject: (p: Platform) => void;
  /** Leaves for the platform's sign-in, keeping the popup's edits to bring back. */
  onReconnect: (p: Platform, edits: DraftEdits) => void;
  onAccounts: (p: Platform, ids: string[]) => void;
  onLeaveOut: (p: Platform) => void;
  onWhen: (d: Date) => void;
  onSendNow: () => void;
  /** Goes to the step that fixes it, with a way back. */
  onGo: (i: Issue) => void;
  onServerCheck: () => void;
  askFix: (p: Platform, ask: CaptionFixAsk, d: Draft) => Promise<Partial<Draft> | null>;
  proposals: Partial<Record<Platform, { patch: Partial<Draft>; why?: string }>>;
}

export function CreateResolver(p: CreateResolverProps) {
  const [edits, setEdits] = useState<DraftEdits>(() => p.restore ?? {});
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Set<Platform>>(new Set());
  const [saving, setSaving] = useState(false);
  const [seen, setSeen] = useState<Issue[]>(() => [...p.opened]);
  const merged = useMemo(() => withEdits(p.drafts, edits), [p.drafts, edits]);
  const live = useMemo(() => p.check(merged).filter((i) => i.severity !== "warning"), [p, merged]);

  // New issues found while open (a server check, a token that just ran out) join the list; none is dropped.
  useEffect(() => {
    const add = live.filter((i) => (i.severity === "blocking" || i.severity === "approval") && !seen.some((s) => s.id === i.id));
    if (add.length) setSeen((s) => [...s, ...add]);
  }, [live, seen]);
  useEffect(() => {
    if (!p.open) return;
    setSeen([...p.opened]);
    // Opening again (or back from a sign-in) starts from what is open now; edits brought back are kept.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open]);

  const failed = new Map<string, string>();
  if (p.outcome?.result === "failed") for (const i of seen) if (i.area === "account" && i.platform === p.outcome.platform) failed.set(i.id, "The sign-in didn't go through.");
  const checking = new Set<string>(p.checking ? seen.filter((i) => i.area === "account" || i.source === "server").map((i) => i.id) : []);
  const track: FixTrack = { touched, checking, failed };
  const progress = resolverProgress(seen, live, track);
  const st = (i: Issue) => fixStatus(i.id, live, track);

  const patch = (pl: Platform, x: Partial<Draft>) => {
    setEdits((e) => ({ ...e, [pl]: { ...e[pl], ...x } }));
    setTouched((t) => new Set([...t, ...seen.filter((i) => i.platform === pl && (i.area === "caption" || i.area === "review")).map((i) => i.id)]));
  };
  const save = async () => {
    if (!Object.keys(edits).length) return p.onClose();
    setSaving(true);
    try {
      await p.onCommit(commitPatches(p.drafts, edits, live));
      setEdits({});
      p.onClose();
    } finally {
      setSaving(false);
    }
  };

  // Where the popup opened on: scrolled to and outlined once.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!p.open || !p.focusId) return;
    const t = window.setTimeout(() => body.current?.querySelector<HTMLElement>(`[id="fix-${CSS.escape(p.focusId!)}"]`)?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 120);
    return () => window.clearTimeout(t);
  }, [p.open, p.focusId]);

  const byPlatform = (area: Issue["area"]) => PLATFORMS.filter((pl) => seen.some((i) => i.area === area && i.platform === pl));
  const captionPlaces = byPlatform("caption");
  const reviewPlaces = byPlatform("review").filter((pl) => !captionPlaces.includes(pl));
  const accounts = seen.filter((i) => i.area === "account");
  const destinations = seen.filter((i) => i.area === "destinations");
  const schedule = seen.filter((i) => i.area === "schedule");
  const away = seen.filter((i) => i.area === "media" || i.area === "other" || i.area === "plan");
  const places = [...new Set(seen.map((i) => i.platform).filter(Boolean) as Platform[])];
  const scope = places.length ? `On ${names(places)}. Fix each one here; nothing is sent until you approve again.` : "Nothing is sent until you approve again.";
  const destFor = (i: Issue) => p.dests.find((d) => d.platform === i.platform && (d.account?.id ?? null) === (i.accountId ?? null)) ?? p.dests.find((d) => d.platform === i.platform);
  const handleOn = (pl: Platform) => p.dests.find((d) => d.platform === pl && d.handle)?.handle ?? null;
  const ICON = <AlertCircle className="h-5 w-5 shrink-0 text-[hsl(0_72%_38%)] dark:text-destructive" aria-hidden="true" />;
  const APPROVE = <ClipboardCheck className="h-5 w-5 shrink-0 text-warning-ink" aria-hidden="true" />;

  return (
    <SmartErrorResolutionModal
      open={p.open}
      onClose={() => (setEdits({}), setTouched(new Set()), p.onClose())}
      progress={progress}
      dirty={Object.keys(edits).length > 0}
      onSave={save}
      saving={saving}
      scope={scope}
      saveNote={Object.keys(edits).length ? "Saving approves the captions you fixed or approved here." : "Everything here checks out."}
      saveLabel={Object.keys(edits).length ? "Save fixes" : "Done"}
    >
      <div ref={body} className="contents">
        {accounts.map((i) => {
          const d = destFor(i);
          const pl = i.platform!;
          const picked = (p.picks[pl]?.accounts ?? []).map((a) => a.id);
          const others = choicesOn(pl, p.pool).filter((a) => a.status === "connected" && !a.needsReauth && !picked.includes(a.id) && a.id !== i.accountId);
          return (
            <ResolutionSection key={i.id} id={`fix-${i.id}`} title={`${PLATFORM_META[pl].name} account`} status={st(i)} icon={<PlatformOrb platform={pl} size={22} />} highlight={p.focusId === i.id}>
              <AccountReconnectPanel
                platform={pl}
                account={d?.account ?? null}
                statusLabel={DEST_STATUS_LABEL[d?.status ?? "attention"]}
                reason={i.message}
                outcome={p.outcome?.platform === pl ? p.outcome.result : null}
                checking={p.checking}
                others={others}
                online={p.online}
                onReconnect={() => p.onReconnect(pl, edits)}
                onRefresh={p.onServerCheck}
                onPick={i.accountId ? (id) => p.onAccounts(pl, [...picked.filter((x) => x !== i.accountId), id]) : undefined}
                onRemove={() => (i.accountId && picked.length > 1 ? p.onAccounts(pl, picked.filter((x) => x !== i.accountId)) : p.onLeaveOut(pl))}
              />
            </ResolutionSection>
          );
        })}

        {destinations.map((i) => (
          <ResolutionSection key={i.id} id={`fix-${i.id}`} title={i.platform ? `${PLATFORM_META[i.platform].name} can't take it` : "Where it goes"} status={st(i)} icon={ICON} highlight={p.focusId === i.id}>
            <p className="text-[13px] leading-snug">{i.message}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {i.platform ? (
                <Button variant="primary" size="sm" className="min-h-11" onClick={() => p.onLeaveOut(i.platform!)}>
                  Take {PLATFORM_META[i.platform].name} off this post
                </Button>
              ) : (
                <Button variant="primary" size="sm" className="min-h-11" onClick={() => p.onGo(i)}>
                  Pick accounts <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          </ResolutionSection>
        ))}

        {captionPlaces.map((pl) => {
          const mine = seen.filter((i) => i.platform === pl && (i.area === "caption" || i.area === "review"));
          return (
            <ResolutionSection key={pl} id={`fix-caption-${pl}`} title={`${PLATFORM_META[pl].name} ${pl === "youtube" ? "title and description" : "caption"}`} status={worst(mine.map(st))} icon={<PlatformOrb platform={pl} size={22} />} highlight={mine.some((i) => i.id === p.focusId)}>
              <InlineCaptionEditor platform={pl} draft={merged[pl]} poster={p.poster} handle={handleOn(pl)} issues={p.check(merged).filter((i) => i.platform === pl && i.area === "caption")} onChange={(x) => patch(pl, x)} onAsk={(a, d) => p.askFix(pl, a, d)} online={p.online} />
            </ResolutionSection>
          );
        })}

        {reviewPlaces.map((pl) => {
          const mine = seen.filter((i) => i.platform === pl && i.area === "review");
          const d = merged[pl];
          const prop = p.proposals[pl];
          const words = pl === "youtube" ? d.description : d.caption;
          return (
            <ResolutionSection key={pl} id={`fix-review-${pl}`} title={`Approve the ${PLATFORM_META[pl].name} caption`} status={worst(mine.map(st))} icon={APPROVE} highlight={mine.some((i) => i.id === p.focusId)}>
              {editing.has(pl) ? (
                <InlineCaptionEditor platform={pl} draft={d} poster={p.poster} handle={handleOn(pl)} issues={p.check(merged).filter((i) => i.platform === pl && i.area === "caption")} onChange={(x) => patch(pl, x)} onAsk={(a, x) => p.askFix(pl, a, x)} online={p.online} autoFocus />
              ) : (
                <>
                  {pl === "youtube" && d.title && <p className="text-sm font-semibold [overflow-wrap:anywhere]">{d.title}</p>}
                  <p className="line-clamp-6 whitespace-pre-wrap text-[13px] leading-relaxed [overflow-wrap:anywhere]">{words || <span className="text-muted-foreground">No words yet.</span>}</p>
                  {d.hashtags && <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{d.hashtags}</p>}
                </>
              )}
              {prop && (
                <div className="mt-2 rounded-2xl bg-[hsl(var(--lime)/0.08)] p-3 ring-1 ring-inset ring-[hsl(var(--lime)/0.35)]">
                  <p className="text-xs font-semibold text-muted-foreground">Pip suggested a change</p>
                  <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-[13px] [overflow-wrap:anywhere]">{prop.patch.caption ?? prop.patch.description ?? prop.patch.title ?? prop.patch.hashtags}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button variant="primary" size="sm" className="min-h-11" onClick={() => p.onAccept(pl)}>
                      Use it
                    </Button>
                    <Button variant="ghost" size="sm" className="min-h-11" onClick={() => p.onReject(pl)}>
                      Keep mine
                    </Button>
                  </div>
                </div>
              )}
              {!prop && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button variant="primary" size="sm" className="min-h-11" onClick={() => patch(pl, { reviewed: true })} disabled={!!edits[pl]?.reviewed}>
                    <ClipboardCheck className="h-4 w-4" aria-hidden="true" /> {edits[pl]?.reviewed ? "Approved" : "Approve"}
                  </Button>
                  {!editing.has(pl) && (
                    <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setEditing((s) => new Set([...s, pl]))}>
                      <PenLine className="h-4 w-4" aria-hidden="true" /> Edit first
                    </Button>
                  )}
                </div>
              )}
            </ResolutionSection>
          );
        })}

        {schedule.slice(0, 1).map((i) => (
          <ResolutionSection key={i.id} id={`fix-${i.id}`} title="The time it goes out" status={worst(schedule.map(st))} icon={ICON} highlight={schedule.some((x) => x.id === p.focusId)}>
            <InlineScheduleEditor value={p.when} tz={p.tz} problem={live.find((x) => x.area === "schedule" && x.severity === "blocking")?.message ?? null} onSave={p.onWhen} onSendNow={p.mode === "schedule" ? p.onSendNow : undefined} destination={names(places)} check={(d) => scheduleProblem(d)} />
          </ResolutionSection>
        ))}

        {away.map((i) => (
          <ResolutionSection key={i.id} id={`fix-${i.id}`} title={i.area === "media" ? "Your video" : i.kind === "stale_revision" ? "It changed since it was checked" : i.kind === "needs_approval" ? "A teammate's approval" : "Before it goes"} status={st(i)} icon={i.area === "media" ? <Film className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" /> : ICON} highlight={p.focusId === i.id}>
            <p className="text-[13px] leading-snug">{i.message}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {i.kind === "stale_revision" || i.source === "server" ? (
                <Button variant="subtle" size="sm" className="min-h-11" onClick={p.onServerCheck} disabled={p.checking || !p.online}>
                  <RefreshCw className="h-4 w-4" aria-hidden="true" /> Check again
                </Button>
              ) : null}
              {i.area === "media" && (
                <Button variant="primary" size="sm" className="min-h-11" onClick={() => p.onGo(i)}>
                  Replace the video <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          </ResolutionSection>
        ))}
      </div>
    </SmartErrorResolutionModal>
  );
}
