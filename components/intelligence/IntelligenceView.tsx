"use client";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronsDownUp, ChevronsUpDown, SlidersHorizontal, Target } from "lucide-react";
import { InfoNote } from "@/components/ui/InfoNote";
import { SelectMenu, type SelectOption } from "@/components/shared/SelectMenu";
import { api, ApiError } from "@/lib/client/api";
import { objectiveOptions } from "@/lib/intelligence/brand-core";
import { latest } from "@/lib/client/latest";
import { sameScope, scopeParams, type IntelScope } from "@/lib/intelligence/scope-core";
import { scrollPageTo } from "@/lib/motion/smooth";
import { reduced } from "@/lib/motion/prefs";
import { DUR, cssEase } from "@/lib/motion/tokens";
import { cn } from "@/lib/utils";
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
import { defaultFolds, foldOpen, setAllFolds, toggleFold, type Folds } from "./fold-core";
import { DEFAULT_TAB, PERSONAL_ALL_ACCOUNTS_NOTE, SECTIONS, agoText, learningChip, pageQuery, requestGate, rovingIndex, sameChoice, sectionOfTab, tabForHash, type PlatformPredictions, type ReadChoice, type ScopeProfile, type SectionId, type TabKey } from "./hub-core";
import { useLearningStatus, useNow } from "./useLearningStatus";
import type { Objective, Overview, StoredOutcome } from "./types";

/**
 * R1238: Content Intelligence, part one. The server hands over the first read so the page paints with real numbers;
 * the window and objective switches refetch /api/intelligence/overview. The objective here never saves: the stored
 * one lives in Settings, Brand (R1235), and this is only "show me the same posts judged another way".
 * R1553: the hub. A compact header (scope, window, last analysis, model state, Refresh, settings), a sticky section
 * nav, and five sections. The scope and window live in the URL, so a reload or a shared link opens the same read.
 * R1618 (user, 12-29): the five sections are tabs (?tab=, Overview left out), one panel on screen; every panel stays
 * mounted, so the baselines still feed Content patterns and a card keeps its state across tabs. A #card link opens
 * its tab, then the card. The header is one compact block: title, subtitle, then scope, objective and window.
 * On a phone the last analysis, the model state, Refresh and settings share one band, then the profiles, the
 * objective and the window, so the tabs start in the first screen instead of after seven rows.
 * R1624: the profiles bar picks whose posts are read. Another pick cancels the read before it, and until its own
 * numbers land the cards make room for a quiet placeholder: one profile's numbers never sit under another's photo.
 */
const OBJECTIVES = objectiveOptions();
const OBJECTIVE_OPTIONS: SelectOption<Objective>[] = OBJECTIVES.map((o) => ({ value: o.id, label: o.label, sub: o.proxy ? "Measured by a proxy" : undefined }));
const DAY_LABEL: Record<number, string> = { 7: "7 days", 28: "28 days", 90: "90 days" };
const fold =
  "inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-muted-foreground transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring touch:min-h-11 [@media(hover:hover)]:hover:bg-secondary/60 [@media(hover:hover)]:hover:text-foreground";
const pill =
  "relative inline-flex min-h-11 flex-1 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors before:absolute before:inset-x-0 before:-inset-y-1 sm:h-9 sm:min-h-0 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const seg = "gseg scrollbar-none flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-full bg-secondary/60 p-1 hairline sm:h-11 sm:items-center";

type Listed = { recommendations: { id: string; outcome?: StoredOutcome | null }[] };

const LABEL = Object.fromEntries(SECTIONS.map((s) => [s.id, s.label])) as Record<SectionId, string>;
const TAB_OF = Object.fromEntries(SECTIONS.map((s) => [s.id, s.tab])) as Record<SectionId, TabKey>;
/** R1618: the tab on screen, read by each panel. */
const TabOn = createContext<TabKey>(DEFAULT_TAB);

/** Arrow keys move the choice inside a radiogroup; only the checked radio is in the tab order. */
function onRadioKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const next = rovingIndex(e.key, radios.indexOf(document.activeElement as HTMLButtonElement), radios.length);
  if (next === null) return;
  e.preventDefault();
  radios[next].focus();
  radios[next].click();
}

/** One tab's panel. A hidden panel stays mounted (its reads and card states live on) and is out of the page. */
function Section({ id, children }: { id: SectionId; children: React.ReactNode }) {
  const on = useContext(TabOn) === TAB_OF[id];
  return (
    <section id={id} role="tabpanel" aria-labelledby={`${id}-tab`} hidden={!on} tabIndex={-1} className={cn("min-w-0 scroll-mt-28 gap-3 outline-none", on ? "grid" : "hidden")}>
      <h2 className="sr-only">{LABEL[id]}</h2>
      {children}
    </section>
  );
}

