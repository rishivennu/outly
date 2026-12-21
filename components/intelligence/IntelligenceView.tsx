"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronsDownUp, ChevronsUpDown, SlidersHorizontal } from "lucide-react";
import { InfoNote } from "@/components/ui/InfoNote";
import { api, ApiError } from "@/lib/client/api";
import { objectiveOptions } from "@/lib/intelligence/brand-core";
import { accountParam, type IntelScope } from "@/lib/intelligence/scope-core";
import { cn } from "@/lib/utils";
import { useUser } from "@/components/shell/UserContext";
import { BestPerformingContent } from "./BestPerformingContent";
import { ClientSwitcher } from "./ClientSwitcher";
import { FormatPerformance } from "./FormatPerformance";
import { GrowthOverview } from "./GrowthOverview";
import { IntelligenceSettings } from "./IntelligenceSettings";
import { ModelLearning } from "./ModelLearning";
import { NextContentRecommendations } from "./NextContentRecommendations";
import { IntelligenceUpgrade } from "./IntelligenceUpgrade";
import { PatternBars } from "./PatternBars";
import { PersonalBaselines } from "./PersonalBaselines";
import { PersonalRecommendations } from "./PersonalRecommendations";
import { PlatformComparison } from "./PlatformComparison";
import { RefreshButton } from "./RefreshButton";
import { ScopePicker } from "./ScopePicker";
import { SectionNav } from "./SectionNav";
import { SummaryCards } from "./SummaryCards";
import { TopicInsights } from "./TopicInsights";
import { WeeklyReport } from "./WeeklyReport";
import { DAY_OPTIONS, emptyStateText, hasEnoughPosts, hasOutcomeLine, overviewUrl, type ClientProfile } from "./view-core";
import { FoldProvider } from "./Fold";
import { defaultFolds, foldFromHash, foldOpen, setAllFolds, toggleFold, type Folds } from "./fold-core";
import { SECTIONS, agoText, learningChip, pageQuery, requestGate, rovingIndex, sameChoice, type PlatformPredictions, type ReadChoice, type ScopeProfile, type SectionId } from "./hub-core";
import { useLearningStatus, useNow } from "./useLearningStatus";
import type { Objective, Overview, StoredOutcome } from "./types";

/**
 * R1238: Content Intelligence, part one. The server hands over the first read so the page paints with real numbers;
 * the window and objective switches refetch /api/intelligence/overview. The objective here never saves: the stored
 * one lives in Settings, Brand (R1235), and this is only "show me the same posts judged another way".
 * R1553: the hub. A compact header (scope, window, last analysis, model state, Refresh, settings), a sticky section
 * nav, and five sections. The scope and window live in the URL, so a reload or a shared link opens the same read.
 */
const OBJECTIVES = objectiveOptions();
const DAY_LABEL: Record<number, string> = { 7: "7 days", 28: "28 days", 90: "90 days" };
const fold =
  "inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-muted-foreground transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring touch:min-h-11 [@media(hover:hover)]:hover:bg-secondary/60 [@media(hover:hover)]:hover:text-foreground";
const pill =
  "relative inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const seg = "gseg scrollbar-none flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-full bg-secondary/60 p-1 hairline";

type Listed = { recommendations: { id: string; outcome?: StoredOutcome | null }[] };

const LABEL = Object.fromEntries(SECTIONS.map((s) => [s.id, s.label])) as Record<SectionId, string>;

/** Arrow keys move the choice inside a radiogroup; only the checked radio is in the tab order. */
function onRadioKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const next = rovingIndex(e.key, radios.indexOf(document.activeElement as HTMLButtonElement), radios.length);
  if (next === null) return;
  e.preventDefault();
  radios[next].focus();
  radios[next].click();
}

function Section({ id, children }: { id: SectionId; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} tabIndex={-1} className="grid min-w-0 scroll-mt-28 gap-3 outline-none">
      <h2 id={`${id}-h`} className="px-1 pt-3 text-[13px] font-semibold text-muted-foreground">{LABEL[id]}</h2>
      {children}
    </section>
  );
}

