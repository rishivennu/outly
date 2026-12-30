"use client";
import { useCallback, useEffect, useState } from "react";
import { BellOff, BellRing, Laptop, RefreshCw, Send, Smartphone, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { Switch, SwitchRow } from "@/components/admin/Switch";
import { EnterRoot } from "@/components/admin/motion/EnterRoot";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { ADMIN_DEVICES_URL, adminDeviceHere, adminPushFlag, disableAdminPush, enableAdminPush, syncAdminPush } from "@/lib/client/admin-push";
import { currentSub, deniedHelp, installedNow, permission, pushSupport, type PushSupport } from "@/lib/client/push";
import { ADMIN_CATEGORY_INFO, type AdminCategory, type DeviceHealth } from "@/lib/admin/notify-core";
import type { AdminAlertState } from "@/lib/admin/notify";
import { cn } from "@/lib/utils";
import { ago, Card, CardTitle, Empty, MetricGrid, Pill, StatusBadge, Table, type Tone } from "../ui";

export type AlertsState = AdminAlertState & { publicKey: string };

const HEALTH: Record<DeviceHealth, { label: string; tone: Tone }> = {
  good: { label: "Working", tone: "ok" },
  unproven: { label: "Nothing sent yet", tone: "info" },
  trouble: { label: "Last push failed", tone: "bad" },
  muted: { label: "Muted", tone: "muted" },
  stale: { label: "Not opened lately", tone: "warn" },
};
const SENT: Record<string, { status: string; label: string }> = {
  accepted: { status: "sent", label: "Accepted" },
  pending: { status: "waiting", label: "Waiting" },
  retrying: { status: "retrying", label: "Retrying" },
  failed: { status: "failed", label: "Failed" },
  gone: { status: "failed", label: "Device gone" },
};
const KIND: Record<string, string> = { test: "Test alert", watchdog: "Watchdog alert", live: "Live chat request" };

type Here = { support: PushSupport; perm: ReturnType<typeof permission>; worker: "active" | "waiting" | "installing" | "none"; sub: boolean; flag: boolean; installed: boolean; id: string | null };

/** What this browser itself says, read again whenever the page is looked at. */
async function readHere(): Promise<Here> {
  const support = pushSupport();
  const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration("/").catch(() => undefined) : undefined;
  return {
    support,
    perm: permission(),
    worker: reg?.waiting && reg.active ? "waiting" : reg?.active ? "active" : reg?.installing || reg?.waiting ? "installing" : "none",
    sub: !!(await currentSub().catch(() => null)),
    flag: adminPushFlag(),
    installed: installedNow(),
    id: adminDeviceHere(),
  };
}

export function AlertsPanel({ initial, name }: { initial: AlertsState; name: string }) {
  const toast = useToast();
  const [s, setS] = useState(initial);
  const [here, setHere] = useState<Here | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Times are relative to when the page was read, and only drawn once mounted, so server and browser never disagree.
  const [now, setNow] = useState<number | null>(null);
  const key = initial.publicKey;

  const reload = useCallback(async () => {
    try {
      setS(await adminApi<AlertsState>("/api/admin/push"));
      setNow(Date.now());
    } catch {}
  }, []);

  useEffect(() => {
    let off = false;
    setNow(Date.now());
    void (async () => {
      const synced = await syncAdminPush(key).catch(() => false);
      const h = await readHere();
      if (off) return;
      setHere(h);
      if (synced) void reload();
    })();
    const seen = () => document.visibilityState === "visible" && void readHere().then((h) => !off && setHere(h));
    // A push that reaches this browser changes the record: show it without a reload.
    const pushed = () => window.setTimeout(() => !off && void reload(), 1500);
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("outlly:admin-events", pushed);
    return () => {
      off = true;
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("outlly:admin-events", pushed);
    };
  }, [key, reload]);

  const run = async (tag: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(tag);
    try {
      await fn();
    } catch (e) {
      toast(e instanceof Error ? e.message : "That didn't work.", "error");
    } finally {
      setBusy(null);
      setHere(await readHere());
      setNow(Date.now());
    }
  };
  const patch = <T,>(json: unknown) => adminApi<T & AdminAlertState>("/api/admin/push", { method: "PATCH", json });

  const on = !!here && here.perm === "granted" && here.sub && here.flag;
  const turnOn = () =>
    run("here", async () => {
      await enableAdminPush(key);
      toast("Alerts are on for this device. Send a test to be sure.");
      await reload();
    });
  const turnOff = () =>
    run("here", async () => {
      await disableAdminPush();
      toast("Alerts are off on this device.");
      await reload();
    });
  const test = (id?: string) =>
    run(id ? `test-${id}` : "test", async () => {
      const r = await patch<{ test: { devices: number; accepted: number; retrying: number; failed: number } }>({ action: "test", ...(id ? { id } : {}) });
      setS((x) => ({ ...x, ...r }));
      const t = r.test;
      if (!t.devices) toast("No device to send to. Turn alerts on here first, or unmute one.", "error");
      else if (t.accepted === t.devices) toast(t.devices === 1 ? "Sent. It should appear in a few seconds." : `Sent to ${t.devices} devices. They should appear in a few seconds.`);
      else if (!t.failed) toast(`${t.accepted} of ${t.devices} devices accepted it. The rest did not answer and are tried again within a minute.`);
      else toast(`${t.accepted} of ${t.devices} devices accepted it. The record below says why.`, "error");
      // The device reports back when the alert is on screen: look again shortly.
      window.setTimeout(() => void reload(), 5000);
    });
  const mute = (id: string, muted: boolean) =>
    run(`mute-${id}`, async () => {
      const r = await patch<object>({ action: "mute", id, muted });
      setS((x) => ({ ...x, ...r }));
    });
  const remove = (id: string) =>
    run(`rm-${id}`, async () => {
      if (here?.id === id) await disableAdminPush();
      else await adminApi(ADMIN_DEVICES_URL, { method: "DELETE", json: { id } });
      await reload();
      toast("Device removed.");
    });
  const prefs = (p: Record<string, unknown>, tag: string) =>
    run(tag, async () => {
      const r = await patch<object>({ action: "prefs", prefs: { ...p, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } });
      setS((x) => ({ ...x, ...r }));
    });

  const t = (d: string | null | undefined) => (now ? ago(d, now) : "");
  const live = s.devices.filter((d) => !d.muted).length;

  return (
    <EnterRoot>
      <Card data-enter className="mb-3">
        <div className="flex flex-wrap items-center gap-4">
          <span className={cn("grid h-12 w-12 shrink-0 place-items-center rounded-2xl", on ? "bg-success/15 text-success" : "bg-secondary text-muted-foreground")}>
            {on ? <BellRing className="h-5 w-5" aria-hidden /> : <BellOff className="h-5 w-5" aria-hidden />}
          </span>
          <div className="min-w-0 flex-[1_1_14rem]" aria-live="polite">
            <h2 className="text-[17px] font-semibold leading-snug">{!here ? "Checking this device" : on ? "This device gets your alerts" : "This device is silent"}</h2>
            <p className="mt-0.5 text-[13.5px] leading-relaxed text-muted-foreground">{hereText(here, on)}</p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {here?.support === "supported" && here.perm !== "denied" && (
              <Button className="max-sm:flex-1" variant={on ? "outline" : "lime"} disabled={!!busy} onClick={on ? turnOff : turnOn}>
                {on ? "Turn off here" : "Turn on alerts"}
              </Button>
            )}
            {live > 0 && (
              <Button className="max-sm:flex-1" variant={on ? "lime" : "outline"} disabled={!!busy} onClick={() => test()}>
                <Send className="h-4 w-4" aria-hidden /> {busy === "test" ? "Sending" : "Send test"}
              </Button>
            )}
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Fact label="Permission" value={!here ? "" : here.perm === "granted" ? "Allowed" : here.perm === "denied" ? "Blocked" : here.perm === "default" ? "Not asked" : "Not supported"} bad={here?.perm === "denied"} />
          <Fact label="Service worker" value={!here ? "" : { active: "Running", waiting: "Update waiting", installing: "Starting", none: "Not installed" }[here.worker]} bad={here?.worker === "none"} />
          <Fact label="Subscription" value={!here ? "" : here.sub ? "Active" : "None"} />
          <Fact label="Opened as" value={!here ? "" : here.installed ? "Installed app" : "Browser tab"} />
        </dl>
        {here?.worker === "waiting" && <p className="mt-3 text-[13px] text-muted-foreground">A newer version is ready. Close every Outlly window and open it again to finish the update.</p>}
      </Card>

      <MetricGrid className="mb-3">
        <Tile label="Last delivered" value={s.lastOk ? t(s.lastOk.at) : "Never"} sub={s.lastOk?.device || "No push accepted yet"} />
        <Tile label="Last failure" value={s.lastFail ? t(s.lastFail.at) : "None"} sub={s.lastFail ? `${s.lastFail.error ?? "No reason given"}${s.lastFail.device ? `, ${s.lastFail.device}` : ""}` : "Nothing refused in 30 days"} />
        <Tile label="Devices on" value={String(live)} sub={!s.devices.length ? "None added yet" : s.devices.length === live ? "All of them get alerts" : `${s.devices.length - live} muted`} />
        <Tile label="Waiting to retry" value={String(s.waiting)} sub="Tried again every minute" />
      </MetricGrid>

      <Card data-enter className="mb-3">
        <CardTitle action={<Button variant="ghost" size="sm" onClick={() => void run("reload", reload)} disabled={!!busy}><RefreshCw className={cn("h-4 w-4", busy === "reload" && "motion-safe:animate-spin")} aria-hidden /> Refresh</Button>}>Your devices</CardTitle>
        {s.devices.length === 0 ? (
          <Empty title={`No device gets your alerts yet, ${name}`} body="Open this page on your phone and on your computer, and turn alerts on in each." />
        ) : (
          <ul className="grid gap-2">
            {s.devices.map((d) => {
              const h = HEALTH[d.health];
              const Icon = d.platform === "ios" || d.platform === "android" ? Smartphone : Laptop;
              const me = here?.id === d.id;
              return (
                <li key={d.id} className="rounded-[18px] bg-secondary/40 p-4">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                    <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-[1_1_11rem]">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] font-medium leading-snug">
                        {d.device}, {d.client}
                        {me && <Pill tone="lime">This device</Pill>}
                        <Pill tone={h.tone}>{h.label}</Pill>
                      </p>
                      <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
                        {d.lastPushAt ? `Last push ${t(d.lastPushAt)}` : "No push yet"}
                        {d.lastShownAt ? `, seen on screen ${t(d.lastShownAt)}` : ""}
                        {`. Opened ${t(d.lastSeenAt)}.`}
                        {d.health === "trouble" && d.lastError ? ` ${d.lastError}.` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 max-sm:w-full">
                      <Button variant="ghost" size="sm" className="min-h-11" disabled={!!busy || d.muted} onClick={() => test(d.id)} aria-label={`Send a test to ${d.device}`}>
                        <Send className="h-4 w-4" aria-hidden /> Test
                      </Button>
                      <Button variant="ghost" size="icon" disabled={!!busy} onClick={() => remove(d.id)} aria-label={`Remove ${d.device}, ${d.client}`}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                      <span className="ml-auto flex min-h-11 items-center pl-2">
                        <Switch on={!d.muted} onChange={(v) => mute(d.id, !v)} label={`Alerts on ${d.device}`} disabled={!!busy} />
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="mb-3 grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <Card data-enter>
          <CardTitle hint="Everything still lands in the bell.">What reaches your devices</CardTitle>
          <div className="divide-y divide-border/60">
            {s.categories.map((c: AdminCategory) => (
              <SwitchRow key={c} label={ADMIN_CATEGORY_INFO[c].title} hint={ADMIN_CATEGORY_INFO[c].hint} on={s.prefs.push[c]} disabled={!!busy} onChange={(v) => prefs({ push: { [c]: v } }, `cat-${c}`)} />
            ))}
          </div>
        </Card>
        <Card data-enter>
          <CardTitle action={s.quietNow ? <Pill tone="info">Quiet now</Pill> : undefined}>Quiet hours</CardTitle>
          <SwitchRow label="Hold ordinary alerts" hint="Critical ones still come through: outages, failed publishing, urgent tickets, security." on={s.prefs.quiet.on} disabled={!!busy} onChange={(v) => prefs({ quiet: { on: v } }, "quiet")} />
          <div className={cn("mt-2 grid grid-cols-2 gap-3 max-[359px]:grid-cols-1", !s.prefs.quiet.on && "opacity-60")}>
            {(["start", "end"] as const).map((k) => (
              <div key={k} className="min-w-0">
                <Label htmlFor={`q-${k}`}>{k === "start" ? "From" : "Until"}</Label>
                <Input key={s.prefs.quiet[k]} id={`q-${k}`} type="time" className="mt-1.5 w-full tabular" defaultValue={s.prefs.quiet[k]} disabled={!s.prefs.quiet.on || !!busy} onBlur={(e) => e.currentTarget.value && e.currentTarget.value !== s.prefs.quiet[k] && void prefs({ quiet: { [k]: e.currentTarget.value } }, `q-${k}`)} />
              </div>
            ))}
          </div>
          <p className="mt-3 text-[13px] text-muted-foreground">Times are in {s.prefs.tz.replace(/_/g, " ")}.</p>
        </Card>
      </div>

      <Card data-enter>
        <CardTitle hint="The last 20 pushes to your devices. Shown means the device itself reported the alert on screen.">Delivery record</CardTitle>
        {s.log.length === 0 ? (
          <Empty title="Nothing sent yet" body="Turn alerts on and send a test: it appears here with what each device answered." />
        ) : (
          <Table label="Pushes to your devices" head={["Alert", "Device", "Result", "Shown", "When"]}>
            {s.log.map((l) => (
              <tr key={l.id}>
                <td className="font-medium">{l.title ?? KIND[l.kind] ?? "Alert"}</td>
                <td className="text-[13px] text-muted-foreground">{l.device}</td>
                <td>
                  <StatusBadge status={SENT[l.status]?.status ?? l.status} label={SENT[l.status]?.label} size="sm" />
                  {l.error && l.status !== "accepted" && <span className="mt-1 block text-[12.5px] text-muted-foreground">{l.error}{l.attempts > 1 ? ` (try ${l.attempts})` : ""}</span>}
                </td>
                <td className="text-[13px]">{l.clickedAt ? "Opened" : l.shownAt ? "On screen" : <span className="text-muted-foreground">No report</span>}</td>
                <td className="whitespace-nowrap text-[13px] text-muted-foreground">{t(l.sentAt ?? l.createdAt)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </EnterRoot>
  );
}

function hereText(h: Here | null, on: boolean) {
  if (!h) return "Reading what this browser allows.";
  if (h.support === "ios-needs-install") return "On an iPhone, alerts need the Home Screen app: tap Share, then Add to Home Screen, and open Outlly admin from there.";
  if (h.support === "unsupported") return "This browser can't show push notifications. Chrome, Edge, Firefox and Safari can.";
  if (h.perm === "denied") return deniedHelp();
  return on ? "They arrive even when Outlly is closed." : "Turn alerts on to hear about signups, payments and problems when Outlly is closed.";
}

function Fact({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="min-w-0 rounded-[14px] bg-secondary/40 px-3 py-2.5">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 min-h-5 text-[14px] font-medium [overflow-wrap:anywhere]", bad && "text-destructive")}>{value}</dd>
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <Card data-enter className="!p-5">
      <p className="ad-tile-label text-[12.5px] font-semibold text-muted-foreground" title={label}>{label}</p>
      <p className="ad-tile-value mt-1 min-h-8 font-display font-bold leading-tight tabular">{value}</p>
      <p className="ad-tile-sub mt-1.5 text-[12.5px] text-muted-foreground" title={sub}>{sub}</p>
    </Card>
  );
}
