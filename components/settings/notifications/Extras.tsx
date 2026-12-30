"use client";
import { useEffect, useMemo, useState } from "react";
import { BellOff, BellRing, Check } from "lucide-react";
import { PlatformLogo } from "@/components/brand/brands";
import { Button } from "@/components/ui/button";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { FREQS, MUTE_FOREVER, VIEW_PICKS, mutedNow, type CategoryId, type Freq, type NotifyPatch, type NotifyPrefs } from "@/lib/notify-core";
import { MILESTONE_MODES, shortCount, type MilestoneMode } from "@/lib/milestones/core";
import { fmtHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { Choice, Expand, Switch } from "./parts";

/*
 * R1623: the parts of Settings > Notifications that decide how much, not whether: one tap to hold everything that can
 * wait, how often a group speaks, which view counts are worth it, and which accounts to hear about.
 */
export type SourceAccount = { id: string; platform: Platform; username: string; avatar: string | null };
type Save = (p: NotifyPatch, done?: string) => void;

export const freqText = (f: Freq) => (f === "instant" ? "Right away" : f === "daily" ? "Once a day, at 7 PM" : "Once a week, on Sunday");

const HOUR = 3_600_000;
const MUTES = ["hour", "morning", "forever"] as const;
type Mute = (typeof MUTES)[number];
const muteText = (m: Mute) => (m === "hour" ? "For 1 hour" : m === "morning" ? "Until tomorrow morning" : "Until I turn them on");
export function muteUntil(m: Mute, now = new Date()): string {
  if (m === "forever") return MUTE_FOREVER;
  if (m === "hour") return new Date(now.getTime() + HOUR).toISOString();
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.toISOString();
}
function untilText(mute: string) {
  if (mute === MUTE_FOREVER) return "until you turn them back on";
  const at = new Date(mute);
  const today = new Date().toDateString() === at.toDateString();
  return `until ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", ...(today ? {} : { weekday: "long" }) }).format(at)}`;
}

/** One row over the whole list: hold everything that can wait. What breaks a post, a payment or the account still rings. */
export function MuteCard({ prefs, saving, onSave }: { prefs: NotifyPrefs; saving: boolean; onSave: Save }) {
  const on = mutedNow(prefs, new Date());
  // "until 8:00" is this device's clock and language, which the server does not know: drawn once we are on it.
  const [here, setHere] = useState(false);
  useEffect(() => setHere(true), []);
  const Icon = on ? BellOff : BellRing;
  return (
    <div className="nf-card flex flex-wrap items-center gap-x-4 gap-y-3 p-5 sm:px-6" style={{ "--i": 1 } as React.CSSProperties} suppressHydrationWarning>
      <span className="nf-icon" aria-hidden="true"><Icon className="h-5 w-5" /></span>
      <div className="min-w-[11rem] flex-1">
        <p className="text-[16px] font-semibold">{on ? "Only important alerts right now" : "Need some quiet?"}</p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{on ? `The rest wait in the bell${here ? ` ${untilText(prefs.mute!)}` : ""}.` : "Mute everything that can wait. Failed posts, sign-ins and payments still ring."}</p>
      </div>
      {on ? (
        <Button variant="outline" disabled={saving} onClick={() => onSave({ mute: null }, "Every alert rings again.")}>Unmute</Button>
      ) : (
        <Choice value={"" as Mute} options={MUTES} label="Mute" disabled={saving} format={(m) => (m ? muteText(m) : "Mute")} onChange={(m) => onSave({ mute: muteUntil(m) }, `Muted ${muteText(m).toLowerCase().replace(" i ", " you ")}.`)} />
      )}
    </div>
  );
}

export function HowOften({ id, prefs, saving, onSave }: { id: CategoryId; prefs: NotifyPrefs; saving: boolean; onSave: Save }) {
  const every = prefs.freq[id] ?? "instant";
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-[12rem]">
        <p className="text-[15px] font-medium leading-snug">How often</p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
          {every === "instant" ? "Each one reaches your phone as it happens." : "Gathered into one note. They are in the bell straight away."}
          {id === "publishing" && every !== "instant" ? " Failed and late posts still come right away." : ""}
        </p>
      </div>
      <Choice value={every} options={FREQS} label="How often" disabled={saving} format={freqText} onChange={(v) => onSave({ freq: { id, every: v } }, `${freqText(v)}.`)} />
    </div>
  );
}