/** `personal` (R1334): the server-checked Personal Intelligence access; the client never decides it. */
export function IntelligenceView({ initial, initialProfiles = null, initialScope = { kind: "all" }, scopeProfiles = [], initialOutcomes, personal, workspaceClient = "", maxDays = Infinity }: { initial: Overview | null; initialProfiles?: ClientProfile[] | null; initialScope?: IntelScope; scopeProfiles?: ScopeProfile[]; initialOutcomes?: Record<string, StoredOutcome>; personal: { enabled: boolean; planName: string }; workspaceClient?: string; maxDays?: number }) {
  // R1388: only the windows the plan's history covers (the API clamps a longer one the same way).
  const dayOptions = DAY_OPTIONS.some((d) => d <= maxDays) ? DAY_OPTIONS.filter((d) => d <= maxDays) : DAY_OPTIONS.slice(0, 1);
  const [data, setData] = useState<Overview | null>(initial);
  const [days, setDays] = useState<number>(initial?.period.days ?? 28);
  const [objective, setObjective] = useState<Objective | null>(initial?.objective ?? null);
  const [scope, setScope] = useState<IntelScope>(initialScope);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<string | null>(null);
  // R1243: the agency client whose brand profile judges this view ("" is your own brand).
  // R1373: inside a workspace it is that workspace, and the choice is made in the bar at the top, not here.
  const [client, setClient] = useState(workspaceClient);
  // The first paint already matches the server's read, so it is not fetched again.
  const first = useRef(!!initial);
  // R1243: set when a state change must not fetch: a read picked the objective itself (a client's), or a failed switch
  // put the last good choice back. Only set when that change really happens, so it never swallows the next switch.
  const adopted = useRef(false);
  // R1553: only the newest request may land, so a slow older read never sits under a newer choice.
  const gate = useRef(requestGate());
  const objectiveRef = useRef(objective);
  objectiveRef.current = objective;
  // The choice whose read is on screen; a failed switch goes back to it instead of leaving the old numbers under a new label.
  const good = useRef<ReadChoice & { objective: Objective | null }>({ days, objective, client, scope });
  const savedObjective = initial?.objective ?? null;
  // R1248: outcomes of accepted cards. The server page sends the first read's; a later read only asks
  // /api/recommendations when it brings accepted cards nobody has looked up yet, so a switch costs at most one call.
  const [outcomes, setOutcomes] = useState<Record<string, StoredOutcome>>(initialOutcomes ?? {});
  const asked = useRef(new Set<string>(initial && initialOutcomes ? initial.recommendations.filter((r) => hasOutcomeLine(r.status)).map((r) => r.id) : []));
  const [nonce, setNonce] = useState(0);
  const [settings, setSettings] = useState(false);
  const [predictions, setPredictions] = useState<PlatformPredictions[] | null>(null);
  const learning = useLearningStatus(personal.enabled, client || null, nonce);
  const now = useNow();

  const load = useCallback(async (d: number, o: Objective | null, c: string, s: IntelScope) => {
    const my = gate.current.next();
    setLoading(true);
    setError(null);
    try {
      const r = await api<Overview>(overviewUrl(d, o, s.kind === "account" ? accountParam(s.id) : null, c || null, s.kind === "platform" ? s.platform : null));
      if (!gate.current.isLatest(my)) return;
      setData(r);
      good.current = { days: d, objective: r.objective, client: c, scope: s };
      if (r.objective !== objectiveRef.current) {
        adopted.current = true;
        setObjective(r.objective);
      }
    } catch (err) {
      if (!gate.current.isLatest(my)) return;
      setError(err instanceof ApiError ? err.message : "Those numbers didn't load. Try again in a moment.");
      const g = good.current;
      if (!sameChoice(g, { days: d, objective: o, client: c, scope: s })) {
        adopted.current = true;
        setDays(g.days);
        setObjective(g.objective);
        setClient(g.client);
        setScope(g.scope);
      }
    } finally {
      if (gate.current.isLatest(my)) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (adopted.current) {
      adopted.current = false;
      return;
    }
    void load(days, objective, client, scope);
  }, [days, objective, client, scope, load]);

  // The scope and window go into the address (no navigation), keeping a section hash.
  const search = pageQuery(days, scope);
  const shown = useRef(search);
  useEffect(() => {
    if (shown.current === search) return;
    shown.current = search;
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  }, [search]);

  useEffect(() => {
    const need = (data?.recommendations ?? []).filter((r) => r.id && hasOutcomeLine(r.status) && !asked.current.has(r.id)).map((r) => r.id);
    if (!need.length) return;
    for (const id of need) asked.current.add(id);
    const q = new URLSearchParams({ status: "accepted", limit: "50" });
    if (client) q.set("scope", client);
    api<Listed>(`/api/recommendations?${q.toString()}`)
      .then((r) => {
        const got: Record<string, StoredOutcome> = {};
        for (const row of r.recommendations) if (row.outcome) got[row.id] = row.outcome;
        setOutcomes((o) => ({ ...o, ...got }));
      })
      // No outcome reads as "Measuring", which is still true; the next read asks again.
      .catch(() => need.forEach((id) => asked.current.delete(id)));
  }, [data, client]);

  // R1243: a client brings its own objective, so the choice made for the previous one is dropped.
  const switchClient = (key: string) => {
    setClient(key);
    setObjective(key ? null : savedObjective);
  };
  const refreshed = () => {
    setNonce((n) => n + 1);
    void load(days, objective, client, scope);
  };

  // R1384: which cards are open. The defaults come from each read (another window, objective or client works them
  // out again); a card the creator opened or folded in this visit keeps that choice. Nothing is saved past the visit,
  // so the server's HTML and the first client render always agree.
  const [choice, setChoice] = useState<Folds>({});
  const defaults = useMemo<Folds>(() => (data ? defaultFolds(data) : {}), [data]);
  const folds = useMemo(
    () => ({ isOpen: (id: string) => foldOpen(choice, defaults, id), toggle: (id: string) => setChoice((c) => toggleFold(c, defaults, id)) }),
    [choice, defaults],
  );
  // A link to /intelligence#intel-baselines (home, Pip, the weekly email) opens that card: on mount and on a hash
  // change only, so a later prop change never re-opens a card the creator folded. Read after mount, never on the server.
  const personalOn = useRef(personal.enabled);
  personalOn.current = personal.enabled;
  useEffect(() => {
    const openHash = () => {
      const id = foldFromHash(window.location.hash, personalOn.current);
      if (id) setChoice((c) => ({ ...c, [id]: true }));
    };
    openHash();
    window.addEventListener("hashchange", openHash);
    return () => window.removeEventListener("hashchange", openHash);
  }, []);

  const objectiveName = OBJECTIVES.find((o) => o.id === (data?.objective ?? objective))?.label ?? "Engagement";
  const analysed = data && now !== null ? agoText(data.generatedAt, now) : null;
  const chip = learningChip(learning.status, personal.enabled);
  const enough = !!data && hasEnoughPosts(data.posts);
  // R1553: the baselines read every account, so anything narrower than every account says so on those cards.
  const { view } = useUser();
  const narrowed = scope.kind !== "all" || (!!view && scopeProfiles.some((p) => p.id === view));

  return (
    <div className={cn("page-frame pb-20", loading && "opacity-60")} aria-busy={loading}>
      <header className="mt-8 grid gap-4 lg:mt-12">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-muted-foreground pwa:hidden">Outlly Intelligence</p>
            <h1 className="display st-title mt-2">Content Intelligence</h1>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">Here&apos;s what your content is telling us.</p>
            {/* R1399: the honesty promise behind a tap; the page opens on one line. */}
            <InfoNote label="How this page works" className="mt-1">Every claim shows the numbers, the sample size and how confident it is, and anything a platform does not report is named instead of counted as zero.</InfoNote>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground" aria-live="polite">
              {analysed && <span>Last analysis {analysed}</span>}
              {chip && <span className="rounded-full bg-secondary/70 px-2.5 py-1 text-xs font-semibold text-foreground hairline">{chip}</span>}
            </p>
            <RefreshButton personal={personal.enabled} busy={loading} onRefreshed={refreshed} />
            <button
              type="button"
              onClick={() => setSettings(true)}
              aria-haspopup="dialog"
              aria-label="Intelligence settings"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-secondary/70 hairline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [@media(hover:hover)]:hover:bg-secondary"
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" strokeWidth={1.8} />
            </button>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-end gap-3">
          <ScopePicker value={scope} onChange={setScope} profiles={scopeProfiles} />
          <div role="radiogroup" aria-label="Time window" className={seg} onKeyDown={onRadioKeys}>
            {dayOptions.map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={days === d}
                tabIndex={days === d || (!dayOptions.some((x) => x === days) && d === dayOptions[0]) ? 0 : -1}
                onClick={() => setDays(d)}
                className={cn(pill, days === d ? "bg-background text-foreground shadow-sm" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground")}
              >
                {DAY_LABEL[d] ?? `${d} days`}
              </button>
            ))}
          </div>
          <div role="radiogroup" aria-label="Judge these posts by" className={seg} onKeyDown={onRadioKeys}>
            {OBJECTIVES.map((o, i) => {
              const on = (data?.objective ?? objective) === o.id;
              const anyOn = OBJECTIVES.some((x) => x.id === (data?.objective ?? objective));
              return (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  tabIndex={on || (!anyOn && i === 0) ? 0 : -1}
                  aria-label={o.proxy ? `${o.label}, measured by a proxy` : o.label}
                  onClick={() => setObjective(o.id)}
                  className={cn(pill, on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground")}
                >
                  <span aria-hidden="true">{o.label}</span>
                  {o.proxy && <span aria-hidden="true" className="ml-1.5 text-xs font-semibold">proxy</span>}
                </button>
              );
            })}
          </div>
        </div>
        <p className="text-[13px] text-muted-foreground pwa:hidden">Your saved objective lives in Settings, Brand. Switching here only changes this view.</p>
        <ClientSwitcher value={client} onChange={switchClient} locked={!!workspaceClient} initial={initialProfiles} />
      </header>

      <SectionNav search={search} ready={!!data} />

      {error && (
        <p className="mt-6 rounded-2xl bg-destructive/10 p-4 text-sm font-medium text-destructive hairline" role="alert">
          {error}
          {data && " The choices above went back to the last read that loaded."}
        </p>
      )}

      {data && (
        <FoldProvider value={folds}>
          <div role="group" aria-label="All sections" className="mt-4 flex flex-wrap items-center justify-end gap-1">
            <button type="button" className={fold} onClick={() => setChoice((c) => setAllFolds(c, true))}>
              <ChevronsUpDown className="h-4 w-4" aria-hidden="true" />
              Expand all
            </button>
            <button type="button" className={fold} onClick={() => setChoice((c) => setAllFolds(c, false))}>
              <ChevronsDownUp className="h-4 w-4" aria-hidden="true" />
              Collapse all
            </button>
          </div>
          <div className="mt-1 grid min-w-0 gap-6">
            <Section id="intel-sec-overview">
              <GrowthOverview data={data} objectiveLabel={objectiveName} />
              {enough ? (
                <SummaryCards data={data} />
              ) : (
                <section aria-labelledby="intel-empty" className="glass rounded-[28px] p-5 sm:p-6">
                  <h3 id="intel-empty" className="text-lg font-semibold tracking-tight">Not enough posts yet</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{emptyStateText(data.posts, data.period.days)}</p>
                </section>
              )}
              <ModelLearning data={data} personal={personal.enabled} status={learning.status} failed={learning.failed} maxDays={maxDays} now={now} />
            </Section>

            <Section id="intel-sec-recs">
              {enough && <NextContentRecommendations recommendations={data.recommendations} reason={data.recommendationsReason} outcomes={outcomes} />}
              {personal.enabled && <PersonalRecommendations client={client || null} />}
              {!enough && !personal.enabled && <p className="px-1 text-sm text-muted-foreground">Recommendations appear once there are enough posts in this window to compare.</p>}
            </Section>

            <Section id="intel-sec-patterns">
              <PatternBars data={data} personal={personal.enabled} predictions={predictions} allAccountsNote={narrowed} />
              {enough && (
                <>
                  <FormatPerformance formats={data.formats} objective={data.objective} />
                  <PlatformComparison formats={data.formats} />
                  <BestPerformingContent formats={data.formats} />
                </>
              )}
              <TopicInsights topics={data.topics} />
            </Section>

            <Section id="intel-sec-baselines">
              {personal.enabled ? (
                <PersonalBaselines client={client || null} overview={data} onPredictions={setPredictions} allAccountsNote={narrowed} />
              ) : (
                <IntelligenceUpgrade planName={personal.planName} />
              )}
            </Section>

            <Section id="intel-sec-weekly">
              <WeeklyReport data={data} savedObjective={savedObjective} client={client || null} />
            </Section>
          </div>
        </FoldProvider>
      )}

      {!data && !error && <p className="mt-6 text-sm text-muted-foreground" role="status">Reading your published posts...</p>}

      <IntelligenceSettings open={settings} onOpenChange={setSettings} personal={personal.enabled} client={client || null} />
    </div>
  );
}
