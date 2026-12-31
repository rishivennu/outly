"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { PLATFORMS, type Platform } from "@/lib/domain";
import { AGENT_MODES, allowedChoice, allowedValue, MODE_LINE, modeBlock, modeOf, modePatch } from "@/lib/agent/scope-core";
import { AUTONOMY, KNOWLEDGE_KINDS, type AgentPermissions, type Autonomy, type KnowledgeKind, type MessageCategory } from "@/lib/agent/types";
import type { AccountCapsView, KnowledgeView, SettingsView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText, PracticeTag, SMALL_BTN, When } from "./bits";
import { DAY_NAMES, forgetPatch, KNOWLEDGE_LABEL, MEMORY_EMPTY, memoryRows, platformName, settingsPatch, unwrap, validClock, type MemoryRow } from "./agent-core";
import { accountName, Avatar } from "./AccountPicker";
import { CAPTION_LANGUAGES, LANGUAGE_LABEL } from "@/lib/agent/captions/caption-language-core";

/** Categories autopilot may answer. High-risk ones are never offered: they always come to the creator. */
const AUTO_CATEGORIES: MessageCategory[] = ["greeting", "thanks", "faq", "question", "availability", "feedback"];
/** R1568: how much the agent may change on posts without a yes (lib/agent/settings-core.ts mayAutoRun). */
const AUTONOMY_COPY: Record<Autonomy, { label: string; line: string }> = {
  ask: { label: "Ask before every change", line: "Every change to your posts waits for your yes." },
  auto_reversible: { label: "Auto-run reversible edits", line: "Caption, hashtag and title edits and new times run straight away when they touch only a few posts. You see every change and can undo it. Anything bigger, or anything that can't be undone, still asks." },
};
const TAB = "inline-flex min-h-[36px] touch:min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-4 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const RADIO = "flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl p-2 text-sm [@media(hover:hover)]:hover:bg-secondary/50";

