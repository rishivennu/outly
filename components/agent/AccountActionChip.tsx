"use client";
import { KeyRound, RefreshCw, ShieldCheck, UserCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { SMALL_BTN } from "./bits";
import type { AccountChip } from "./task-card-core";

const ICON = { grant_access: ShieldCheck, select_account: UserCheck, reconnect: RefreshCw, connect: KeyRound } as const;

/**
 * R1595: one step that lets the agent use an account. Grant Access opens the agent's permissions, Select Account
 * adds it to this chat's pick, Reconnect and Connect go to the platform's own connect flow.
 */
export function AccountActionChip({ chip, disabled, onGrant, onSelect }: { chip: AccountChip; disabled?: boolean; onGrant?: () => void; onSelect?: (accountId: string) => void }) {
  const Icon = ICON[chip.action];
  const body = (
    <>
      <Icon className="h-4 w-4" aria-hidden /> {chip.label}
    </>
  );
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-warning/10 px-3 py-2 text-[13px]" data-agent-account-chip={chip.action}>
      <p className="min-w-0 flex-1 basis-52 text-warning-ink [overflow-wrap:anywhere]">{chip.text}</p>
      {chip.href ? (
        <a href={chip.href} className={cn(SMALL_BTN, "shrink-0")}>{body}</a>
      ) : chip.action === "select_account" ? (
        <button type="button" className={cn(SMALL_BTN, "shrink-0")} disabled={disabled || !onSelect} onClick={() => onSelect?.(chip.accountId)}>{body}</button>
      ) : (
        <button type="button" className={cn(SMALL_BTN, "shrink-0")} disabled={disabled || !onGrant} onClick={() => onGrant?.()}>{body}</button>
      )}
    </li>
  );
}
