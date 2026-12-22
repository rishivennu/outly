"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { fmtHandle } from "@/lib/handle";
import type { Platform } from "@/lib/domain";
import { AUTONOMY, KNOWLEDGE_KINDS, REPLY_MODES, type AgentPermissions, type Autonomy, type KnowledgeKind, type MessageCategory } from "@/lib/agent/types";
import type { AccountCapsView, KnowledgeView, SettingsView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText, PracticeTag, SMALL_BTN, When } from "./bits";
import { DAY_NAMES, forgetPatch, KNOWLEDGE_LABEL, MEMORY_EMPTY, memoryRows, MODE_COPY, platformName, settingsPatch, unwrap, validClock, type MemoryRow } from "./agent-core";

/** Categories autopilot may answer. High-risk ones are never offered: they always come to the creator. */
const AUTO_CATEGORIES: MessageCategory[] = ["greeting", "thanks", "faq", "question", "availability", "feedback"];
/** R1568: how much the agent may change on posts without a yes (lib/agent/settings-core.ts mayAutoRun). */
const AUTONOMY_COPY: Record<Autonomy, { label: string; line: string }> = {
  ask: { label: "Ask before every change", line: "Every change to your posts waits for your yes." },
  auto_reversible: { label: "Auto-run reversible edits", line: "Caption, hashtag and title edits and new times run straight away when they touch only a few posts. You see every change and can undo it. Anything bigger, or anything that can't be undone, still asks." },
};
const TAB = "inline-flex min-h-[36px] touch:min-h-11 flex-1 items-center justify-center rounded-full px-4 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

export function SettingsSheet({ open, onOpenChange, settings, accounts, canDecide, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; settings: SettingsView; accounts: AccountCapsView[]; canDecide: boolean; onSaved: (s: SettingsView) => void }) {
  const [tab, setTab] = useState<"settings" | "knowledge">("settings");
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Agent settings">
      <div role="tablist" aria-label="Settings sections" className="flex gap-1 rounded-full bg-secondary/60 p-1 hairline">
        {(["settings", "knowledge"] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn(TAB, tab === t ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
            {t === "settings" ? "Automation" : "Brand knowledge"}
          </button>
        ))}
      </div>
      {!canDecide && <p className="mt-3 text-[13px] text-muted-foreground">Only the owner or a manager can change these.</p>}
      <div className="mt-4">{tab === "settings" ? <SettingsForm settings={settings} accounts={accounts} canDecide={canDecide} onSaved={onSaved} /> : <KnowledgeList canDecide={canDecide} />}</div>
    </Sheet>
  );
}

function Toggle({ label, checked, onChange, disabled, line }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled: boolean; line?: string }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm">
      <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        {line && <span className="block text-[12px] text-muted-foreground">{line}</span>}
      </span>
    </label>
  );
}

function Chip({ on, onClick, disabled, children }: { on: boolean; onClick: () => void; disabled: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick} className={cn(SMALL_BTN, on && "bg-foreground text-background [@media(hover:hover)]:hover:bg-foreground/90")}>
      {children}
    </button>
  );
}

const flip = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

