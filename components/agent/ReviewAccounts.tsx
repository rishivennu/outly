"use client";
import { useState } from "react";
import Link from "next/link";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import type { AccountLimits } from "@/lib/agent/policy-core";
import { scopeIssues } from "@/lib/agent/scope-core";
import type { AccountCapsView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { SMALL_BTN, PracticeTag } from "./bits";
import { accountGaps, CAP_LABEL, platformName } from "./agent-core";
import { accountName, Avatar, BAR_PILL, STATE_TONE } from "./AccountPicker";

/**
 * R1554: a panel that lists every account with what the agent can do there and what each one still lacks, with the
 * reason the capability check gave.
 * R1572: no banner over the chat. A small shield in the header says how many accounts lack something and opens the
 * same panel; a change that really needs a missing permission says so on its own card.
 * R1574: it sits in the control bar and speaks for the chat's accounts: "All set", or how many need attention, each
 * with its fix (reconnect, a platform permission, or allowing it in Settings, Permissions).
 */
export function PermissionIndicator({ accounts, owner, picked = [], limits = null, onPermissions }: { accounts: AccountCapsView[]; owner: boolean; picked?: readonly string[]; limits?: AccountLimits | null; onPermissions?: () => void }) {
  const [open, setOpen] = useState(false);
  if (!accounts.length) return null;
  const gaps = new Map(accountGaps(accounts).map((g) => [g.accountId, g.missing]));
  const issues = scopeIssues(accounts, picked, limits);
  const n = issues.length;
  const label = n === 0 ? "All set" : n === 1 ? "1 account needs attention" : `${n} accounts need attention`;
  return (
    <>
      <button type="button" className={cn(BAR_PILL, !n && "max-sm:min-w-11 max-sm:justify-center max-sm:px-1")} aria-label={`${label}. Review accounts`} onClick={() => setOpen(true)} data-agent-permission>
        {n ? <ShieldAlert className="h-4 w-4 shrink-0 text-warning-ink" aria-hidden /> : <ShieldCheck className="h-4 w-4 shrink-0 text-success-ink" aria-hidden />}
        <span className="max-sm:hidden">{label}</span>
        {n > 0 && <span className="sm:hidden">{n} to fix</span>}
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Review accounts" description="What the agent can do on each account, and what it still needs.">
        {n > 0 && (
          <section aria-labelledby="agent-attention" className="pt-2">
            <h3 id="agent-attention" className="text-[13px] font-semibold">Needs attention in this chat</h3>
            <ul className="mt-2 grid grid-cols-1 gap-2">
              {issues.map(({ a, state }) => (
                <li key={a.accountId} className="flex min-w-0 items-start gap-3 rounded-[20px] bg-secondary/40 p-3 hairline">
                  <Avatar a={a} size="h-8 w-8" />
                  <div className="min-w-0 flex-1 text-[13px]">
                    <p className="truncate text-sm font-semibold">{accountName(a)}</p>
                    <p className={cn("font-medium", STATE_TONE[state.key])}>{state.label}</p>
                    {state.fix && <p className="text-muted-foreground [overflow-wrap:anywhere]">{state.fix}</p>}
                  </div>
                  {state.key === "not_allowed" && onPermissions ? (
                    <button type="button" className={cn(SMALL_BTN, "shrink-0")} onClick={() => (setOpen(false), onPermissions())}>
                      Open Permissions
                    </button>
                  ) : state.key !== "not_allowed" && owner ? (
                    <Link href="/accounts" className={cn(SMALL_BTN, "shrink-0")}>
                      {state.key === "reconnect" ? "Reconnect" : "Fix"}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        )}
        <h3 className={cn("text-[13px] font-semibold", n > 0 ? "mt-5" : "mt-2")}>Every account</h3>
        <ul className="grid grid-cols-1 gap-3 pt-2">
          {accounts.map((a) => {
            const missing = gaps.get(a.accountId) ?? [];
            const on = (Object.keys(a.caps) as (keyof typeof a.caps)[]).filter((c) => a.caps[c].state === "enabled").map((c) => CAP_LABEL[c]);
            return (
              <li key={a.accountId} className="rounded-[20px] bg-secondary/40 p-3 hairline">
                <div className="flex min-w-0 items-center gap-2">
                  <PlatformGlyph platform={a.platform} className="h-5 w-5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold">{accountName(a)}</span>
                  <span className="shrink-0 text-[12px] text-muted-foreground">{platformName(a.platform)}</span>
                  {a.practice && <PracticeTag />}
                </div>
                <p className="mt-2 text-[12px] text-muted-foreground">{on.length ? `Can do: ${on.join(", ")}` : "The agent can't act on this account yet."}</p>
                {missing.length > 0 && (
                  <ul className="mt-2 grid grid-cols-1 gap-1 text-[13px]">
                    {missing.map((m) => (
                      <li key={m.cap} className="[overflow-wrap:anywhere]"><span className="font-medium">{m.label}:</span> <span className="text-muted-foreground">{m.reason}</span></li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        {owner ? (
          <Link href="/accounts" className={`${SMALL_BTN} mt-4`}>Open accounts</Link>
        ) : (
          <p className="mt-4 text-[13px] text-muted-foreground">The workspace owner reconnects accounts and grants permissions.</p>
        )}
      </Sheet>
    </>
  );
}
