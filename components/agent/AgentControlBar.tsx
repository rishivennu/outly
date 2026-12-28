"use client";
import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Settings2 } from "lucide-react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { PLATFORMS, type Platform } from "@/lib/domain";
import { AGENT_MODES, MODE_LINE, modeBlock, modeOf, modePatch, pickPlatforms, platformsOf, type AgentMode } from "@/lib/agent/scope-core";
import type { AccountCapsView, ConversationListItem, SettingsView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText } from "./bits";
import { platformName, unwrap } from "./agent-core";
import { AccountPicker, BAR_PILL } from "./AccountPicker";
import type { SettingsTab } from "./SettingsSheet";

const POP = "glass hairline z-[65] max-h-[min(30rem,70dvh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-[20px] p-2 text-sm shadow-[0_18px_40px_-20px_rgb(0_0_0/.5)] outline-none";
const OPTION = "flex min-h-11 w-full items-start gap-3 rounded-2xl px-2 py-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 [@media(hover:hover)]:enabled:hover:bg-secondary/60";
/** Ticks in the popover land in one save, so a run of them is one PATCH (the route allows 30 a minute). */
const SAVE_AFTER_MS = 500;
/** R1615: on a phone a picture pill is a 44px round button around its logo or photo. */
const ICON_ONLY = "max-sm:min-w-11 max-sm:justify-center max-sm:px-1";

function Tick({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={cn("mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md hairline", on ? "bg-foreground text-background" : "bg-background")}>
      {on && <Check className="h-3.5 w-3.5" />}
    </span>
  );
}

