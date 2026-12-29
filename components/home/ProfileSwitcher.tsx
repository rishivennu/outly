"use client";
import { fmtHandle } from "@/lib/handle";
import { useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Layers, Search } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { api } from "@/lib/client/api";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { FIT_ICON, FIT_LABEL, FIT_ROW, useFitRow } from "@/lib/client/fit-row";
import { matchProfile } from "@/lib/profiles-core";
import { glideCapture, glidePlay, type GlideSnap } from "@/lib/motion/row-glide";
import type { ProfileView } from "@/lib/profiles";

/** R1618: a pick eases (fill, ring, dimming) and a tap presses in; reduced motion keeps only the change. */
const PRESS = "transition-[background-color,box-shadow,opacity] duration-200 ease-out motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait";

/**
 * Every profile a manager runs, on Home (1037). Picking one scopes Home, Content, Calendar, Analytics and the
 * composer to that account; the pick is a cookie, so it holds across pages, reloads and tabs. Switching is a
 * server refresh in place: no full reload, no sign-out, and the scroll position stays.
 */
export function ProfileSwitcher({ profiles, activeId, children }: { profiles: ProfileView[]; activeId: string | null; children?: ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [only, setOnly] = useState<Platform | null>(null);
  const [picked, setPicked] = useState(activeId);
  const [pending, start] = useTransition();
  const platforms = useMemo(() => [...new Set(profiles.map((p) => p.platform))], [profiles]);
  const shown = profiles.filter((p) => (!only || p.platform === only) && matchProfile(p, q));
  const current = profiles.find((p) => p.id === picked) ?? null;
  const platRow = useFitRow<HTMLDivElement>(only, platforms.join());
  const photoRow = useFitRow<HTMLUListElement>(picked, `${only}|${shown.map((p) => p.id).join()}`);
  const snap = useRef<GlideSnap>(null);

  const choose = async (id: string | null) => {
    if (id === picked) return;
    const before = picked;
    setPicked(id); // highlight at once; the numbers follow
    try {
      await api("/api/profiles/active", { method: "POST", json: { id } });
      start(() => router.refresh());
    } catch (e) {
      setPicked(before);
      toast(e instanceof Error ? e.message : "Couldn't switch profiles.", "error");
    }
  };

  // R1618: a platform filter glides the photos into their new places instead of swapping the row in one frame.
  const filter = (p: Platform | null) => {
    snap.current = glideCapture(photoRow.current);
    setOnly(p);
  };
  useLayoutEffect(() => {
    if (!snap.current) return;
    glidePlay(photoRow.current, snap.current);
    snap.current = null;
  }, [only, q]);

  // R1618 (user, 12-29): on a desktop too the profiles are one line of photos (each with its platform badge), not a
  // grid of tiles that pushed Home down; the name, status and posts waiting are in each photo's name and tooltip.
  return (
    <section aria-labelledby="profiles-h" className="page-frame pb-6">
      <div className="glass rounded-[28px] p-4 sm:px-5 sm:py-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-[1_1_20rem]">
            <h2 id="profiles-h" className="text-base font-semibold">Your profiles</h2>
            <p className="mt-0.5 text-[13.5px] text-muted-foreground" aria-live="polite">
              {current ? <>Working on <span className="font-medium text-foreground">{fmtHandle(current.username)}</span>. Home, Content, Calendar and Analytics show only this account.</> : <>Showing all {profiles.length} accounts. Pick one to focus on it.</>}
            </p>
            {children}
          </div>
          {profiles.length > 4 && (
            <label className="relative block w-full max-sm:hidden sm:w-56">
              <span className="sr-only">Search profiles</span>
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" className="h-11 w-full rounded-full bg-secondary/60 pl-10 pr-4 text-[14px] hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
            </label>
          )}
        </div>

        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          {platforms.length > 1 && (
            <div ref={platRow} role="group" aria-label="Filter by platform" className={cn(FIT_ROW, "max-w-full shrink-0 lg:max-w-[45%]")}>
              <button type="button" aria-pressed={only === null} aria-label="Every platform" onClick={() => filter(null)} className={cn("gchip h-11 shrink-0 whitespace-nowrap rounded-full px-4 text-sm font-medium hairline", PRESS, only === null ? "lime-bg text-[hsl(var(--lime-foreground))]" : "hover:bg-secondary/70")}>
                <span aria-hidden="true" className={FIT_LABEL}>Every platform</span>
                <span aria-hidden="true" className="hidden group-data-[fit=compact]/fit:inline">All</span>
              </button>
              {platforms.map((p) => (
                <button key={p} type="button" aria-pressed={only === p} aria-label={PLATFORM_META[p].name} title={PLATFORM_META[p].name} onClick={() => filter(only === p ? null : p)} className={cn("gchip flex h-11 shrink-0 items-center gap-2 rounded-full pl-2 pr-4 text-sm font-medium hairline", FIT_ICON, PRESS, only === p ? "lime-bg text-[hsl(var(--lime-foreground))]" : "hover:bg-secondary/70")}>
                  <PlatformOrb platform={p} size={26} />
                  <span aria-hidden="true" className={cn("whitespace-nowrap", FIT_LABEL)}>{PLATFORM_META[p].name}</span>
                </button>
              ))}
            </div>
          )}
          {platforms.length > 1 && <span className="hidden h-7 w-px shrink-0 bg-border lg:block" aria-hidden="true" />}

          <ul ref={photoRow} aria-label="Profiles" aria-busy={pending} className={cn(FIT_ROW, "flex-[1_1_16rem]")} data-testid="profile-photos">
            <li className="shrink-0" data-glide="all">
              <button type="button" aria-pressed={picked === null} aria-label="All profiles, everything combined" title="All profiles" disabled={pending} onClick={() => choose(null)} className={cn("grid h-12 w-12 place-items-center rounded-full hairline", PRESS, picked === null ? "bg-[hsl(var(--pick)/0.18)] ring-2 ring-[hsl(var(--pick))]" : "hover:bg-secondary/70")}>
                <Layers className="h-5 w-5" aria-hidden="true" />
              </button>
            </li>
            {shown.map((p) => {
              const state = p.online ? "connected" : p.status === "expired" ? "needs reconnecting" : "offline";
              const label = `${fmtHandle(p.username)} on ${PLATFORM_META[p.platform].name}, ${state}${p.scheduled > 0 ? `, ${p.scheduled} scheduled` : ""}${p.mock ? ", practice account" : ""}`;
              return (
                <li key={p.id} className="shrink-0" data-glide={`p:${p.id}`} data-glide-exit="">
                  <button type="button" aria-pressed={picked === p.id} aria-label={label} title={label} disabled={pending} onClick={() => choose(p.id)} className={cn("relative grid h-12 w-12 place-items-center rounded-full", PRESS, picked === p.id ? "ring-2 ring-[hsl(var(--pick))] ring-offset-2 ring-offset-background" : "", picked !== null && picked !== p.id && "opacity-60 [@media(hover:hover)]:hover:opacity-100")}>
                    {p.avatar ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.avatar} alt="" width={44} height={44} loading="lazy" decoding="async" className="h-11 w-11 rounded-full object-cover" referrerPolicy="no-referrer" />
                    ) : (
                      <span className="grid h-11 w-11 place-items-center rounded-full bg-secondary font-semibold" aria-hidden="true">{p.username.replace(/^@/, "").slice(0, 1).toUpperCase()}</span>
                    )}
                    <span className="absolute -bottom-0.5 -right-0.5"><PlatformOrb platform={p.platform} size={18} ring /></span>
                    {!p.online && <span className="absolute right-0 top-0 h-3 w-3 rounded-full bg-warning ring-2 ring-background" aria-hidden="true" />}
                    {p.scheduled > 0 && <span className="absolute -left-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-foreground px-1 text-[10px] font-semibold tabular-nums text-background" aria-hidden="true">{p.scheduled}</span>}
                  </button>
                </li>
              );
            })}
            {shown.length === 0 && <li className="shrink-0 px-2 text-sm text-muted-foreground">No profile matches that.</li>}
          </ul>
        </div>
      </div>
    </section>
  );
}
