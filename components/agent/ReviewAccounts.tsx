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

/**
 * R1554: one quiet notice instead of a hint per chip, and a panel that lists every account with what the agent can
 * do there and what each one still lacks, with the reason the capability check gave.
 */
export function ReviewAccounts({ accounts, owner }: { accounts: AccountCapsView[]; owner: boolean }) {
  const [open, setOpen] = useState(false);
  if (!needsPermission(accounts)) return null;
  const gaps = new Map(accountGaps(accounts).map((g) => [g.accountId, g.missing]));
  return (
    <>
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] bg-warning/10 px-3 py-2 text-[13px] hairline">
        <ShieldAlert className="h-4 w-4 shrink-0 text-warning-ink" aria-hidden />
        <span className="min-w-0 flex-1 font-medium">Some accounts require permission.</span>
        <button type="button" className={SMALL_BTN} onClick={() => setOpen(true)}>Review accounts</button>
      </div>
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