const flip = <T,>(xs: readonly T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

function platformText(ps: readonly string[]): string {
  if (!ps.length) return "All platforms";
  if (ps.length <= 2) return ps.map(platformName).join(" + ");
  return `${ps.length} platforms`;
}

/**
 * R1574: the control bar under the header, the one place to choose what this chat works on and how far the agent
 * goes: platforms, accounts, the automation mode, whether the accounts need anything, and Settings. The accounts
 * are the chat's own scope, saved on the chat (a new chat takes them with its first message). Picking never grants:
 * Settings, Permissions still decide where the agent may act. One row; on phones it scrolls sideways.
 */
export function AgentControlBar({ accounts, picked, onPicked, conversationId, settings, canDecide, autopilot, disabled, onSettings, onSaved, permission = null }: { accounts: AccountCapsView[]; picked: string[]; onPicked: (ids: string[]) => void; conversationId: string | null; settings: SettingsView; canDecide: boolean; autopilot?: boolean; disabled: boolean; onSettings: (tab?: SettingsTab) => void; onSaved: (s: SettingsView) => void; permission?: React.ReactNode }) {
  const [only, setOnly] = useState<Platform[]>([]);
  const [scopeSave, setScopeSave] = useState<{ state: "saving" } | { state: "error"; text: string; cid: string; ids: string[] } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const connected = PLATFORMS.filter((p) => accounts.some((a) => a.platform === p));
  const shownPlatforms = only.length ? only : platformsOf(accounts, picked);

  // Another chat, or the scope back to All accounts: the platform filter follows.
  useEffect(() => {
    if (!picked.length) setOnly([]);
  }, [picked.length]);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setScopeSave(null);
  }, [conversationId]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const save = async (cid: string, ids: string[]) => {
    const n = ++seq.current;
    setScopeSave({ state: "saving" });
    try {
      const r = await agentApi<unknown>(`/api/agent/conversations/${encodeURIComponent(cid)}`, { method: "PATCH", json: { accountIds: ids.length ? ids : null } });
      if (n !== seq.current) return;
      setScopeSave(null);
      // The server keeps only the workspace's own accounts; the bar shows what it kept.
      const kept = unwrap<ConversationListItem & { accountIds?: string[] | null }>(r, "conversation").accountIds ?? [];
      if (kept.length !== ids.length) onPicked(kept);
    } catch (e) {
      if (n === seq.current) setScopeSave({ state: "error", text: errText(e), cid, ids });
    }
  };

  const pick = (ids: string[]) => {
    onPicked(ids);
    if (!conversationId) return;
    const cid = conversationId;
    if (timer.current) clearTimeout(timer.current);
    setScopeSave({ state: "saving" });
    timer.current = setTimeout(() => {
      timer.current = null;
      void save(cid, ids);
    }, SAVE_AFTER_MS);
  };

  const choosePlatforms = (ps: Platform[]) => {
    setOnly(ps);
    pick(pickPlatforms(accounts, picked, ps));
  };

  return (
    <div role="group" aria-label="What this chat works on" className="glass hairline mb-2 flex min-h-[52px] shrink-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain rounded-[22px] px-1.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" data-agent-control-bar>
      {connected.length > 1 && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <button type="button" className={cn(BAR_PILL, ICON_ONLY)} disabled={disabled} aria-label={`Platforms: ${platformText(shownPlatforms)}`} data-agent-platforms>
              {/* R1615: on a phone the pill is its logos alone (the name is in the label), like the calendar's bar. */}
              <span aria-hidden className="flex shrink-0 -space-x-1 max-sm:-space-x-3">
                {(shownPlatforms.length ? shownPlatforms : connected).slice(0, 3).map((p) => (
                  <span key={p} className="grid h-5 w-5 place-items-center rounded-full bg-card hairline max-sm:h-7 max-sm:w-7">
                    <PlatformGlyph platform={p} className="h-3 w-3 max-sm:h-4 max-sm:w-4" />
                  </span>
                ))}
              </span>
              <span aria-hidden className="max-w-[10rem] truncate max-sm:hidden">{platformText(shownPlatforms)}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side="bottom" align="start" sideOffset={8} collisionPadding={12} aria-label="Choose platforms" className={POP} data-lenis-prevent>
              <button type="button" aria-pressed={shownPlatforms.length === 0} className={OPTION} onClick={() => choosePlatforms([])}>
                <Tick on={shownPlatforms.length === 0} />
                <span className="min-w-0 flex-1 font-medium">All platforms</span>
              </button>
              {connected.map((p) => {
                const on = shownPlatforms.includes(p);
                const n = accounts.filter((a) => a.platform === p).length;
                return (
                  <button key={p} type="button" aria-pressed={on} className={OPTION} onClick={() => choosePlatforms(flip(shownPlatforms, p))}>
                    <Tick on={on} />
                    <PlatformGlyph platform={p} className="mt-0.5 h-5 w-5 shrink-0" />
                    <span className="min-w-0 flex-1 font-medium">{platformName(p)}</span>
                    <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{n === 1 ? "1 account" : `${n} accounts`}</span>
                  </button>
                );
              })}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      <span aria-hidden className="shrink-0 pl-1.5 text-[12px] text-muted-foreground max-sm:hidden">Working on</span>
      <AccountPicker accounts={accounts} picked={picked} onChange={pick} disabled={disabled} limits={settings.permissions} only={only} onShowAll={() => setOnly([])} />
      {scopeSave?.state === "saving" && (
        <span role="status" className="shrink-0 px-1 text-[12px] text-muted-foreground">
          Saving…
        </span>
      )}
      {scopeSave?.state === "error" && (
        <button type="button" className={cn(BAR_PILL, "text-destructive")} title={scopeSave.text} aria-label={`The accounts for this chat weren't saved. ${scopeSave.text} Retry`} onClick={() => void save(scopeSave.cid, scopeSave.ids)}>
          Not saved. Retry
        </button>
      )}

      <ModePill settings={settings} canDecide={canDecide} autopilot={autopilot} onSaved={onSaved} onSettings={() => onSettings("automation")} />
      {permission}

      <button type="button" className={cn(BAR_PILL, "ml-auto")} onClick={() => onSettings()} data-agent-bar-settings>
        <Settings2 className="h-4 w-4 shrink-0" aria-hidden />
        <span className="max-sm:sr-only">Settings</span>
      </button>
    </div>
  );
}

/**
 * Suggest, Approval or Autopilot, the one mode shown. Saves replyMode and autonomy only: pausing or turning the agent
 * off stays in the header's automation control. Read only for anyone who can't change settings.
 */
function ModePill({ settings, canDecide, autopilot, onSaved, onSettings }: { settings: SettingsView; canDecide: boolean; autopilot?: boolean; onSaved: (s: SettingsView) => void; onSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<AgentMode | null>(null);
  const [problem, setProblem] = useState<{ mode: AgentMode; text: string } | null>(null);
  const mode = modeOf(settings);
  const readOnly = modeBlock(mode, { canDecide });

  const choose = async (next: AgentMode) => {
    if (next === mode && !problem) return;
    setSaving(next);
    setProblem(null);
    try {
      const r = await agentApi<unknown>("/api/agent/settings", { method: "PATCH", json: modePatch(next) });
      onSaved(unwrap<SettingsView>(r, "settings"));
    } catch (e) {
      setProblem({ mode: next, text: errText(e) });
    } finally {
      setSaving(null);
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={cn(BAR_PILL, problem && "text-destructive")} aria-label={`Automation mode: ${MODE_LINE[saving ?? mode].label}${saving ? ", saving" : problem ? ", not saved" : ""}`} data-agent-mode>
          <span className="text-muted-foreground max-sm:hidden">Mode</span>
          <span>{MODE_LINE[saving ?? mode].label}</span>
          {saving && <span className="text-[12px] text-muted-foreground">Saving…</span>}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="bottom" align="start" sideOffset={8} collisionPadding={12} aria-label="Automation mode" className={POP} data-lenis-prevent>
          {readOnly && <p className="px-2 pb-1 pt-1 text-[13px] text-muted-foreground">{readOnly}</p>}
          <div role="radiogroup" aria-label="Automation mode">
            {AGENT_MODES.map((m) => {
              const why = readOnly ? null : modeBlock(m, { canDecide, autopilot });
              const on = (saving ?? mode) === m;
              return (
                <button key={m} type="button" role="radio" aria-checked={on} disabled={!!readOnly || !!why || saving !== null} className={OPTION} onClick={() => void choose(m)}>
                  <span aria-hidden className={cn("mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full hairline", on ? "bg-foreground" : "bg-background")}>
                    {on && <span className="h-2 w-2 rounded-full bg-background" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{MODE_LINE[m].label}</span>
                    <span className="block text-[12px] text-muted-foreground">{why ?? MODE_LINE[m].line}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {problem && (
            <div role="alert" className="mx-2 mt-1 flex flex-wrap items-center gap-2 text-[13px] text-destructive">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{problem.text}</span>
              <button type="button" className="min-h-9 touch:min-h-11 rounded-full px-3 font-medium text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" onClick={() => void choose(problem.mode)}>
                Retry
              </button>
            </div>
          )}
          <p className="px-2 pt-2 text-[12px] text-muted-foreground">Autopilot stays inside your limits, hours and permissions. Pausing is in the status control above.</p>
          <button type="button" className={cn(OPTION, "mt-1 font-medium")} onClick={() => (setOpen(false), onSettings())}>
            More in Settings
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