/** R1574: the drawer's sections, all editing one draft that the footer saves. */
export const SETTINGS_TABS = [
  { id: "automation", label: "Automation" },
  { id: "permissions", label: "Permissions" },
  { id: "replies", label: "Reply rules" },
  { id: "limits", label: "Limits and hours" },
  { id: "knowledge", label: "Brand knowledge" },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

type Problem = { tab: SettingsTab; text: string };

/** What stops a save, and where to fix it. */
function draftProblem(d: SettingsView, platOnly: boolean): Problem | null {
  if (platOnly && d.permissions.platforms.length === 0) return { tab: "permissions", text: "Pick at least one platform, or choose All platforms." };
  if (!!d.hours && (!validClock(d.hours.start) || !validClock(d.hours.end) || d.hours.days.length === 0)) return { tab: "limits", text: "Pick at least one day and a valid time." };
  if ([d.maxActionsDay, d.maxRepliesDay].some((n) => !Number.isInteger(n) || n < 0 || n > 1000)) return { tab: "limits", text: "Limits are whole numbers from 0 to 1000." };
  if (!Number.isInteger(d.autoMaxPosts) || d.autoMaxPosts < 1 || d.autoMaxPosts > 50) return { tab: "limits", text: "Most posts in one change is a whole number from 1 to 50." };
  return null;
}

/**
 * R1574: Settings in five sections (Automation, Permissions, Reply rules, Limits and hours, Brand knowledge) sharing
 * one draft. The footer saves or discards it and says when something isn't saved; closing with unsaved changes
 * asks first. Closing never touches the chat.
 */
export function SettingsSheet({ open, onOpenChange, settings, accounts, canDecide, onSaved, autopilot, start = "automation" }: { open: boolean; onOpenChange: (o: boolean) => void; settings: SettingsView; accounts: AccountCapsView[]; canDecide: boolean; onSaved: (s: SettingsView) => void; autopilot?: boolean; start?: SettingsTab }) {
  const toast = useToast();
  const [tab, setTab] = useState<SettingsTab>(start);
  const [draft, setDraft] = useState(settings);
  const [platPick, setPlatPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const base = useRef(settings);

  // New settings from anywhere (the mode pill, a Forget, a refresh) come in under the edits not saved yet.
  useEffect(() => {
    const before = base.current;
    base.current = settings;
    setDraft((d) => {
      const { preferences, ...rest } = settingsPatch(before, d);
      return { ...settings, ...rest, ...(preferences ? { preferences: { ...settings.preferences, ...preferences } } : {}) };
    });
  }, [settings]);
  useEffect(() => {
    if (!open) return;
    setTab(start);
    setDraft(base.current);
    setPlatPick(false);
    // Only when it opens: the section asked for, and a clean draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const patch = settingsPatch(settings, draft);
  const dirty = canDecide && Object.keys(patch).length > 0;
  const platOnly = platPick || draft.permissions.platforms.length > 0;
  const problem = draftProblem(draft, platOnly);
  const off = !canDecide || busy;

  const discard = () => (setDraft(settings), setPlatPick(false));
  const close = (o: boolean) => {
    if (o) return onOpenChange(true);
    if (dirty) return setAsking(true);
    onOpenChange(false);
  };

  const save = async () => {
    setBusy(true);
    try {
      const r = await agentApi<unknown>("/api/agent/settings", { method: "PATCH", json: patch });
      const s = unwrap<SettingsView>(r, "settings");
      onSaved(s);
      setDraft(s);
      setPlatPick(false);
      toast("Settings saved.", "ok");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    const i = SETTINGS_TABS.findIndex((t) => t.id === tab);
    const n = SETTINGS_TABS.length;
    const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(SETTINGS_TABS[to]!.id);
    tabs.current[to]?.focus();
  };

  const form = { draft, setDraft, accounts, off, autopilot };
  // R1575: the Save bar sits under the Sheet's scrolling body (Sheet footer), so it never covers the last rows.
  const footer = canDecide && (tab !== "knowledge" || dirty) ? (
    <div className="border-t border-border/60 bg-background/90 px-6 py-3" data-agent-settings-footer>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p aria-live="polite" className="min-w-0 flex-1 text-[13px]">
          {problem && dirty ? (
            <span className="text-destructive">
              {SETTINGS_TABS.find((t) => t.id === problem.tab)!.label}: {problem.text}
            </span>
          ) : dirty ? (
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span aria-hidden className="h-2 w-2 rounded-full bg-warning" />
              Unsaved changes
            </span>
          ) : (
            <span className="text-muted-foreground">No changes</span>
          )}
        </p>
        <Button variant="ghost" size="sm" onClick={discard} disabled={busy || !dirty}>
          Discard
        </Button>
        <Button variant="lime" size="sm" onClick={save} disabled={busy || !dirty || !!problem}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  ) : null;
  return (
    <Sheet open={open} onOpenChange={close} title="Agent settings" footer={footer}>
      <div className="sticky top-0 z-10 -mx-6 bg-background/80 px-6 pb-2 pt-1 backdrop-blur">
        <div role="tablist" aria-label="Settings sections" onKeyDown={onKey} data-lenis-prevent className="flex gap-1 overflow-x-auto overscroll-x-contain rounded-full bg-secondary/60 p-1 hairline [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {SETTINGS_TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => void (tabs.current[i] = el)}
              id={`agent-settings-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`agent-settings-panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={(e) => (setTab(t.id), e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" }))}
              className={cn(TAB, tab === t.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {!canDecide && <p className="mt-3 text-[13px] text-muted-foreground">Only the owner or a manager can change these.</p>}
      <div role="tabpanel" id={`agent-settings-panel-${tab}`} aria-labelledby={`agent-settings-tab-${tab}`} className="mt-4">
        {tab === "automation" && <AutomationTab {...form} />}
        {tab === "permissions" && <PermissionsTab {...form} platOnly={platOnly} onPlatOnly={setPlatPick} />}
        {tab === "replies" && <ReplyRulesTab {...form} />}
        {tab === "limits" && <LimitsTab {...form} />}
        {tab === "knowledge" && (
          <div className="grid grid-cols-1 gap-6">
            <KnowledgeList canDecide={canDecide} />
            <Memory settings={settings} accounts={accounts} canDecide={canDecide} busy={busy} onSaved={onSaved} />
          </div>
        )}
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Discard your changes?"
        body="Your changes to the agent settings are not saved yet. The chat stays as it is either way."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onConfirm={() => (setAsking(false), discard(), onOpenChange(false))}
      />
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

type Form = { draft: SettingsView; setDraft: React.Dispatch<React.SetStateAction<SettingsView>>; accounts: AccountCapsView[]; off: boolean; autopilot?: boolean };
const permSetter = (setDraft: Form["setDraft"]) => (p: Partial<AgentPermissions>) => setDraft((d) => ({ ...d, permissions: { ...d.permissions, ...p } }));

function AutomationTab({ draft, setDraft, off, autopilot }: Form) {
  const mode = modeOf(draft);
  return (
    <div className="grid grid-cols-1 gap-6 pb-2">
      <Toggle label="Agent on" line="Off: approved changes and replies wait. You can still chat and prepare changes." checked={draft.enabled} disabled={off} onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))} />

      <fieldset>
        <legend className="text-[13px] font-semibold">Automation mode</legend>
        <div className="mt-2 grid grid-cols-1 gap-1">
          {AGENT_MODES.map((m) => {
            const why = m === "autopilot" && autopilot === false ? modeBlock(m, { canDecide: true, autopilot }) : null;
            return (
              <label key={m} className={cn(RADIO, why && "cursor-not-allowed opacity-70")}>
                <input type="radio" name="agent-mode" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={mode === m} disabled={off || (!!why && mode !== m)} onChange={() => setDraft((d) => ({ ...d, ...modePatch(m) }))} />
                <span>
                  <span className="font-medium">{MODE_LINE[m].label}</span>
                  <span className="block text-[12px] text-muted-foreground">{why ?? MODE_LINE[m].line}</span>
                </span>
              </label>
            );
          })}
        </div>
        <p className="mt-1 text-[12px] text-muted-foreground">Autopilot is off by default. Publishing and scheduling always wait for your approval.</p>
      </fieldset>

      <fieldset>
        <legend className="text-[13px] font-semibold">Changes to posts</legend>
        <div className="mt-2 grid grid-cols-1 gap-1">
          {AUTONOMY.map((a) => (
            <label key={a} className={RADIO}>
              <input type="radio" name="agent-autonomy" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={(draft.autonomy ?? "ask") === a} disabled={off} onChange={() => setDraft((d) => ({ ...d, autonomy: a }))} />
              <span>
                <span className="font-medium">{AUTONOMY_COPY[a].label}</span>
                <span className="block text-[12px] text-muted-foreground">{AUTONOMY_COPY[a].line}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-[12px] text-muted-foreground">How many posts one auto-run change may touch is in Limits and hours.</p>
      </fieldset>

      <fieldset>
        <legend className="text-[13px] font-semibold">Caption language</legend>
        <div className="mt-2 grid grid-cols-1 gap-1">
          {CAPTION_LANGUAGES.map((l) => (
            <label key={l} className={RADIO}>
              <input type="radio" name="agent-caption-language" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={(draft.preferences?.captionLanguage ?? "video") === l} disabled={off} onChange={() => setDraft((d) => ({ ...d, preferences: { ...d.preferences, captionLanguage: l } }))} />
              <span className="font-medium">{LANGUAGE_LABEL[l]}</span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-[12px] text-muted-foreground">You can still ask for another language in the chat.</p>
      </fieldset>
    </div>
  );
}

const GRANT_WORD: Record<NonNullable<AgentPermissions["grants"]>[string][number], string> = { read: "See posts", edit_captions: "Edit captions", schedule: "Change posting times", publish: "Publish", delete: "Delete posts", reply: "Reply" };

function PermissionsTab({ draft, setDraft, accounts, off, platOnly, onPlatOnly }: Form & { platOnly: boolean; onPlatOnly: (v: boolean) => void }) {
  const perm = draft.permissions;
  const setPerm = permSetter(setDraft);
  const allowed = allowedChoice(perm.accounts);
  const known = new Set(accounts.map((a) => a.accountId));
  const ticked = allowed.ids.filter((id) => known.has(id));
  const platforms = PLATFORMS.filter((p) => accounts.some((a) => a.platform === p) || perm.platforms.includes(p));
  const granted = accounts.flatMap((a) => (perm.grants?.[a.accountId]?.length ? [{ a, ops: perm.grants[a.accountId]! }] : []));
  return (
    <div className="grid grid-cols-1 gap-6 pb-2">
      <fieldset>
        <legend className="text-[13px] font-semibold">Accounts the agent may act on</legend>
        <div className="mt-2 grid grid-cols-1 gap-1">
          <label className={RADIO}>
            <input type="radio" name="agent-accounts" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={allowed.all} disabled={off} onChange={() => setPerm({ accounts: allowedValue(true, []) })} />
            <span className="font-medium">All accounts, including ones I connect later</span>
          </label>
          <label className={RADIO}>
            <input type="radio" name="agent-accounts" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={!allowed.all} disabled={off} onChange={() => setPerm({ accounts: allowedValue(false, accounts.map((a) => a.accountId)) })} />
            <span className="font-medium">Only these</span>
          </label>
        </div>
        {!allowed.all && (
          <div className="mt-1 pl-8">
            {accounts.length === 0 && <p className="text-[13px] text-muted-foreground">No account is connected yet.</p>}
            <ul className="grid grid-cols-1 gap-0.5">
              {accounts.map((a) => (
                <li key={a.accountId}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl px-2 py-1 text-sm [@media(hover:hover)]:hover:bg-secondary/50">
                    <input type="checkbox" className="h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={ticked.includes(a.accountId)} disabled={off} onChange={() => setPerm({ accounts: allowedValue(false, flip(ticked, a.accountId)) })} />
                    <Avatar a={a} />
                    <span className="min-w-0 flex-1 truncate font-medium">{accountName(a)}</span>
                    <span className="shrink-0 text-[12px] text-muted-foreground">{platformName(a.platform)}</span>
                    {a.practice && <PracticeTag />}
                  </label>
                </li>
              ))}
            </ul>
            {ticked.length === 0 && accounts.length > 0 && <p className="mt-1 text-[12px] text-warning-ink">None ticked: the agent won't act on any account.</p>}
          </div>
        )}
      </fieldset>

      {platforms.length > 0 && (
        <fieldset>
          <legend className="text-[13px] font-semibold">Platforms the agent may act on</legend>
          <div className="mt-2 grid grid-cols-1 gap-1">
            <label className={RADIO}>
              <input type="radio" name="agent-platforms" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={!platOnly} disabled={off} onChange={() => (onPlatOnly(false), setPerm({ platforms: [] }))} />
              <span className="font-medium">All platforms, including ones I connect later</span>
            </label>
            <label className={RADIO}>
              <input type="radio" name="agent-platforms" className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]" checked={platOnly} disabled={off} onChange={() => onPlatOnly(true)} />
              <span className="font-medium">Only these</span>
            </label>
          </div>
          {platOnly && (
            <div className="mt-1 flex flex-wrap gap-2 pl-8">
              {platforms.map((p) => (
                <Chip key={p} on={perm.platforms.includes(p)} disabled={off} onClick={() => setPerm({ platforms: flip(perm.platforms, p as Platform) })}>
                  <PlatformGlyph platform={p} className="h-4 w-4" />
                  {platformName(p)}
                </Chip>
              ))}
            </div>
          )}
        </fieldset>
      )}

      {granted.length > 0 && (
        <fieldset>
          <legend className="text-[13px] font-semibold">Allowed for one kind of task</legend>
          <ul className="mt-2 grid grid-cols-1 gap-1">
            {granted.map(({ a, ops }) => (
              <li key={a.accountId} className="flex min-h-11 min-w-0 items-center gap-3 px-2 py-1 text-sm">
                <Avatar a={a} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{accountName(a)}</span>
                  <span className="block text-[12px] text-muted-foreground">{ops.map((o) => GRANT_WORD[o]).join(", ")}</span>
                </span>
                <button type="button" className={cn(SMALL_BTN, "shrink-0")} disabled={off} aria-label={`Remove access for ${accountName(a)}`} onClick={() => setPerm({ grants: Object.fromEntries(Object.entries(perm.grants ?? {}).filter(([id]) => id !== a.accountId)) })}>Remove</button>
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      <fieldset>
        <legend className="text-[13px] font-semibold">What the agent may do</legend>
        <div className="mt-1">
          <Toggle label="Create drafts" checked={perm.drafts} disabled={off} onChange={(v) => setPerm({ drafts: v })} />
          <Toggle label="Edit captions, titles and hashtags" line="On posts that have not gone out yet." checked={perm.editCaptions} disabled={off} onChange={(v) => setPerm({ editCaptions: v })} />
          <Toggle label="Move or unschedule posts" line="New times for scheduled posts, or taking them off the schedule." checked={perm.manageSchedules} disabled={off} onChange={(v) => setPerm({ manageSchedules: v })} />
          <Toggle label="Prepare posts to publish or schedule" line="Publishing and scheduling still wait for your approval." checked={perm.publishing} disabled={off} onChange={(v) => setPerm({ publishing: v })} />
          <Toggle label="Draft comment replies" checked={perm.commentReplies} disabled={off} onChange={(v) => setPerm({ commentReplies: v })} />
          <Toggle label="Draft DM replies" checked={perm.dmReplies} disabled={off} onChange={(v) => setPerm({ dmReplies: v, dmAutopilot: v ? perm.dmAutopilot : false })} />
        </div>
      </fieldset>
    </div>
  );
}

function ReplyRulesTab({ draft, setDraft, off }: Form) {
  const perm = draft.permissions;
  const setPerm = permSetter(setDraft);
  return (
    <div className="grid grid-cols-1 gap-6 pb-2">
      <fieldset>
        <legend className="text-[13px] font-semibold">Replies autopilot may send</legend>
        <p className="mt-1 text-[12px] text-muted-foreground">Only low risk messages with a verified answer. Anything else comes to you.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {AUTO_CATEGORIES.map((c) => (
            <Chip key={c} on={perm.replyCategories.includes(c)} disabled={off} onClick={() => setPerm({ replyCategories: flip(perm.replyCategories, c) })}>
              {c === "faq" ? "FAQ" : c.charAt(0).toUpperCase() + c.slice(1)}
            </Chip>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-[13px] font-semibold">Direct messages</legend>
        <Toggle label="Send simple DM replies on autopilot" line={perm.dmReplies ? "Instagram and Facebook only, inside their 24 hour reply window." : "Turn on Draft DM replies in Permissions first."} checked={perm.dmAutopilot} disabled={off || !perm.dmReplies} onChange={(v) => setPerm({ dmAutopilot: v })} />
      </fieldset>
    </div>
  );
}

function LimitsTab({ draft, setDraft, off }: Form) {
  return (
    <div className="grid grid-cols-1 gap-6 pb-2">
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

      <label className="grid max-w-[260px] grid-cols-1 gap-1 text-[13px]">
        <span className="font-semibold">Most posts in one auto-run change</span>
        <Input type="number" inputMode="numeric" min={1} max={50} value={draft.autoMaxPosts} disabled={off} onChange={(e) => setDraft((d) => ({ ...d, autoMaxPosts: Number(e.target.value) }))} />
        <span className="text-[12px] text-muted-foreground">{draft.autonomy === "auto_reversible" ? "A bigger change asks first." : "Used when changes to posts auto-run (Automation)."}</span>
      </label>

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
    </div>
  );
}

/** R1569: forgetting is its own small PATCH, sent at once; it never carries the unsaved changes of the draft. */
function Memory({ settings, accounts, canDecide, busy, onSaved }: { settings: SettingsView; accounts: AccountCapsView[]; canDecide: boolean; busy: boolean; onSaved: (s: SettingsView) => void }) {
  const toast = useToast();
  const [forgetting, setForgetting] = useState<string | null>(null);
  const remembered = memoryRows(settings.preferences, accounts);
  const forget = async (row: MemoryRow) => {
    setForgetting(row.key);
    try {
      const r = await agentApi<unknown>("/api/agent/settings", { method: "PATCH", json: forgetPatch(row.key) });
      onSaved(unwrap<SettingsView>(r, "settings"));
      toast(`Forgotten: ${row.label}.`, "ok");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setForgetting(null);
    }
  };
  return (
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
