"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Download, Repeat2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { fmt, useUser, useUserKey } from "@/components/shell/UserContext";
import { ContentHeader } from "@/components/content/ContentTabs";
import { api, ApiError } from "@/lib/client/api";
import { tabKey, writeTab } from "@/lib/client/tab-state";
import { VAULT_VIEW } from "@/lib/content-tabs";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn, compact } from "@/lib/utils";
import { VAULT_FILTERS, VAULT_Q_MAX, VAULT_SORTS, type SyncView, type VaultFilter, type VaultItem, type VaultSort } from "@/lib/vault/core";
import type { VaultAccount, VaultList } from "@/lib/vault/list";
import { AVAILABILITY_WORD, DATE_WORD, MEDIA_WORD, STATUS_WORD, handleOf, listParams, metricBits, pickFromParam, pickLabel, type AccountPick, type ListState } from "@/lib/vault/view";
import { AccountSwitcher } from "./AccountSwitcher";
import { SyncBar } from "./SyncBar";
import { VaultDetail, type DetailFocus } from "./VaultDetail";
import { VaultBadge, VaultThumb } from "./parts";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const SORT_WORD: Record<VaultSort, string> = { newest: "Newest first", oldest: "Oldest first", performance: "Most views first" };
const FIELD = cn("h-11 rounded-full bg-secondary/50 px-4 text-[15px] hairline", FOCUS);

export type VaultStart = ListState & { accounts: string[] | null; item: string | null };

/**
 * R1495: the Content Vault. Every post this person may see in one place: published through Outlly, published
 * elsewhere and imported from the account's own history, drafts, scheduled posts and uploads never used. Pick the
 * accounts at the top, filter and search, open one to download it or make a draft from it for other accounts.
 */
