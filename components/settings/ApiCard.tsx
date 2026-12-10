"use client";
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { KeyRound, Loader2, Send, Trash2, Webhook as WebhookIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { CopyButton } from "@/components/ui/copy-button";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { WEBHOOK_EVENTS, type WebhookEvent } from "@/lib/webhook-events";
import type { ApiKeyView } from "@/lib/api-keys";
import type { DeliveryView, WebhookView } from "@/lib/webhooks";
import { cn } from "@/lib/utils";
import { McpHelp } from "@/components/settings/McpHelp";

type Overview = { allowed: boolean; planName: string; block: string | null; owner: boolean; keys: ApiKeyView[]; webhooks: WebhookView[] | null };

const EVENT_LABEL: Record<WebhookEvent, string> = {
  "post.published": "Post published",
  "post.failed": "Post failed",
  "post.scheduled": "Post scheduled",
  "account.disconnected": "Account needs reconnecting",
  "account.connected": "Account connected",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Never");
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** A confirm step, a removed row or a dismissed secret unmounts the control the keyboard was on: focus the first of `want` that is there. */
function useRefocus(root: RefObject<HTMLElement | null>) {
  const [want, setWant] = useState<string[] | null>(null);
  useEffect(() => {
    if (!want) return;
    setWant(null);
    for (const sel of want) {
      const el = root.current?.querySelector<HTMLElement>(sel);
      if (el) return el.focus();
    }
  }, [want, root]);
  return setWant;
}

/** Shown once, right after it is made: the key or the signing secret, with a copy button. */
function OnceSecret({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // It appears below the form: move there, so a screen reader reads it and Copy is one Tab away.
  useEffect(() => box.current?.focus(), []);
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label={label} className="mt-4 rounded-2xl bg-lime/10 p-4 outline-none hairline focus-visible:ring-2 focus-visible:ring-ring">
      <p className="text-[14px] font-medium">{label}</p>
      <p className="mt-1 text-[13px] text-muted-foreground">Copy it now. You won&apos;t see it again.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code className="w-full min-w-0 break-all rounded-xl sm:w-auto sm:flex-1 bg-background/70 px-3 py-2 font-mono text-[13px]">{value}</code>
        <CopyButton text={value} label="Copy" what={label} variant="outline" className="h-11" />
        <Button variant="ghost" className="h-11" onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}

function KeysSection({ keys, allowed, onChange }: { keys: ApiKeyView[]; allowed: boolean; onChange: (k: ApiKeyView[]) => void }) {
  const toast = useToast();
  const id = useId();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRefocus(root);
  const home = ["[data-focus=key-name]", "[data-focus=keys-h]"];

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy("new");
    try {
      const r = await api<{ key: string; apiKey: ApiKeyView }>("/api/developer/keys", { method: "POST", json: { name } });
      onChange([r.apiKey, ...keys]);
      setFresh(r.key);
      setName("");
    } catch (err) {
      toast(errText(err, "Couldn't make the key. Check your connection and try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function revoke(k: ApiKeyView) {
    setBusy(k.id);
    try {
      await api(`/api/developer/keys/${k.id}`, { method: "DELETE" });
      onChange(keys.filter((x) => x.id !== k.id));
      toast(`${k.name} revoked`, "ok");
    } catch (err) {
      toast(errText(err, "Couldn't revoke it. Check your connection and try again."), "error");
    } finally {
      setBusy(null);
      setConfirm(null);
      refocus([`[data-focus="revoke-${k.id}"]`, ...home]);
    }
  }

  return (
    <div ref={root}>
      <h3 tabIndex={-1} data-focus="keys-h" className="flex items-center gap-2 text-[15px] font-semibold outline-none"><KeyRound className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> API keys</h3>
      <p className="mt-1 text-[13px] text-muted-foreground">A key acts as you in this studio. Send it as Authorization: Bearer followed by the key.</p>
      {allowed && (
        <form onSubmit={create} className="mt-3 flex flex-wrap items-end gap-2">
          <div className="min-w-[200px] flex-1">
            <Label htmlFor={`${id}-name`}>Key name</Label>
            <Input id={`${id}-name`} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Zapier" required data-focus="key-name" />
          </div>
          <Button type="submit" variant="lime" className="h-11" disabled={busy !== null || !name.trim()}>
            {busy === "new" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            Create key
          </Button>
        </form>
      )}
      {fresh && <OnceSecret label="Your new API key" value={fresh} onDone={() => { setFresh(null); refocus(home); }} />}
      {keys.length === 0 ? (
        <p className="mt-3 text-[13px] text-muted-foreground">No keys yet.</p>
      ) : (
        <ul className="mt-4 overflow-hidden rounded-2xl hairline" aria-label="API keys">
          {keys.map((k, i) => (
            <li key={k.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3", i > 0 && "border-t border-border/60")}>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">{k.name} <span className="font-mono text-[13px] text-muted-foreground">{k.prefix}...</span></p>
                <p className="text-[13px] text-muted-foreground">Made {when(k.createdAt)} · Last used {when(k.lastUsedAt)}</p>
              </div>
              {confirm === k.id ? (
                <div role="group" aria-label={`Revoke ${k.name}?`} className="flex items-center gap-2">
                  <Button variant="danger" size="sm" className="h-11" onClick={() => void revoke(k)} disabled={busy !== null}>
                    {busy === k.id && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                    Revoke
                  </Button>
                  <Button variant="ghost" size="sm" className="h-11" data-focus={`cancel-${k.id}`} onClick={() => { setConfirm(null); refocus([`[data-focus="revoke-${k.id}"]`]); }}>Cancel</Button>
                </div>
              ) : (
                <Button variant="ghost" size="sm" className="h-11" data-focus={`revoke-${k.id}`} onClick={() => { setConfirm(k.id); refocus([`[data-focus="cancel-${k.id}"]`]); }} aria-label={`Revoke ${k.name}`}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Deliveries({ hookId }: { hookId: string }) {
  const [list, setList] = useState<DeliveryView[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<{ deliveries: DeliveryView[] }>(`/api/developer/webhooks/${hookId}/deliveries`).then((r) => setList(r.deliveries), () => setFailed(true));
  }, [hookId]);
  if (failed) return <p role="alert" className="mt-2 text-[13px] text-destructive">Couldn&apos;t load the deliveries.</p>;
  if (!list) return <div className="skeleton mt-2 h-12 rounded-xl" aria-hidden="true" />;
  if (!list.length) return <p className="mt-2 text-[13px] text-muted-foreground">Nothing sent yet.</p>;
  return (
    <ul className="mt-2 space-y-1" aria-label="Recent deliveries">
      {list.map((d) => (
        <li key={d.id} className="flex flex-wrap gap-x-3 text-[13px]">
          <span className="font-mono">{d.event}</span>
          <span className={cn("font-medium", d.status === "delivered" ? "text-lime-ink" : d.status === "failed" ? "text-destructive" : "text-muted-foreground")}>
            {d.status === "delivered" ? "Delivered" : d.status === "failed" ? "Failed" : d.nextAttemptAt ? `Retrying ${when(d.nextAttemptAt)}` : "Sending"}
          </span>
          {d.statusCode !== null && !d.error && <span className="text-muted-foreground">HTTP {d.statusCode}</span>}
          {d.error && <span className="text-muted-foreground">{d.error}</span>}
          <span className="text-muted-foreground">{when(d.createdAt)} · try {Math.max(1, d.attempt)}</span>
        </li>
      ))}
    </ul>
  );
}

function WebhooksSection({ hooks, allowed, onChange }: { hooks: WebhookView[]; allowed: boolean; onChange: (w: WebhookView[]) => void }) {
  const toast = useToast();
  const id = useId();
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<WebhookEvent[]>([...WEBHOOK_EVENTS]);
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRefocus(root);
  const home = ["[data-focus=hook-url]", "[data-focus=hooks-h]"];

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy("new");
    try {
      const r = await api<{ secret: string; webhook: WebhookView }>("/api/developer/webhooks", { method: "POST", json: { url, events } });
      onChange([r.webhook, ...hooks]);
      setFresh(r.secret);
      setUrl("");
    } catch (err) {
      toast(errText(err, "Couldn't add the webhook. Check your connection and try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function test(w: WebhookView) {
    setBusy(`t-${w.id}`);
    try {
      const r = await api<{ delivery: DeliveryView }>(`/api/developer/webhooks/${w.id}/test`, { method: "POST" });
      if (r.delivery.status === "delivered") toast(`Test event delivered (HTTP ${r.delivery.statusCode})`, "ok");
      else toast(`Test event failed. ${r.delivery.error ?? ""}`.trim(), "error");
      setOpen(w.id);
      setTick((n) => n + 1);
    } catch (err) {
      toast(errText(err, "Couldn't send the test. Check your connection and try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function setActive(w: WebhookView, active: boolean) {
    setBusy(`a-${w.id}`);
    try {
      const r = await api<{ webhook: WebhookView }>(`/api/developer/webhooks/${w.id}`, { method: "PATCH", json: { active } });
      onChange(hooks.map((x) => (x.id === w.id ? r.webhook : x)));
      toast(active ? "Webhook turned on" : "Webhook paused", "ok");
    } catch (err) {
      toast(errText(err, `Couldn't ${active ? "turn it on" : "pause it"}. Check your connection and try again.`), "error");
    } finally {
      setBusy(null);
      refocus([`[data-focus="${active ? "pause" : "on"}-${w.id}"]`, `[data-focus="${active ? "on" : "pause"}-${w.id}"]`]);
    }
  }

  async function remove(w: WebhookView) {
    setBusy(`d-${w.id}`);
    try {
      await api(`/api/developer/webhooks/${w.id}`, { method: "DELETE" });
      onChange(hooks.filter((x) => x.id !== w.id));
      toast("Webhook removed", "ok");
    } catch (err) {
      toast(errText(err, "Couldn't remove it. Check your connection and try again."), "error");
    } finally {
      setBusy(null);
      setConfirm(null);
      refocus([`[data-focus="remove-${w.id}"]`, ...home]);
    }
  }

  const flip = (ev: WebhookEvent, on: boolean) => setEvents((xs) => (on ? [...new Set([...xs, ev])] : xs.filter((x) => x !== ev)));

  return (
    <div ref={root}>
      <h3 tabIndex={-1} data-focus="hooks-h" className="flex items-center gap-2 text-[15px] font-semibold outline-none"><WebhookIcon className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> Webhooks</h3>
      <p className="mt-1 text-[13px] text-muted-foreground">Outlly sends a signed POST to your URL when a post is scheduled, goes live or fails.</p>
      {allowed && (
        <form onSubmit={add} className="mt-3 space-y-3">
          <div>
            <Label htmlFor={`${id}-url`}>Endpoint URL</Label>
            <Input id={`${id}-url`} type="url" inputMode="url" value={url} maxLength={2000} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/outlly" required data-focus="hook-url" />
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Events</legend>
            <div className="flex flex-wrap gap-2">
              {WEBHOOK_EVENTS.map((ev) => (
                <label key={ev} className={cn("inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full px-4 text-sm hairline has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring", events.includes(ev) ? "bg-foreground text-background" : "bg-secondary/60")}>
                  <input type="checkbox" checked={events.includes(ev)} onChange={(e) => flip(ev, e.target.checked)} className="sr-only" />
                  {EVENT_LABEL[ev]}
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" variant="lime" className="h-11" disabled={busy !== null || !url.trim() || !events.length}>
            {busy === "new" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            Add webhook
          </Button>
        </form>
      )}
      {fresh && <OnceSecret label="Your webhook signing secret" value={fresh} onDone={() => { setFresh(null); refocus(home); }} />}
      {hooks.length === 0 ? (
        <p className="mt-3 text-[13px] text-muted-foreground">No webhooks yet.</p>
      ) : (
        <ul className="mt-4 overflow-hidden rounded-2xl hairline" aria-label="Webhooks">
          {hooks.map((w, i) => (
            <li key={w.id} className={cn("px-4 py-3", i > 0 && "border-t border-border/60")}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1">
                  <p className="break-all text-[14px] font-medium">{w.url}</p>
                  <p className="text-[13px] text-muted-foreground">
                    {w.events.map((e) => EVENT_LABEL[e]).join(", ")} · {w.active ? "On" : w.disabledAt ? `Turned off ${when(w.disabledAt)} after repeated failures` : "Off"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!w.active && allowed && (
                    <Button variant="outline" size="sm" className="h-11" data-focus={`on-${w.id}`} onClick={() => void setActive(w, true)} disabled={busy !== null}>Turn on</Button>
                  )}
                  {w.active && allowed && (
                    <Button variant="outline" size="sm" className="h-11" data-focus={`pause-${w.id}`} onClick={() => void setActive(w, false)} disabled={busy !== null} aria-label={`Pause webhook ${w.url}`}>Pause</Button>
                  )}
                  {allowed && (
                    <Button variant="outline" size="sm" className="h-11" onClick={() => void test(w)} disabled={busy !== null} aria-label={`Send a test event to ${w.url}`}>
                      {busy === `t-${w.id}` ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                      Send test
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" className="h-11" aria-expanded={open === w.id} onClick={() => setOpen(open === w.id ? null : w.id)}>
                    {open === w.id ? "Hide deliveries" : "Recent deliveries"}
                  </Button>
                  {confirm === w.id ? (
                    <div role="group" aria-label="Remove this webhook?" className="flex items-center gap-2">
                      <Button variant="danger" size="sm" className="h-11" onClick={() => void remove(w)} disabled={busy !== null}>Remove</Button>
                      <Button variant="ghost" size="sm" className="h-11" data-focus={`cancel-${w.id}`} onClick={() => { setConfirm(null); refocus([`[data-focus="remove-${w.id}"]`]); }}>Cancel</Button>
                    </div>
                  ) : (
                    <Button variant="ghost" size="sm" className="h-11" data-focus={`remove-${w.id}`} onClick={() => { setConfirm(w.id); refocus([`[data-focus="cancel-${w.id}"]`]); }} aria-label={`Remove webhook ${w.url}`}>
                      <Trash2 className="h-4 w-4" aria-hidden="true" /> Remove
                    </Button>
                  )}
                </div>
              </div>
              {open === w.id && <Deliveries key={tick} hookId={w.id} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** R1424: Settings > API and webhooks. */
export function ApiCard() {
  const id = useId();
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    api<Overview>("/api/developer").then(setData, () => setFailed(true));
  }, []);
  useEffect(load, [load]);

  return (
    <section className="glass rounded-[32px] p-6 sm:p-8" aria-labelledby={`${id}-h`} aria-busy={!data && !failed}>
      <h2 id={`${id}-h`} className="text-2xl font-semibold tracking-tight">API and webhooks</h2>
      <p className="mt-1 max-w-xl text-sm text-muted-foreground">
        Create and schedule posts from your own tools with an API key, and hear back when they go live with a webhook.
      </p>
      {failed ? (
        <p role="alert" className="mt-4 flex flex-wrap items-center gap-3 text-sm text-destructive">
          Couldn&apos;t load this.
          <Button variant="outline" onClick={load}>Try again</Button>
        </p>
      ) : !data ? (
        <div className="skeleton mt-4 h-24 rounded-2xl" aria-hidden="true" />
      ) : (
        <>
          {!data.allowed && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-secondary/40 p-4">
              <p className="mr-auto text-[14px]">{data.block}</p>
              {data.owner && (
                <Button asChild variant="lime" className="h-11">
                  <Link href="/billing">See plans</Link>
                </Button>
              )}
            </div>
          )}
          <div className="mt-6 grid gap-8">
            <KeysSection keys={data.keys} allowed={data.allowed} onChange={(keys) => setData({ ...data, keys })} />
            {data.webhooks ? (
              <WebhooksSection hooks={data.webhooks} allowed={data.allowed} onChange={(webhooks) => setData({ ...data, webhooks })} />
            ) : (
              <p className="text-[13px] text-muted-foreground">Webhooks are set up by the studio owner.</p>
            )}
            {/* Same gate as Create key: the assistant needs a key. min-w-0 keeps the wide snippet scrolling inside its own box. */}
            {data.allowed && (
              <div className="min-w-0">
                <McpHelp />
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
