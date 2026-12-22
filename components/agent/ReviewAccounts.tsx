"use client";
import { useState } from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import type { AccountCapsView } from "@/lib/agent/views";
import { SMALL_BTN, PracticeTag } from "./bits";
import { accountGaps, CAP_LABEL, needsPermission, platformName } from "./agent-core";
import { accountName } from "./AccountPicker";
import { HEAD_BTN } from "./AgentHeader";

/**
 * R1554: a panel that lists every account with what the agent can do there and what each one still lacks, with the
 * reason the capability check gave.
 * R1572: no banner over the chat. A small shield in the header says how many accounts lack something and opens the
 * same panel; a change that really needs a missing permission says so on its own card.
 */
export function PermissionIndicator({ accounts, owner }: { accounts: AccountCapsView[]; owner: boolean }) {
  const [open, setOpen] = useState(false);
  if (!needsPermission(accounts)) return null;
  const gaps = new Map(accountGaps(accounts).map((g) => [g.accountId, g.missing]));
  const n = gaps.size;
  const label = n === 1 ? "1 account needs permission. Review accounts" : `${n} accounts need permission. Review accounts`;
  return (
    <>
      <button type="button" className={HEAD_BTN} aria-label={label} title={n === 1 ? "1 account needs permission" : `${n} accounts need permission`} onClick={() => setOpen(true)} data-agent-permission>
        <ShieldAlert className="h-5 w-5 text-warning-ink" aria-hidden />
        <span aria-hidden className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-secondary px-1 text-[11px] font-semibold tabular-nums text-foreground hairline">{n}</span>
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Review accounts" description="What the agent can do on each account, and what it still needs.">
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