export function ContentVault({ initial, accounts: firstAccounts, start }: { initial: VaultList; accounts: VaultAccount[]; start: VaultStart }) {
  const toast = useToast();
  const { timezone } = useUser();
  const tz = timezone || "UTC";
  const day = useCallback((iso: string) => fmt(iso, tz, { day: "numeric", month: "short", year: "numeric" }), [tz]);
  const time = useCallback((iso: string) => fmt(iso, tz, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }), [tz]);
  // R1502: the item window's date, once, with its year ("Dec 23, 2026, 7:00 PM"; it read "Dec 23, 2026, Dec 23, 7:00 PM").
  const stamp = useCallback((iso: string) => fmt(iso, tz, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }), [tz]);

  const [accounts, setAccounts] = useState<VaultAccount[]>(firstAccounts);
  const [pick, setPick] = useState<AccountPick>(() => pickFromParam(start.accounts, firstAccounts));
  const [filter, setFilter] = useState<VaultFilter>(start.filter);
  const [sort, setSort] = useState<VaultSort>(start.sort);
  const [q, setQ] = useState(start.q);
  const [platform, setPlatform] = useState<Platform | null>(start.platform);
  const [from, setFrom] = useState(start.from);
  const [to, setTo] = useState(start.to);
  const [list, setList] = useState<VaultList>(initial);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ key: string; focus: DetailFocus } | null>(start.item ? { key: start.item, focus: null } : null);
  const first = useRef(true);
  const seq = useRef(0);

  const state: ListState = useMemo(() => ({ filter, sort, q, platform, from, to }), [filter, sort, q, platform, from, to]);
  const params = useMemo(() => listParams(state, pick), [state, pick]);
  const key = params.toString();

  // The address keeps the view, so a refresh or a shared link opens on it (and on the open item).
  useEffect(() => {
    const p = new URLSearchParams(key);
    if (open) p.set("item", open.key);
    const s = p.toString();
    window.history.replaceState(window.history.state, "", s ? `/content/vault?${s}` : "/content/vault");
  }, [key, open]);
  // R1497: and the Content Vault tab reopens it (the filters and accounts, never the open item) for half an hour.
  const who = useUserKey();
  useEffect(() => {
    const mem = tabKey(who, VAULT_VIEW);
    if (mem) writeTab(mem, key);
  }, [key, who]);

  const read = useCallback(
    async (quiet = false) => {
      const mine = ++seq.current;
      if (!quiet) setLoading(true);
      setError(null);
      try {
        const r = await api<VaultList & { accounts: VaultAccount[] }>(key ? `/api/content-library?${key}` : "/api/content-library");
        if (seq.current !== mine) return;
        setList({ items: r.items, total: r.total, truncated: r.truncated, nextOffset: r.nextOffset });
        setAccounts(r.accounts);
      } catch (e) {
        if (seq.current === mine && !quiet) setError(e instanceof ApiError ? e.message : "The vault didn't load. Try again in a moment.");
      } finally {
        if (seq.current === mine) setLoading(false);
      }
    },
    [key],
  );

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    // Typing waits a moment; a tap is felt at once either way.
    const t = setTimeout(() => void read(), 250);
    return () => clearTimeout(t);
  }, [read]);

  const loadMore = async () => {
    if (list.nextOffset === null || more) return;
    const mine = seq.current;
    setMore(true);
    try {
      const r = await api<VaultList>(`/api/content-library?${listParams(state, pick, list.nextOffset).toString()}`);
      if (seq.current !== mine) return;
      setList((cur) => ({ ...r, items: [...cur.items, ...r.items.filter((i) => !cur.items.some((c) => c.key === i.key))] }));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The next items didn't load. Try again.", "error");
    } finally {
      setMore(false);
    }
  };

  const onSync = useCallback((views: SyncView[]) => {
    setAccounts((cur) => cur.map((a) => ({ ...a, sync: views.find((v) => v.accountId === a.id) ?? a.sync })));
  }, []);

  const inView = useMemo(() => (pick && pick.length ? accounts.filter((a) => pick.includes(a.id)) : accounts), [accounts, pick]);
  const platforms = useMemo(() => [...new Set(accounts.map((a) => a.platform))], [accounts]);
  const filtered = filter !== "all" || !!q.trim() || !!platform || !!from || !!to || !!(pick && pick.length);
  const clear = () => {
    setFilter("all");
    setQ("");
    setPlatform(null);
    setFrom("");
    setTo("");
    setPick(null);
  };
  const card = open ? (list.items.find((i) => i.key === open.key) ?? null) : null;
  const count = list.items.length;

  return (
    <div className="page-frame pb-16 pt-8 lg:pt-14">
      {/* R1497: the Content tabs under the heading replace the back link. */}
      <ContentHeader
        eyebrow="Content Vault"
        title="Everything you posted, in one place."
        lede={<p className="mt-2 max-w-2xl text-sm text-muted-foreground pwa:hidden">Posts made through Outlly, past posts imported from your accounts, drafts and unused uploads. Download an original or turn it into a new draft for other accounts.</p>}
      />

      {/* R1502: the accounts as pills, platforms on top and their profiles under them. */}
      <div className="mt-5">
        <AccountSwitcher accounts={accounts} pick={pick} onPick={setPick} />
      </div>

      <SyncBar accounts={inView} all={!pick || !pick.length} onSync={onSync} onFinished={() => void read(true)} time={time} />

      <div role="group" aria-label="Show" className="scrollbar-none -mx-1 mt-6 flex gap-2 overflow-x-auto px-1 pb-1">
        {VAULT_FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={cn("min-h-11 shrink-0 rounded-full px-4 text-sm transition-colors", FOCUS, filter === f.id ? "bg-foreground font-medium text-background" : "bg-secondary/50 text-muted-foreground hairline hover:text-foreground")}>
            {f.label}
          </button>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="relative min-w-0 flex-1 basis-64">
          <label htmlFor="vault-q" className="sr-only">
            Search captions and titles
          </label>
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input id="vault-q" type="search" value={q} maxLength={VAULT_Q_MAX} placeholder="Search captions and titles" autoComplete="off" onChange={(e) => setQ(e.target.value)} className={cn(FIELD, "w-full pl-11")} />
        </div>
        <label className="grid gap-1 text-[13px] text-muted-foreground">
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as VaultSort)} className={cn(FIELD, "text-foreground")}>
            {VAULT_SORTS.map((s) => (
              <option key={s} value={s}>
                {SORT_WORD[s]}
              </option>
            ))}
          </select>
        </label>
        {platforms.length > 1 && (
          <label className="grid gap-1 text-[13px] text-muted-foreground">
            Platform
            <select value={platform ?? ""} onChange={(e) => setPlatform((e.target.value || null) as Platform | null)} className={cn(FIELD, "text-foreground")}>
              <option value="">All platforms</option>
              {platforms.map((p) => (
                <option key={p} value={p}>
                  {PLATFORM_META[p].name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="grid gap-1 text-[13px] text-muted-foreground">
          From
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={cn(FIELD, "text-foreground")} />
        </label>
        <label className="grid gap-1 text-[13px] text-muted-foreground">
          To
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={cn(FIELD, "text-foreground")} />
        </label>
      </div>

      <p role="status" aria-live="polite" className="mt-4 text-[13px] text-muted-foreground">
        {loading ? "Looking..." : error || !count ? "" : `${list.total > count ? `${count} of ${list.total}` : count} ${list.total === 1 ? "item" : "items"}${pick && pick.length ? ` for ${pickLabel(pick, accounts)}` : ""}`}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {list.truncated && <p className="mt-1 text-[13px] text-muted-foreground">There is more here than one view reads. Pick an account, a platform or dates to see older items.</p>}

      {!loading && !error && count === 0 ? (
        <div data-vault-empty className="mt-6 grid place-items-center rounded-[28px] bg-secondary/40 px-6 py-14 text-center hairline">
          <p className="text-lg font-semibold">{filtered ? "Nothing matches that." : accounts.length ? "Nothing here yet." : "Connect an account to start."}</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {filtered ? "Try other words, or clear the filters." : accounts.length ? "Import past posts above, or make a post: it will be kept here." : "Connect your accounts, then import their past posts here."}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {filtered ? (
              <Button variant="outline" onClick={clear}>
                Clear filters
              </Button>
            ) : (
              <Button asChild variant="lime">
                <Link href={accounts.length ? "/create" : "/accounts"}>{accounts.length ? "New post" : "Connect accounts"}</Link>
              </Button>
            )}
          </div>
        </div>
      ) : (
        <ul data-vault-grid className={cn("mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5", loading && "opacity-60")}>
          {list.items.map((i) => (
            <VaultCard key={i.key} item={i} day={day} onOpen={(focus) => setOpen({ key: i.key, focus })} />
          ))}
        </ul>
      )}

      {list.nextOffset !== null && !loading && count > 0 && (
        <div className="mt-8 flex justify-center">
          <Button variant="outline" disabled={more} onClick={() => void loadMore()}>
            {more ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}

      <VaultDetail itemKey={open?.key ?? null} card={card} focus={open?.focus ?? null} onClose={() => setOpen(null)} onChanged={() => void read(true)} day={day} time={stamp} />
    </div>
  );
}

function VaultCard({ item, day, onOpen }: { item: VaultItem; day: (iso: string) => string; onOpen: (focus: DetailFocus) => void }) {
  const st = STATUS_WORD[item.status];
  const who = item.accounts.length ? (item.accounts.length === 1 ? handleOf({ username: item.accounts[0].label }) : `${item.accounts.length} accounts`) : null;
  const words = item.title?.trim() || item.caption?.trim() || null;
  const metrics = metricBits(item, compact);
  const name = words ? words.slice(0, 80) : MEDIA_WORD[item.mediaType];
  const noFile = item.availability === "unavailable" || item.mediaType === "text";
  return (
    <li data-vault-item={item.key} className="flex min-w-0 flex-col overflow-hidden rounded-[22px] bg-card/70 hairline">
      <button type="button" onClick={() => onOpen(null)} aria-label={`Open ${name}`} className={cn("flex min-w-0 flex-1 flex-col text-left", FOCUS)}>
        <div className="relative">
          <VaultThumb item={item} className="aspect-[4/5] w-full" />
          <span className="absolute left-2 top-2 rounded-full bg-background/85 px-2.5 py-1 text-xs font-medium backdrop-blur">{MEDIA_WORD[item.mediaType]}</span>
          {item.platforms.length > 0 && (
            <span className="absolute right-2 top-2 flex -space-x-1.5" aria-hidden="true">
              {item.platforms.slice(0, 3).map((p) => (
                <PlatformOrb key={p} platform={p} size={24} ring />
              ))}
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
          <VaultBadge label={st.label} tone={st.tone} className="self-start" />
          {words ? <p className="line-clamp-2 break-words text-sm font-medium">{words}</p> : <p className="text-sm text-muted-foreground">No caption</p>}
          {who && <p className="truncate text-[13px] text-muted-foreground">{who}{item.platforms.length === 1 ? ` · ${PLATFORM_META[item.platforms[0]].name}` : ""}</p>}
          {item.date && (
            <p className="text-[13px] text-muted-foreground">
              {DATE_WORD[item.dateKind]} {day(item.date)}
            </p>
          )}
          {metrics.length > 0 && <p className="tabular truncate text-[13px] text-muted-foreground">{metrics.join(" · ")}</p>}
          {(item.exported || item.republished > 0 || item.availability !== "stored") && (
            <p className="text-[12px] text-muted-foreground">
              {[item.availability !== "stored" && item.mediaType !== "text" ? AVAILABILITY_WORD[item.availability] : null, item.exported ? "Downloaded before" : null, item.republished > 0 ? `Republished ${item.republished}×` : null].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      </button>
      <div className="flex gap-1 border-t border-border/60 p-1.5">
        <button type="button" onClick={() => onOpen("republish")} className={cn("inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full text-[13px] font-medium hover:bg-secondary", FOCUS)}>
          <Repeat2 className="h-4 w-4" aria-hidden="true" /> Republish<span className="sr-only">: {name}</span>
        </button>
        {!noFile && (
          <button type="button" onClick={() => onOpen("download")} className={cn("inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full text-[13px] font-medium hover:bg-secondary", FOCUS)}>
            <Download className="h-4 w-4" aria-hidden="true" /> Download<span className="sr-only">: {name}</span>
          </button>
        )}
      </div>
    </li>
  );
}