function SettingsForm({ settings, accounts, canDecide, onSaved }: { settings: SettingsView; accounts: AccountCapsView[]; canDecide: boolean; onSaved: (s: SettingsView) => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState(settings);
  const [busy, setBusy] = useState(false);
  const [forgetting, setForgetting] = useState<string | null>(null);
  // Changes made in the form but not saved yet, kept when forgetting a preference brings new settings in.
  const keep = useRef<ReturnType<typeof settingsPatch> | null>(null);
  useEffect(() => {
    setDraft(keep.current ? { ...settings, ...keep.current } : settings);
    keep.current = null;
  }, [settings]);
  const off = !canDecide || busy;
  const remembered = memoryRows(settings.preferences, accounts);
  const perm = draft.permissions;
  const setPerm = (p: Partial<AgentPermissions>) => setDraft((d) => ({ ...d, permissions: { ...d.permissions, ...p } }));
  const platforms = Array.from(new Set(accounts.map((a) => a.platform)));
  const patch = settingsPatch(settings, draft);
  const hoursBad = !!draft.hours && (!validClock(draft.hours.start) || !validClock(draft.hours.end) || draft.hours.days.length === 0);
  const capsBad = [draft.maxActionsDay, draft.maxRepliesDay].some((n) => !Number.isInteger(n) || n < 0 || n > 1000);
  const autoBad = draft.autonomy === "auto_reversible" && (!Number.isInteger(draft.autoMaxPosts) || draft.autoMaxPosts < 1 || draft.autoMaxPosts > 50);

  const save = async () => {
    setBusy(true);
    try {
      const r = await agentApi<unknown>("/api/agent/settings", { method: "PATCH", json: patch });
      const s = unwrap<SettingsView>(r, "settings");
      onSaved(s);
      toast("Settings saved.", "ok");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  // R1569: forgetting is its own small PATCH, sent at once; it never carries the unsaved changes of the form above.
  const forget = async (row: MemoryRow) => {
    setForgetting(row.key);
    try {
      const r = await agentApi<unknown>("/api/agent/settings", { method: "PATCH", json: forgetPatch(row.key) });
      keep.current = patch;
      onSaved(unwrap<SettingsView>(r, "settings"));
      toast(`Forgotten: ${row.label}.`, "ok");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setForgetting(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 pb-2">
      <Toggle label="Agent on" checked={draft.enabled} disabled={off} onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))} />

      <fieldset>
        <legend className="text-[13px] font-semibold">Automation mode</legend>
        <div className="mt-2 grid grid-cols-1 gap-1">
          {REPLY_MODES.map((m) => (
            <label key={m} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl p-2 text-sm [@media(hover:hover)]:hover:bg-secondary/50">
              <input type="radio" name="agent-mode" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={draft.replyMode === m} disabled={off} onChange={() => setDraft((d) => ({ ...d, replyMode: m }))} />
              <span>
                <span className="font-medium">{MODE_COPY[m].label}</span>
                <span className="block text-[12px] text-muted-foreground">{MODE_COPY[m].line}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-[12px] text-muted-foreground">Autopilot is off by default. Publishing and scheduling always wait for your approval.</p>
      </fieldset>

      <fieldset>
        <legend className="text-[13px] font-semibold">Changes to posts</legend>
        <div className="mt-2 grid grid-cols-1 gap-1">
          {AUTONOMY.map((a) => (
            <label key={a} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl p-2 text-sm [@media(hover:hover)]:hover:bg-secondary/50">
              <input type="radio" name="agent-autonomy" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={(draft.autonomy ?? "ask") === a} disabled={off} onChange={() => setDraft((d) => ({ ...d, autonomy: a }))} />
              <span>
                <span className="font-medium">{AUTONOMY_COPY[a].label}</span>
                <span className="block text-[12px] text-muted-foreground">{AUTONOMY_COPY[a].line}</span>
              </span>
            </label>
          ))}
        </div>
        {draft.autonomy === "auto_reversible" && (
          <label className="mt-2 grid max-w-[220px] grid-cols-1 gap-1 text-[13px]">
            Most posts in one change
            <Input type="number" inputMode="numeric" min={1} max={50} value={draft.autoMaxPosts} disabled={off} onChange={(e) => setDraft((d) => ({ ...d, autoMaxPosts: Number(e.target.value) }))} />
          </label>
        )}
      </fieldset>

      <fieldset>
        <legend className="text-[13px] font-semibold">What the agent may do</legend>
        <div className="mt-1">
          <Toggle label="Create drafts" checked={perm.drafts} disabled={off} onChange={(v) => setPerm({ drafts: v })} />
          <Toggle label="Prepare posts to publish or schedule" checked={perm.publishing} disabled={off} onChange={(v) => setPerm({ publishing: v })} />
          <Toggle label="Draft comment replies" checked={perm.commentReplies} disabled={off} onChange={(v) => setPerm({ commentReplies: v })} />
          <Toggle label="Draft DM replies" checked={perm.dmReplies} disabled={off} onChange={(v) => setPerm({ dmReplies: v, dmAutopilot: v ? perm.dmAutopilot : false })} />
          <Toggle label="Send simple DM replies on autopilot" line="Instagram and Facebook only, inside their 24 hour reply window." checked={perm.dmAutopilot} disabled={off || !perm.dmReplies} onChange={(v) => setPerm({ dmAutopilot: v })} />
        </div>
      </fieldset>

      <fieldset>
        <legend className="text-[13px] font-semibold">Replies autopilot may send</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {AUTO_CATEGORIES.map((c) => (
            <Chip key={c} on={perm.replyCategories.includes(c)} disabled={off} onClick={() => setPerm({ replyCategories: flip(perm.replyCategories, c) })}>
              {c === "faq" ? "FAQ" : c.charAt(0).toUpperCase() + c.slice(1)}
            </Chip>
          ))}
        </div>
      </fieldset>

      {accounts.length > 0 && (
        <fieldset>
          <legend className="text-[13px] font-semibold">Accounts (none picked = all)</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {accounts.map((a) => (
              <Chip key={a.accountId} on={perm.accounts.includes(a.accountId)} disabled={off} onClick={() => setPerm({ accounts: flip(perm.accounts, a.accountId) })}>
                <PlatformGlyph platform={a.platform} className="h-4 w-4" />
                {fmtHandle(a.handle) || a.displayName || platformName(a.platform)}
                {a.practice && <PracticeTag />}
              </Chip>
            ))}
          </div>
        </fieldset>
      )}

      {platforms.length > 0 && (
        <fieldset>
          <legend className="text-[13px] font-semibold">Platforms (none picked = all)</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {platforms.map((p) => (
              <Chip key={p} on={perm.platforms.includes(p)} disabled={off} onClick={() => setPerm({ platforms: flip(perm.platforms, p as Platform) })}>
                <PlatformGlyph platform={p} className="h-4 w-4" />
                {platformName(p)}
              </Chip>
            ))}
          </div>
        </fieldset>
      )}

      <fieldset className="grid grid-cols-2 gap-3">
        <legend className="col-span-2 text-[13px] font-semibold">Daily limits</legend>
        <label className="grid grid-cols-1 gap-1 text-[13px]">
          Actions a day
          <Input type="number" inputMode="numeric" min={0} max={1000} value={draft.maxActionsDay} disabled={off} onChange={(e) => setDraft((d) => ({ ...d, maxActionsDay: Number(e.target.value) }))} />
        </label>
        <label className="grid grid-cols-1 gap-1 text-[13px]">
          Replies a day
          <Input type="number" inputMode="numeric" min={0} max={1000} value={draft.maxRepliesDay} disabled={off} onChange={(e) => setDraft((d) => ({ ...d, maxRepliesDay: Number(e.target.value) }))} />
        </label>
      </fieldset>

      <fieldset>
        <legend className="text-[13px] font-semibold">Operating hours</legend>
        <Toggle label="Any time" line="Off = posts and replies only go out inside the hours below, in your time zone." checked={!draft.hours} disabled={off} onChange={(v) => setDraft((d) => ({ ...d, hours: v ? null : { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" } }))} />
        {draft.hours && (
          <div className="mt-2 grid grid-cols-1 gap-3">
            <div className="flex flex-wrap gap-2">
              {DAY_NAMES.map((n, i) => (
                <Chip key={n} on={draft.hours!.days.includes(i)} disabled={off} onClick={() => setDraft((d) => ({ ...d, hours: { ...d.hours!, days: flip(d.hours!.days, i).sort() } }))}>{n}</Chip>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="grid grid-cols-1 gap-1 text-[13px]">
                From
                <Input type="time" value={draft.hours.start} disabled={off} onChange={(e) => setDraft((d) => ({ ...d, hours: { ...d.hours!, start: e.target.value } }))} />
              </label>
              <label className="grid grid-cols-1 gap-1 text-[13px]">
                Until
                <Input type="time" value={draft.hours.end} disabled={off} onChange={(e) => setDraft((d) => ({ ...d, hours: { ...d.hours!, end: e.target.value } }))} />
              </label>
            </div>
          </div>
        )}
      </fieldset>

      {canDecide && (
        <div className="flex items-center gap-3">
          <Button variant="lime" onClick={save} disabled={busy || Object.keys(patch).length === 0 || hoursBad || capsBad || autoBad}>{busy ? "Saving…" : "Save"}</Button>
          {(hoursBad || capsBad || autoBad) && <p className="text-[13px] text-destructive">{hoursBad ? "Pick at least one day and a valid time." : capsBad ? "Limits are whole numbers from 0 to 1000." : "Most posts in one change is a whole number from 1 to 50."}</p>}
        </div>
      )}

      <section aria-labelledby="agent-memory-title" className="border-t border-border/60 pt-5">
        <h3 id="agent-memory-title" className="text-[13px] font-semibold">What the agent remembers</h3>
        <p className="mt-1 text-[12px] text-muted-foreground">Saved only when you tell the agent to remember something. It uses these when you say "my CTA", "my hashtags", "my usual time" or "my accounts".</p>
        {remembered.length ? (
          <ul className="mt-2 grid grid-cols-1 divide-y divide-border/60">
            {remembered.map((row) => (
              <li key={row.key} className="flex min-w-0 items-start gap-3 py-2.5">
                <div className="min-w-0 flex-1 text-[13px]">
                  <p className="font-medium">{row.label}</p>
                  <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{row.value}</p>
                </div>
                {canDecide && (
                  <button type="button" className={cn(SMALL_BTN, "shrink-0")} aria-label={`Forget ${row.label}`} disabled={busy || forgetting !== null} onClick={() => void forget(row)}>
                    {forgetting === row.key ? "Forgetting…" : "Forget"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[13px] text-muted-foreground">{MEMORY_EMPTY}</p>
        )}
      </section>
    </div>
  );
}

type KDraft = { kind: KnowledgeKind; title: string; body: string; verified: boolean };
const EMPTY: KDraft = { kind: "faq", title: "", body: "", verified: true };

function KnowledgeList({ canDecide }: { canDecide: boolean }) {
  const toast = useToast();
  const [items, setItems] = useState<KnowledgeView[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState<KDraft>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState<KnowledgeView | null>(null);

  useEffect(() => {
    agentApi<{ items: KnowledgeView[] }>("/api/agent/knowledge").then(
      (r) => setItems(r.items),
      (e) => (setProblem(errText(e)), setItems([])),
    );
  }, []);

  const saveDraft = async () => {
    setBusy(true);
    try {
      const body = { kind: draft.kind, title: draft.title.trim(), body: draft.body.trim(), verified: draft.verified };
      const r = editing
        ? await agentApi<{ item: KnowledgeView }>(`/api/agent/knowledge/${encodeURIComponent(editing)}`, { method: "PATCH", json: body })
        : await agentApi<{ item: KnowledgeView }>("/api/agent/knowledge", { method: "POST", json: body });
      setItems((xs) => (editing ? (xs ?? []).map((x) => (x.id === r.item.id ? r.item : x)) : [r.item, ...(xs ?? [])]));
      setDraft(EMPTY);
      setEditing(null);
      toast("Saved.", "ok");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const patchItem = async (k: KnowledgeView, p: Record<string, unknown>) => {
    try {
      const r = await agentApi<{ item: KnowledgeView }>(`/api/agent/knowledge/${encodeURIComponent(k.id)}`, { method: "PATCH", json: p });
      setItems((xs) => (xs ?? []).map((x) => (x.id === r.item.id ? r.item : x)));
    } catch (e) {
      toast(errText(e), "error");
    }
  };

  const remove = async () => {
    if (!del) return;
    setBusy(true);
    try {
      await agentApi(`/api/agent/knowledge/${encodeURIComponent(del.id)}`, { method: "DELETE" });
      setItems((xs) => (xs ?? []).filter((x) => x.id !== del.id));
      setDel(null);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 pb-2">
      <p className="text-[13px] text-muted-foreground">The agent only states facts, prices and links that are here and verified.</p>
      {canDecide && (
        <form className="grid grid-cols-1 gap-2 rounded-[20px] bg-secondary/40 p-3 hairline" onSubmit={(e) => (e.preventDefault(), void saveDraft())}>
          <label className="grid grid-cols-1 gap-1 text-[13px] font-medium">
            Kind
            <select className="h-12 rounded-2xl border border-border/60 bg-secondary/60 px-3 text-sm" value={draft.kind} onChange={(e) => setDraft((d) => ({ ...d, kind: e.target.value as KnowledgeKind }))}>
              {KNOWLEDGE_KINDS.map((k) => <option key={k} value={k}>{KNOWLEDGE_LABEL[k]}</option>)}
            </select>
          </label>
          <label className="grid grid-cols-1 gap-1 text-[13px] font-medium">
            Title
            <Input maxLength={120} value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
          </label>
          <label className="grid grid-cols-1 gap-1 text-[13px] font-medium">
            Details
            <Textarea rows={3} maxLength={2000} value={draft.body} onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))} />
          </label>
          <Toggle label="Verified by me" line="Unverified entries are never used as facts." checked={draft.verified} disabled={false} onChange={(v) => setDraft((d) => ({ ...d, verified: v }))} />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={busy || !draft.title.trim() || !draft.body.trim()}>{busy ? "Saving…" : editing ? "Save changes" : "Add"}</Button>
            {editing && <Button type="button" variant="ghost" size="sm" onClick={() => (setEditing(null), setDraft(EMPTY))}>Cancel</Button>}
          </div>
        </form>
      )}
      {problem && <p className="text-sm text-destructive">{problem}</p>}
      {items === null && <p className="text-sm text-muted-foreground">Loading…</p>}
      {items?.length === 0 && !problem && <p className="text-sm text-muted-foreground">No entries yet.</p>}
      <ul className="grid grid-cols-1 gap-2">
        {items?.map((k) => (
          <li key={k.id} className={cn("rounded-[20px] p-3 hairline", k.active ? "bg-secondary/40" : "bg-transparent opacity-70")}>
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="font-semibold">{KNOWLEDGE_LABEL[k.kind]}</span>
              <span className={k.verified ? "text-success-ink" : "text-warning-ink"}>{k.verified ? "Verified" : "Not verified"}</span>
              {!k.active && <span className="text-muted-foreground">Off</span>}
              <span className="ml-auto text-[12px] text-muted-foreground"><When at={k.updatedAt} /></span>
            </div>
            <p className="mt-1 text-sm font-medium [overflow-wrap:anywhere]">{k.title}</p>
            <p className="mt-0.5 whitespace-pre-wrap text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{k.body}</p>
            {canDecide && (
              <div className="mt-2 flex flex-wrap gap-2">
                {!k.verified && <button type="button" className={SMALL_BTN} onClick={() => patchItem(k, { verified: true })}>Verify</button>}
                <button type="button" className={SMALL_BTN} onClick={() => patchItem(k, { active: !k.active })}>{k.active ? "Turn off" : "Turn on"}</button>
                <button type="button" className={SMALL_BTN} onClick={() => (setEditing(k.id), setDraft({ kind: k.kind, title: k.title, body: k.body, verified: k.verified }))}>Edit</button>
                <button type="button" className={SMALL_BTN} onClick={() => setDel(k)}>Delete</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title="Delete this entry?" body="The agent stops using it straight away." confirmLabel="Delete" busy={busy} onConfirm={remove} />
    </div>
  );
}
