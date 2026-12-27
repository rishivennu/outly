"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { Card, CardTitle, Pill } from "@/components/admin/ui";
import { SwitchRow } from "@/components/admin/Switch";
import { majorToMinor, minorToMajor } from "@/components/admin/store/form";
import { adminApi } from "@/lib/client/admin-api";
import type { MpSettingsView } from "@/lib/marketplace/views";

type Reply = MpSettingsView & { message?: string; ok?: boolean; detail?: string };
const SELECT = "h-11 w-full rounded-2xl border border-border/60 bg-secondary/50 px-3 text-[14px]";
const ERR = "text-[13px] text-[hsl(0_72%_38%)] dark:text-destructive";
const toPct = (bps: number) => String(bps / 100);
const fromPct = (s: string) => (/^\s*\d{1,3}(\.\d{1,2})?\s*$/.test(s) ? Math.round(Number(s) * 100) : null);

/** R1597 marketplace switches, Razorpay keys, fees, limits and tax rates. Only super admins save. */
export function MpSettings({ initial, canSave }: { initial: MpSettingsView; canSave: boolean }) {
  const toast = useToast();
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const s = v.settings;
  const off = !canSave || !!busy;

  async function call(key: string, init: { method: "PUT" | "POST"; json: unknown }) {
    setBusy(key);
    setProblems([]);
    try {
      const r = await adminApi<Reply>("/api/admin/marketplace/settings", init);
      setV({ settings: r.settings, gate: r.gate, keys: r.keys, webhookUrl: r.webhookUrl });
      return r;
    } catch (e) {
      const list = (e as { data?: { problems?: unknown } }).data?.problems;
      setProblems(Array.isArray(list) ? list.map(String) : [(e as Error).message]);
      toast((e as Error).message, "error");
      return null;
    } finally {
      setBusy("");
    }
  }
  const save = async (key: string, body: unknown, done: string) => {
    const r = await call(key, { method: "PUT", json: body });
    if (r) toast(done, "ok");
    return !!r;
  };

  return (
    <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
      {problems.length > 0 && (
        <div role="alert" className="rounded-2xl border border-destructive/40 p-4 lg:col-span-2">
          <p className="text-[14px] font-medium">Not saved</p>
          <ul className="mt-1 list-disc pl-5">
            {problems.map((p) => (
              <li key={p} className={ERR}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      <Card aria-labelledby="mp-sw">
        <CardTitle action={<Pill tone={s.mode === "live" ? "warn" : "muted"}>{s.mode === "live" ? "Live mode" : "Test mode"}</Pill>}>
          <span id="mp-sw">Switches</span>
        </CardTitle>
        <div className="grid gap-2">
          <SwitchRow id="mp-on" label="Storefronts" hint="Seller pages and listings are public." on={s.enabled} disabled={off} onChange={(on) => void save("enabled", { enabled: on }, on ? "Storefronts are on." : "Storefronts are off.")} />
          <SwitchRow id="mp-onb" label="Seller sign-up" hint="Creators can apply and start Razorpay onboarding." on={s.sellerOnboarding} disabled={off} onChange={(on) => void save("onb", { sellerOnboarding: on }, on ? "Seller sign-up is on." : "Seller sign-up is off.")} />
          <SwitchRow id="mp-co" label="Checkout" hint="Buyers can pay for seller products." on={s.checkout} disabled={off} onChange={(on) => void save("co", { checkout: on }, on ? "Checkout is on." : "Checkout is off.")} />
          <SwitchRow id="mp-tr" label="Transfers" hint="Seller shares are sent through Razorpay Route after the hold." on={s.transfers} disabled={off} onChange={(on) => void save("tr", { transfers: on }, on ? "Transfers are on." : "Transfers are off.")} />
          <div className="grid gap-1.5 pt-2">
            <Label htmlFor="mp-mode">Payments</Label>
            <select id="mp-mode" value={s.mode} disabled={off} className={SELECT} onChange={(e) => void save("mode", { mode: e.target.value }, e.target.value === "live" ? "Live mode." : "Test mode.")}>
              <option value="test">Test mode (Razorpay test keys, no real money)</option>
              <option value="live">Live mode (real payments)</option>
            </select>
          </div>
          {v.gate.problems.length > 0 && (
            <ul className="mt-2 grid gap-1" aria-label="Why a switch is not in effect">
              {v.gate.problems.map((p) => (
                <li key={p} className="text-[13px] text-muted-foreground">{p}</li>
              ))}
            </ul>
          )}
          {!canSave && <p className="text-[13px] text-muted-foreground">Only super admins change marketplace settings.</p>}
        </div>
      </Card>

      <Card aria-labelledby="mp-keys">
        <CardTitle action={<Pill tone={v.keys.ready ? "ok" : "bad"}>{v.keys.ready ? "Keys ready" : "Keys missing"}</Pill>} hint={s.mode === "live" ? "Live mode uses the Razorpay key pair from Admin > Payments." : undefined}>
          <span id="mp-keys">Razorpay keys</span>
        </CardTitle>
        <TestKeys v={v} off={off} busy={busy} save={save} />
      </Card>

      <Card aria-labelledby="mp-hook">
        <CardTitle hint="Add this address in the Razorpay dashboard, then save its secret above.">
          <span id="mp-hook">Webhook address</span>
        </CardTitle>
        <p className="[overflow-wrap:anywhere] font-mono text-[13px]">{v.webhookUrl}</p>
        <p className="mt-2 text-[13px] text-muted-foreground">{v.keys.webhook ? "A webhook secret is saved for this mode." : "No webhook secret for this mode yet."}</p>
      </Card>

      <RouteCheck v={v} off={off} busy={busy} call={call} toast={toast} />
      <Fees v={v} off={off} save={save} />
      <Tax v={v} off={off} save={save} />
    </div>
  );
}

type Save = (key: string, body: unknown, done: string) => Promise<boolean>;

function SecretField({ id, label, state, off, onSave, onClear }: { id: string; label: string; state: { set: boolean; last4: string }; off: boolean; onSave: (v: string) => Promise<boolean>; onClear: () => void }) {
  const [val, setVal] = useState("");
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <p className="text-[12.5px] text-muted-foreground">{state.set ? `Saved, ending ${state.last4}` : "Not saved"}</p>
      <div className="flex flex-wrap gap-2">
        <Input id={id} type="password" autoComplete="off" value={val} onChange={(e) => setVal(e.target.value)} className="min-w-0 flex-1" disabled={off} />
        <Button type="button" variant="outline" disabled={off || !val.trim()} onClick={() => void onSave(val.trim()).then((ok) => ok && setVal(""))}>
          Save
        </Button>
        {state.set && (
          <Button type="button" variant="ghost" disabled={off} onClick={onClear}>
            Clear
          </Button>
        )}
      </div>
    </div>
  );
}

function TestKeys({ v, off, busy, save }: { v: MpSettingsView; off: boolean; busy: string; save: Save }) {
  const s = v.settings;
  const [keyId, setKeyId] = useState(s.test.keyId);
  return (
    <div className="grid gap-4 text-[13.5px]">
      <p className="font-medium">Test mode</p>
      <div className="grid gap-1.5">
        <Label htmlFor="mp-tkid">Test key id</Label>
        <div className="flex flex-wrap gap-2">
          <Input id="mp-tkid" autoComplete="off" value={keyId} placeholder="rzp_test_..." onChange={(e) => setKeyId(e.target.value)} className="min-w-0 flex-1" disabled={off} />
          <Button type="button" variant="outline" disabled={off || keyId.trim() === s.test.keyId} onClick={() => void save("tkid", { test: { keyId: keyId.trim() } }, "Test key id saved.")}>
            {busy === "tkid" ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>
      <SecretField id="mp-tks" label="Test key secret" state={s.test.keySecret} off={off} onSave={(x) => save("tks", { test: { keySecret: x } }, "Test key secret saved.")} onClear={() => void save("tks", { test: { keySecret: null } }, "Test key secret cleared.")} />
      <SecretField id="mp-tws" label="Test webhook secret" state={s.test.webhookSecret} off={off} onSave={(x) => save("tws", { test: { webhookSecret: x } }, "Test webhook secret saved.")} onClear={() => void save("tws", { test: { webhookSecret: null } }, "Test webhook secret cleared.")} />
      <p className="pt-2 font-medium">Live mode</p>
      <SecretField id="mp-lws" label="Live webhook secret" state={s.live.webhookSecret} off={off} onSave={(x) => save("lws", { live: { webhookSecret: x } }, "Live webhook secret saved.")} onClear={() => void save("lws", { live: { webhookSecret: null } }, "Live webhook secret cleared.")} />
    </div>
  );
}

function RouteCheck({ v, off, busy, call, toast }: { v: MpSettingsView; off: boolean; busy: string; call: (k: string, i: { method: "POST"; json: unknown }) => Promise<Reply | null>; toast: (t: string, tone?: "ok" | "error") => void }) {
  const p = v.settings.routeProbe;
  const [acc, setAcc] = useState(p.accountId);
  const [detail, setDetail] = useState("");
  async function probe() {
    const r = await call("probe", { method: "POST", json: { action: "probe", accountId: acc.trim() || undefined } });
    if (!r) return;
    setDetail(r.detail ?? "");
    toast(r.ok ? "Route answered." : "Route check failed.", r.ok ? "ok" : "error");
  }
  return (
    <Card aria-labelledby="mp-route">
      <CardTitle action={<Pill tone={p.ok ? "ok" : "muted"}>{p.ok ? "Route works" : "Not checked"}</Pill>} hint="Live checkout needs a passing check with the current keys.">
        <span id="mp-route">Route check</span>
      </CardTitle>
      <div className="grid gap-3 text-[13.5px]">
        {p.at && <p className="text-muted-foreground">Last check {new Date(p.at).toLocaleString("en-IN")}{p.accountId ? ` with ${p.accountId}` : ""}: {p.ok ? "passed" : "failed"}.</p>}
        <div className="grid gap-1.5">
          <Label htmlFor="mp-acc">Linked account id</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="mp-acc" autoComplete="off" value={acc} placeholder="acc_..." onChange={(e) => setAcc(e.target.value)} className="min-w-0 flex-1" disabled={off} />
            <Button type="button" variant="outline" disabled={off || !v.keys.ready} onClick={() => void probe()}>
              {busy === "probe" ? "Checking..." : "Check Route"}
            </Button>
          </div>
        </div>
        {detail && <p role="status">{detail}</p>}
      </div>
    </Card>
  );
}

function Fees({ v, off, save }: { v: MpSettingsView; off: boolean; save: Save }) {
  const s = v.settings;
  const [f, setF] = useState({ commission: toPct(s.commissionBps), minCommission: minorToMajor(s.minCommissionMinor), holdDays: String(s.holdDays), feeBearer: s.feeBearer, minPrice: minorToMajor(s.minPriceMinor), maxPrice: minorToMajor(s.maxPriceMinor), termsVersion: s.termsVersion });
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = { commissionBps: fromPct(f.commission), minCommissionMinor: majorToMinor(f.minCommission || "0"), holdDays: /^\d{1,2}$/.test(f.holdDays.trim()) ? Number(f.holdDays) : null, feeBearer: f.feeBearer, minPriceMinor: majorToMinor(f.minPrice), maxPriceMinor: majorToMinor(f.maxPrice), termsVersion: f.termsVersion.trim() };
    const bad = Object.entries(body).find(([, x]) => x === null || x === "");
    if (bad) return setErr("Check the highlighted numbers: percent like 5 or 7.5, amounts in rupees, hold days 0-90.");
    setErr("");
    void save("fees", body, "Fees and limits saved.");
  }
  return (
    <Card aria-labelledby="mp-fees">
      <CardTitle hint="Changes apply to new orders. Orders already paid keep the split they were sold with.">
        <span id="mp-fees">Fees and limits</span>
      </CardTitle>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2" noValidate>
        <Field id="mp-com" label="Commission (%)" value={f.commission} onChange={set("commission")} off={off} mode="decimal" />
        <Field id="mp-minc" label="Minimum commission (₹)" value={f.minCommission} onChange={set("minCommission")} off={off} mode="decimal" />
        <Field id="mp-hold" label="Hold before transfer (days)" value={f.holdDays} onChange={set("holdDays")} off={off} mode="numeric" />
        <div className="grid gap-1.5">
          <Label htmlFor="mp-fb">Razorpay fee paid by</Label>
          <select id="mp-fb" value={f.feeBearer} onChange={set("feeBearer")} disabled={off} className={SELECT}>
            <option value="platform">Outlly</option>
            <option value="seller">The seller</option>
          </select>
        </div>
        <Field id="mp-minp" label="Lowest price (₹)" value={f.minPrice} onChange={set("minPrice")} off={off} mode="decimal" />
        <Field id="mp-maxp" label="Highest price (₹)" value={f.maxPrice} onChange={set("maxPrice")} off={off} mode="decimal" />
        <Field id="mp-terms" label="Seller terms version" value={f.termsVersion} onChange={set("termsVersion")} off={off} />
        {err && <p role="alert" className={`${ERR} sm:col-span-2`}>{err}</p>}
        <div className="sm:col-span-2">
          <Button type="submit" variant="lime" disabled={off}>Save fees and limits</Button>
        </div>
      </form>
    </Card>
  );
}

function Field({ id, label, value, onChange, off, mode }: { id: string; label: string; value: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void; off: boolean; mode?: "decimal" | "numeric" }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={onChange} disabled={off} inputMode={mode} autoComplete="off" />
    </div>
  );
}

function Tax({ v, off, save }: { v: MpSettingsView; off: boolean; save: Save }) {
  const t = v.settings.tax;
  const [f, setF] = useState({ gst: toPct(t.gstBps), tds: toPct(t.tdsBps), tdsNoPan: toPct(t.tdsNoPanBps), tdsExempt: minorToMajor(t.tdsExemptMinor), tcs: toPct(t.tcsBps), note: t.note });
  const [on, setOn] = useState({ gstOnCommission: t.gstOnCommission, applyTds: t.applyTds, applyTcs: t.applyTcs });
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const tax = { ...on, gstBps: fromPct(f.gst), tdsBps: fromPct(f.tds), tdsNoPanBps: fromPct(f.tdsNoPan), tdsExemptMinor: majorToMinor(f.tdsExempt || "0"), tcsBps: fromPct(f.tcs), note: f.note.trim().slice(0, 500) };
    if (Object.values(tax).some((x) => x === null)) return setErr("Rates are percent like 18 or 0.1; the threshold is in rupees.");
    setErr("");
    void save("tax", { tax }, "Tax rates saved.");
  }
  return (
    <Card aria-labelledby="mp-tax" className="lg:col-span-2">
      <CardTitle hint="These rates are set here by an admin. A chartered accountant must confirm every rate and threshold before checkout is on.">
        <span id="mp-tax">Tax</span>
      </CardTitle>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" noValidate>
        <div className="grid gap-1 sm:col-span-2 lg:col-span-3">
          <SwitchRow id="mp-gst" label="GST on commission" on={on.gstOnCommission} disabled={off} onChange={(x) => setOn({ ...on, gstOnCommission: x })} />
          <SwitchRow id="mp-tds" label="Deduct TDS" on={on.applyTds} disabled={off} onChange={(x) => setOn({ ...on, applyTds: x })} />
          <SwitchRow id="mp-tcs" label="Collect TCS" on={on.applyTcs} disabled={off} onChange={(x) => setOn({ ...on, applyTcs: x })} />
        </div>
        <Field id="mp-gstr" label="GST rate (%)" value={f.gst} onChange={set("gst")} off={off} mode="decimal" />
        <Field id="mp-tdsr" label="TDS rate (%)" value={f.tds} onChange={set("tds")} off={off} mode="decimal" />
        <Field id="mp-tdsn" label="TDS rate without PAN (%)" value={f.tdsNoPan} onChange={set("tdsNoPan")} off={off} mode="decimal" />
        <Field id="mp-tdse" label="TDS threshold per year (₹)" value={f.tdsExempt} onChange={set("tdsExempt")} off={off} mode="decimal" />
        <Field id="mp-tcsr" label="TCS rate (%)" value={f.tcs} onChange={set("tcs")} off={off} mode="decimal" />
        <div className="grid gap-1.5 sm:col-span-2 lg:col-span-3">
          <Label htmlFor="mp-taxn">Note</Label>
          <Textarea id="mp-taxn" value={f.note} onChange={set("note")} disabled={off} rows={2} maxLength={500} />
        </div>
        {err && <p role="alert" className={`${ERR} sm:col-span-2 lg:col-span-3`}>{err}</p>}
        <div className="sm:col-span-2 lg:col-span-3">
          <Button type="submit" variant="lime" disabled={off}>Save tax rates</Button>
        </div>
      </form>
    </Card>
  );
}
