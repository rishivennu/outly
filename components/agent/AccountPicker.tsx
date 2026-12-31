"use client";
import { useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search } from "lucide-react";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import type { AccountLimits } from "@/lib/agent/policy-core";
import { accountState, scopeText, toggleIds, type AccountState } from "@/lib/agent/scope-core";
import type { AccountCapsView } from "@/lib/agent/views";
import { fmtHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { PracticeTag } from "./bits";
import { accountGroups, platformName } from "./agent-core";

export const accountName = (a: Pick<AccountCapsView, "handle" | "displayName" | "platform">) => fmtHandle(a.handle) || a.displayName || platformName(a.platform);

const ROW = "flex min-h-11 w-full items-center gap-3 rounded-2xl px-2 py-1.5 text-left";
/** R1574: one pill look for every control in the bar. R1628: as tall as the profiles bar above it, with its corners. */
export const BAR_PILL = "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-secondary/50 px-2.5 sm:px-3.5 xl:rounded-[14px] text-[13px] font-medium text-foreground transition-colors duration-menu hairline [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[expanded=true]:bg-secondary";
const TOOL = "inline-flex min-h-9 touch:min-h-11 items-center rounded-full px-3 text-[13px] font-medium transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

export const STATE_TONE: Record<AccountState["key"], string> = {
  ready: "text-success-ink",
  reconnect: "text-warning-ink",
  not_allowed: "text-muted-foreground",
  missing_scope: "text-warning-ink",
};

export function Avatar({ a, size = "h-7 w-7" }: { a: Pick<AccountCapsView, "avatarUrl" | "platform" | "handle" | "displayName">; size?: string }) {
  return (
    <span aria-hidden className="relative shrink-0">
      <AccountAvatar src={a.avatarUrl} name={accountName(a)} className={cn(size, "text-[12px]")} />
      <span className="absolute -bottom-0.5 -right-0.5 grid h-3.5 w-3.5 place-items-center rounded-full bg-card">
        <PlatformGlyph platform={a.platform} className="h-2.5 w-2.5" />
      </span>
    </span>
  );
}

function Tick({ on, part = false }: { on: boolean; part?: boolean }) {
  return (
    <span aria-hidden className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-md hairline", on ? "bg-foreground text-background" : "bg-background")}>
      {on ? <Check className="h-3.5 w-3.5" /> : part ? <span className="h-0.5 w-2.5 rounded-full bg-foreground" /> : null}
    </span>
  );
}

/**
 * R1554: the composer's account selector. R1572: the scope of what you ask.
 * R1574: it lives in the control bar under the header and is the chat's saved scope. Nothing picked reads "All
 * accounts" (every account the agent may use). Every account can be picked, with its state beside it: picking one
 * never lets the agent act where Settings, Permissions don't allow it, it only narrows the chat to it.
 * R1628: the control bar picks with ProfilesBar now, so no page shows this one.
 */
export function AccountPicker({ accounts, picked, onChange, disabled, limits = null, only = [], onShowAll }: { accounts: AccountCapsView[]; picked: string[]; onChange: (ids: string[]) => void; disabled: boolean; limits?: AccountLimits | null; only?: readonly string[]; onShowAll?: () => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => (only.length ? accounts.filter((a) => only.includes(a.platform)) : accounts), [accounts, only]);
  const groups = useMemo(() => accountGroups(shown, q), [shown, q]);
  const visible = groups.flatMap((g) => g.items.map((x) => x.a.accountId));
  const label = scopeText(accounts, picked);
  const chosen = accounts.filter((a) => picked.includes(a.accountId));
  const glyphs = [...new Set((chosen.length ? chosen : accounts).map((a) => a.platform))];

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cn(BAR_PILL, "min-w-0 max-w-[16rem] max-sm:min-w-11 max-sm:justify-center max-sm:px-1")}
          disabled={disabled || accounts.length === 0}
          aria-label={`Accounts for this chat: ${label.long}`}
          title={label.long}
          data-agent-scope
        >
          {chosen.length === 1 ? (
            <Avatar a={chosen[0]!} size="h-6 w-6 max-sm:h-8 max-sm:w-8" />
          ) : (
            <span aria-hidden className="flex shrink-0 -space-x-1 max-sm:-space-x-3">
              {glyphs.slice(0, 3).map((p) => (
                <span key={p} className="grid h-5 w-5 place-items-center rounded-full bg-card hairline max-sm:h-7 max-sm:w-7">
                  <PlatformGlyph platform={p} className="h-3 w-3 max-sm:h-4 max-sm:w-4" />
                </span>
              ))}
            </span>
          )}
          {/* R1615: a phone shows the photo (or logos) alone; the handle is in the label and the title. */}
          <span aria-hidden className="min-w-0 truncate max-sm:hidden">{label.text}</span>
          <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground max-sm:hidden transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Choose accounts"
          onOpenAutoFocus={(e) => {
            if (!search.current || window.matchMedia("(pointer: coarse)").matches) return;
            e.preventDefault();
            search.current.focus();
          }}
          className="glass hairline z-[65] flex max-h-[min(30rem,70dvh,var(--radix-popover-content-available-height))] w-[min(23rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-[20px] shadow-[0_18px_40px_-20px_rgb(0_0_0/.5)] outline-none"
        >
          <div className="border-b border-border/60 p-2">
            <label className="flex min-h-11 items-center gap-2 rounded-full bg-background/70 px-3 hairline focus-within:outline focus-within:outline-2 focus-within:outline-ring">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="sr-only">Search accounts</span>
              <input ref={search} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search accounts" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
            </label>
            {only.length > 0 && (
              <p className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 px-2 text-[12px] text-muted-foreground">
                <span className="min-w-0">Showing {only.map(platformName).join(", ")}.</span>
                {onShowAll && (
                  <button type="button" className="min-h-9 touch:min-h-11 font-medium text-foreground underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" onClick={onShowAll}>
                    Show all platforms
                  </button>
                )}
              </p>
            )}
          </div>
          <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
            {!q && (
              <button type="button" aria-pressed={picked.length === 0} className={cn(ROW, "mb-1 [@media(hover:hover)]:hover:bg-secondary/60")} onClick={() => onChange([])}>
                <Tick on={picked.length === 0} />
                <span className="min-w-0 flex-1 text-sm font-medium">All accounts the agent may use</span>
              </button>
            )}
            {groups.length === 0 && <p className="px-2 py-3 text-[13px] text-muted-foreground">No account matches that.</p>}
            {groups.map((g) => {
              const ids = g.items.map((x) => x.a.accountId);
              const onCount = ids.filter((x) => picked.includes(x)).length;
              const whole = onCount === ids.length;
              return (
                <fieldset key={g.platform} className="mb-1 last:mb-0">
                  <legend className="sr-only">{g.label}</legend>
                  <button type="button" aria-pressed={whole} className={cn(ROW, "[@media(hover:hover)]:hover:bg-secondary/60")} onClick={() => onChange(toggleIds(picked, ids))}>
                    <Tick on={whole} part={onCount > 0 && !whole} />
                    <PlatformGlyph platform={g.platform} className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1 text-sm font-semibold">All {g.label}</span>
                    <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{g.items.length}</span>
                  </button>
                  {g.items.map(({ a }) => {
                    const on = picked.includes(a.accountId);
                    const st = accountState(a, limits);
                    return (
                      <label key={a.accountId} className={cn(ROW, "cursor-pointer pl-6 [@media(hover:hover)]:hover:bg-secondary/60")}>
                        <input type="checkbox" className="peer sr-only" checked={on} onChange={() => onChange(on ? picked.filter((x) => x !== a.accountId) : [...picked, a.accountId])} />
                        <span className="rounded-md peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-ring">
                          <Tick on={on} />
                        </span>
                        <Avatar a={a} />
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                            <span className="min-w-0 truncate">{accountName(a)}</span>
                            {a.practice && <PracticeTag />}
                          </span>
                          <span className={cn("block text-[12px] [overflow-wrap:anywhere]", STATE_TONE[st.key])} data-account-state={st.key}>
                            {st.label}
                            {st.key !== "ready" && st.fix ? <span className="text-muted-foreground">. {st.fix}</span> : null}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-1 border-t border-border/60 p-2">
            <button type="button" className={TOOL} disabled={visible.length === 0 || visible.every((x) => picked.includes(x))} onClick={() => onChange([...new Set([...picked, ...visible])])}>
              Select all
            </button>
            <button type="button" className={TOOL} disabled={picked.length === 0} onClick={() => onChange([])}>
              Clear
            </button>
            <Popover.Close className={cn(TOOL, "ml-auto bg-foreground text-background [@media(hover:hover)]:hover:bg-foreground/90")}>Done</Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