/** `personal` (R1334): the server-checked Personal Intelligence access; the client never decides it. */
export function IntelligenceView({ initial, initialProfiles = null, initialScope = { kind: "all" }, scopeProfiles = [], initialOutcomes, personal, workspaceClient = "", maxDays = Infinity, initialTab = DEFAULT_TAB }: { initial: Overview | null; initialProfiles?: ClientProfile[] | null; initialScope?: IntelScope; scopeProfiles?: ScopeProfile[]; initialOutcomes?: Record<string, StoredOutcome>; personal: { enabled: boolean; planName: string }; workspaceClient?: string; maxDays?: number; initialTab?: TabKey }) {
  // R1388: only the windows the plan's history covers (the API clamps a longer one the same way).
  const dayOptions = DAY_OPTIONS.some((d) => d <= maxDays) ? DAY_OPTIONS.filter((d) => d <= maxDays) : DAY_OPTIONS.slice(0, 1);
  const [data, setData] = useState<Overview | null>(initial);
  const [days, setDays] = useState<number>(initial?.period.days ?? 28);
  const [objective, setObjective] = useState<Objective | null>(initial?.objective ?? null);
  const [scope, setScope] = useState<IntelScope>(initialScope);
  const [tab, setTab] = useState<TabKey>(initialTab);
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
  const [turn] = useState(latest);
  useEffect(() => () => turn.stop(), [turn]);
  // R1624: the scope the numbers on screen were read for.
  const [readFor, setReadFor] = useState<IntelScope>(initialScope);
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
    const { signal } = turn.next();
    const who = scopeParams(s);
    setLoading(true);
    setError(null);
    try {
      const r = await api<Overview>(overviewUrl(d, o, who.account ?? null, c || null, who.platform ?? null), { signal });
      if (!gate.current.isLatest(my)) return;
      setData(r);
      setReadFor(s);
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
  }, [turn]);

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

  // The scope, window and tab go into the address (no navigation). A #card link stays while its own tab is open.
  const search = pageQuery(days, scope, tab);
  const shown = useRef(search);
  useEffect(() => {
    if (shown.current === search) return;
    shown.current = search;
    const hash = window.location.hash;
    const keep = hash && tabForHash(hash, personalOn.current)?.tab === tab ? hash : "";
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${keep}`);
  }, [search, tab]);

  // R1618: the new panel rises in (opacity and a few pixels, before paint so it never flashes); not on the first paint.
  const firstTab = useRef(true);
  useLayoutEffect(() => {
    if (firstTab.current) {
      firstTab.current = false;
      return;
    }
    const el = document.getElementById(sectionOfTab(tab));
    if (!el || reduced() || typeof el.animate !== "function") return;
    el.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: DUR.page, easing: cssEase("out") });
  }, [tab]);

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
  // R1618: it opens the card's tab first; the card sat in a hidden panel, so the page scrolls to it once it shows.
  const personalOn = useRef(personal.enabled);
  personalOn.current = personal.enabled;
  useEffect(() => {
    const openHash = () => {
      const to = tabForHash(window.location.hash, personalOn.current);
      if (!to) return;
      setTab(to.tab);
      const id = to.fold;
      if (!id) return;
      setChoice((c) => ({ ...c, [id]: true }));
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el = document.getElementById(id)?.closest("section");
          if (el) scrollPageTo(Math.max(0, el.getBoundingClientRect().top + window.scrollY - 128), reduced());
        }),
      );
    };
    openHash();
    window.addEventListener("hashchange", openHash);
    return () => window.removeEventListener("hashchange", openHash);
  }, []);

  const objectiveId = data?.objective ?? objective ?? OBJECTIVES[0].id;
  const objectiveName = OBJECTIVES.find((o) => o.id === objectiveId)?.label ?? "Engagement";
  const proxy = !!OBJECTIVES.find((o) => o.id === objectiveId)?.proxy;
  const analysed = data && now !== null ? agoText(data.generatedAt, now) : null;
  const chip = learningChip(learning.status, personal.enabled);
  const enough = !!data && hasEnoughPosts(data.posts);
  // R1553: the baselines read every account, so anything narrower than every account says so on those cards.
  const narrowed = scope.kind !== "all";
  const switching = !!data && !sameScope(scope, readFor);

  return (
    <div className={cn("page-frame pb-20", loading && !switching && "opacity-60")} aria-busy={loading}>
      <header className="mt-6 grid gap-3 lg:mt-10">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="display st-title">Content Intelligence</h1>
            <p className="mt-1 text-[15px] leading-relaxed text-muted-foreground">Here&apos;s what your content is telling us.</p>
            {/* R1399: the honesty promise behind a tap; the page opens on one line. */}
            <InfoNote label="How this page works" className="mt-0.5">Every claim shows the numbers, the sample size and how confident it is, and anything a platform does not report is named instead of counted as zero.</InfoNote>
          </div>
          <div data-testid="intel-status" className="flex w-full flex-wrap items-center gap-2 xl:w-auto">
            <p className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-[13px] text-muted-foreground sm:flex-row sm:flex-wrap xl:flex-none sm:items-center sm:gap-2" aria-live="polite">
              {analysed && <span>Last analysis {analysed}</span>}
              {chip && <span className="rounded-full bg-secondary/70 px-2.5 py-1 text-xs font-semibold text-foreground hairline max-sm:bg-transparent max-sm:p-0 max-sm:font-medium max-sm:shadow-none">{chip}</span>}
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
        <div data-testid="intel-controls" className="flex min-w-0 flex-wrap items-center gap-2">
          <ScopePicker value={scope} onChange={setScope} profiles={scopeProfiles} />
          {/* R1618: the objective is a picker (four choices crowded the row on a phone); it still only changes this view.
              On a phone it drops "Judged by" for its mark. R1625 (user, 12-30): the pair ends where the profiles bar above
              it ends, on every screen, and both are its height. */}
          <SelectMenu
            value={objectiveId}
            options={OBJECTIVE_OPTIONS}
            onChange={(v) => setObjective(v)}
            label="Judged by"
            className="flex-1 bg-secondary/60 sm:max-w-80 [&>svg:last-child]:ml-auto"
            face={
              <>
                <Target className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" strokeWidth={1.8} />
                <span className="min-w-0 truncate">
                  <span className="text-muted-foreground max-sm:hidden">Judged by </span>
                  {objectiveName}
                  {proxy && <span className="ml-1.5 text-xs font-semibold text-muted-foreground">proxy</span>}
                </span>
              </>
            }
          />
          <div role="radiogroup" aria-label="Time window" className={cn(seg, "max-sm:w-full sm:flex-1")} onKeyDown={onRadioKeys}>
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
        </div>
        <p className="text-xs text-muted-foreground pwa:hidden">Your saved objective lives in Settings, Brand. Switching here only changes this view.</p>
        <ClientSwitcher value={client} onChange={switchClient} locked={!!workspaceClient} initial={initialProfiles} />
      </header>

      <SectionNav tab={tab} onTab={setTab} ready={!!data} />

      {error && (
        <p className="mt-6 rounded-2xl bg-destructive/10 p-4 text-sm font-medium text-destructive hairline" role="alert">
          {error}
          {data && " The choices above went back to the last read that loaded."}
        </p>
      )}

      {switching && (
        <div role="status" className="mt-6 grid gap-3">
          <span className="sr-only">Reading the posts of the profiles you picked...</span>
          <div aria-hidden="true" className="h-40 animate-pulse rounded-[28px] bg-secondary/50 motion-reduce:animate-none" />
          <div aria-hidden="true" className="h-28 animate-pulse rounded-[28px] bg-secondary/50 motion-reduce:animate-none" />
        </div>
      )}

      {data && (
        <TabOn.Provider value={tab}>
        <FoldProvider value={folds}>
        {/* Hidden, not unmounted: the cards that read every account keep what they already loaded. */}
        <div className={switching ? "hidden" : undefined}>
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
              {personal.enabled && narrowed && <p className="px-1 text-[13px] font-medium text-muted-foreground">{PERSONAL_ALL_ACCOUNTS_NOTE}</p>}
              {personal.enabled && <PersonalRecommendations client={client || null} />}
              {!enough && !personal.enabled && <p className="px-1 text-sm text-muted-foreground">Recommendations appear once there are enough posts in this window to compare.</p>}
            </Section>

            <Section id="intel-sec-patterns">
              <PatternBars data={data} personal={personal.enabled} predictions={predictions} allAccountsNote={narrowed} />
              {enough && (
                <>
                  <FormatPerformance formats={data.formats} objective={data.objective} />
                  <PlatformComparison formats={data.formats} />
                  <BestPerformingContent formats={data.formats} info={data.postInfo} />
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
        </div>
        </FoldProvider>
        </TabOn.Provider>
      )}

      {!data && !error && <p className="mt-6 text-sm text-muted-foreground" role="status">Reading your published posts...</p>}

      <IntelligenceSettings open={settings} onOpenChange={setSettings} personal={personal.enabled} client={client || null} />
    </div>
  );
}
