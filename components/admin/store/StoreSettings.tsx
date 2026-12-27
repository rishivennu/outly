"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { Card, CardTitle, StatusBadge } from "@/components/admin/ui";
import { SwitchRow } from "@/components/admin/Switch";
import { adminApi } from "@/lib/client/admin-api";

type Secret = { set: boolean; last4: string };
export type StoreSettingsView = {
  settings: { enabled: boolean; mode: "test" | "live"; test: { apiKey: Secret; webhookSecret: Secret }; live: { webhookSecret: Secret }; supportEmail: string };
  keys: { live: boolean; test: boolean };
  webhookUrl: string;
};

/** R1594 the store's switch, its payment mode, the Dodo keys and webhooks per mode, and the support address. */
export function StoreSettings({ initial, canMoney }: { initial: StoreSettingsView; canMoney: boolean }) {
  const toast = useToast();
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState("");
  const [testKey, setTestKey] = useState("");
  const [support, setSupport] = useState(initial.settings.supportEmail);
  const s = v.settings;

  async function call(key: string, init: { method: "PUT" | "POST"; json: unknown }) {
    setBusy(key);
    try {
      const r = await adminApi<StoreSettingsView & { message?: string; ok?: boolean }>("/api/admin/store/settings", init);
      setV({ settings: r.settings, keys: r.keys, webhookUrl: r.webhookUrl });
      if (r.message) toast(r.message, r.ok === false ? "error" : "ok");
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    } finally {
      setBusy("");
    }
  }

  const save = (key: string, body: unknown, done?: string) => call(key, { method: "PUT", json: body }).then((ok) => ok && done && toast(done, "ok"));

  return (
    <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
      <Card aria-labelledby="ss-sell">
        <CardTitle action={<StatusBadge status={s.enabled ? "live" : "paused"} label={s.enabled ? "On" : "Off"} />}>
          <span id="ss-sell">Selling</span>
        </CardTitle>
        <div className="grid gap-4">
          <SwitchRow
            id="ss-on"
            label="Store is on"
            hint="Off: product pages open only with an admin preview link and nothing can be bought."
            on={s.enabled}
            disabled={!canMoney || !!busy}
            onChange={(on) => void save("enabled", { enabled: on }, on ? "The store is on." : "The store is off.")}
          />
          <div className="grid gap-1.5">
            <Label htmlFor="ss-mode">Payments</Label>
            <select
              id="ss-mode"
              value={s.mode}
              disabled={!canMoney || !!busy}
              onChange={(e) => void save("mode", { mode: e.target.value }, e.target.value === "live" ? "Live mode: real payments." : "Test mode: Dodo test cards only.")}
              className="h-11 w-full rounded-2xl border border-border/60 bg-secondary/50 px-3 text-[14px]"
            >
              <option value="test">Test mode (Dodo test cards, no real money)</option>
              <option value="live">Live mode (real payments)</option>
            </select>
          </div>
          {!canMoney && <p className="text-[13px] text-muted-foreground">Only super and finance admins change payments.</p>}
        </div>
      </Card>

      <Card aria-labelledby="ss-support">
        <CardTitle hint="Shown on product pages, the confirmation page and every delivery email.">
          <span id="ss-support">Support email</span>
        </CardTitle>
        <div className="flex flex-wrap gap-2">
          <Input id="ss-support-in" aria-labelledby="ss-support" type="email" value={support} placeholder="support@outlly.com" onChange={(e) => setSupport(e.target.value)} className="min-w-0 flex-1" />
          <Button type="button" variant="outline" disabled={!!busy || support === s.supportEmail} onClick={() => void save("support", { supportEmail: support.trim() }, "Saved.")}>
            Save
          </Button>
        </div>
      </Card>

      <ModeCard
        mode="test"
        title="Dodo Payments, test mode"
        keyState={s.test.apiKey.set ? `Key saved, ending ${s.test.apiKey.last4}` : "No test key yet"}
        hook={s.test.webhookSecret}
        hasKey={v.keys.test}
        busy={busy}
        canMoney={canMoney}
        onPing={() => void call("ping-test", { method: "POST", json: { action: "ping", mode: "test" } })}
        onConnect={() => void call("hook-test", { method: "POST", json: { action: "connect_webhook", mode: "test" } })}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="ss-test-key">Test API key</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="ss-test-key" type="password" autoComplete="off" value={testKey} placeholder="dodo_test_..." onChange={(e) => setTestKey(e.target.value)} className="min-w-0 flex-1" disabled={!canMoney} />
            <Button type="button" variant="outline" disabled={!canMoney || !!busy || !testKey.trim()} onClick={() => void save("key-test", { test: { apiKey: testKey.trim() } }, "Test key saved.").then(() => setTestKey(""))}>
              Save key
            </Button>
          </div>
        </div>
      </ModeCard>

      <ModeCard
        mode="live"
        title="Dodo Payments, live mode"
        keyState={v.keys.live ? "Uses the live key from Admin > Payments" : "No live key: add it under Admin > Payments"}
        hook={s.live.webhookSecret}
        hasKey={v.keys.live}
        busy={busy}
        canMoney={canMoney}
        onPing={() => void call("ping-live", { method: "POST", json: { action: "ping", mode: "live" } })}
        onConnect={() => void call("hook-live", { method: "POST", json: { action: "connect_webhook", mode: "live" } })}
      />

      <Card aria-labelledby="ss-hook" className="lg:col-span-2">
        <CardTitle hint="Connect registers this address on Dodo and keeps its signing secret, separately from subscriptions.">
          <span id="ss-hook">Webhook address</span>
        </CardTitle>
        <p className="[overflow-wrap:anywhere] font-mono text-[13px]">{v.webhookUrl}</p>
      </Card>
    </div>
  );
}

function ModeCard({ mode, title, keyState, hook, hasKey, busy, canMoney, onPing, onConnect, children }: { mode: "test" | "live"; title: string; keyState: string; hook: Secret; hasKey: boolean; busy: string; canMoney: boolean; onPing: () => void; onConnect: () => void; children?: React.ReactNode }) {
  return (
    <Card aria-labelledby={`ss-${mode}`}>
      <CardTitle action={<StatusBadge status={hasKey && hook.set ? "connected" : "missing_credentials"} label={hasKey && hook.set ? "Ready" : "Not ready"} />}>
        <span id={`ss-${mode}`}>{title}</span>
      </CardTitle>
      <div className="grid gap-4 text-[13.5px]">
        <p className="text-muted-foreground">{keyState}</p>
        {children}
        <p>{hook.set ? `Webhook connected (secret ending ${hook.last4}).` : "Webhook not connected yet."}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={hook.set ? "outline" : "lime"} disabled={!canMoney || !hasKey || !!busy} onClick={onConnect}>
            {busy === `hook-${mode}` ? "Connecting..." : hook.set ? "Reconnect webhook" : "Connect webhook"}
          </Button>
          <Button type="button" variant="ghost" disabled={!hasKey || !!busy} onClick={onPing}>
            {busy === `ping-${mode}` ? "Testing..." : "Test the key"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