const MODE_TEXT: Record<MilestoneMode, string> = { smart: "The ones that are big for you", all: "Every milestone", custom: "The ones I pick" };

/** Which view counts are worth a notice. "Big for you" leaves out what your posts pass every time. */
export function MilestonePicks({ prefs, saving, onSave }: { prefs: NotifyPrefs; saving: boolean; onSave: Save }) {
  const { mode, views } = prefs.ms;
  return (
    <div className="pb-3">
      <div className="-mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[14px] text-muted-foreground">Tell me about</span>
        <Choice value={mode} options={MILESTONE_MODES} label="Which milestones" disabled={saving} format={(m) => MODE_TEXT[m]} onChange={(m) => onSave({ ms: { mode: m } }, `${MODE_TEXT[m].replace("I pick", "you pick")}.`)} />
      </div>
      <Expand open={mode === "custom"}>
        <div role="group" aria-label="View counts" className="grid grid-cols-5 gap-2 pt-3">
          {VIEW_PICKS.map((v) => {
            const on = views.includes(v);
            return (
              <button key={v} type="button" aria-pressed={on} disabled={saving} onClick={() => onSave({ ms: { views: on ? views.filter((x) => x !== v) : [...views, v] } })} className={cn("nf-pick", on && "is-on")}>
                {on && <Check className="h-3.5 w-3.5 max-sm:hidden" aria-hidden="true" />}
                {shortCount(v)}
              </button>
            );
          })}
        </div>
        {views.length === 0 && <p className="pt-2 text-[13px] text-muted-foreground">Nothing picked, so no view milestones.</p>}
      </Expand>
    </div>
  );
}

/** Per platform, and per account where a platform has more than one. */
export function Sources({ accounts, prefs, saving, onSave }: { accounts: SourceAccount[]; prefs: NotifyPrefs; saving: boolean; onSave: Save }) {
  const by = useMemo(() => {
    const m = new Map<Platform, SourceAccount[]>();
    for (const a of accounts) m.set(a.platform, [...(m.get(a.platform) ?? []), a]);
    return [...m];
  }, [accounts]);
  if (!by.length) return null;
  return (
    <section id="nf-sources" aria-labelledby="nf-sources-h" className="nf-section">
      <h2 id="nf-sources-h" className="nf-h2">Accounts</h2>
      <p className="mt-1 text-sm text-muted-foreground">Whose news you hear. A failed post or a lost sign-in always gets through.</p>
      <div className="nf-card mt-4 px-5 sm:px-6" style={{ "--i": 5 } as React.CSSProperties}>
        <ul className="nf-rows">
          {by.map(([p, list]) => {
            const on = !prefs.off.platforms.includes(p);
            const name = PLATFORM_META[p].name;
            const many = list.length > 1;
            return (
              <li key={p} className="py-1.5">
                <div className="flex min-h-[56px] items-center gap-3">
                  <span className="nf-icon" aria-hidden="true"><PlatformLogo platform={p} className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium">{name}</p>
                    <p className="truncate text-[13px] text-muted-foreground">{many ? `${list.length} accounts` : fmtHandle(list[0].username)}</p>
                  </div>
                  <Switch on={on} label={`${name} notifications`} disabled={saving} onChange={(v) => onSave({ source: { platform: p, on: v } }, `${name} ${v ? "on" : "off"}.`)} />
                </div>
                {many && (
                  <Expand open={on}>
                    <ul className="pb-2 pl-[3.5rem] max-[359px]:pl-0">
                      {list.map((a) => {
                        const heard = !prefs.off.accounts.includes(a.id);
                        return (
                          <li key={a.id} className="flex min-h-[48px] items-center gap-3">
                            <AccountAvatar src={a.avatar} name={a.username} className="h-8 w-8" />
                            <span className="min-w-0 flex-1 truncate text-[14px]">{fmtHandle(a.username)}</span>
                            <Switch on={heard} label={`${fmtHandle(a.username)} on ${name}`} disabled={saving} onChange={(v) => onSave({ source: { account: a.id, on: v } }, `${fmtHandle(a.username)} ${v ? "on" : "off"}.`)} />
                          </li>
                        );
                      })}
                    </ul>
                  </Expand>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
