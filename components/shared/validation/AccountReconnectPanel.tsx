"use client";
import { useState } from "react";
import { ExternalLink, Loader2, RefreshCw, Trash2, UserRoundCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { fmtHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";

export interface PanelAccount {
  id: string;
  username?: string | null;
  displayName?: string | null;
  avatar?: string | null;
}

/**
 * R1571: one account that can't take the post, fixed from the popup: who it is, what is wrong (signed out, posting
 * not allowed, not connected) and the ways out. Reconnect runs the platform's own sign-in and comes back to this same
 * popup; only the server's answer afterwards (the account and the permissions the platform really granted) clears it,
 * never the window closing. Pick another account swaps it on this post; taking it off asks once first.
 */
export function AccountReconnectPanel({ platform: p, account, statusLabel, reason, outcome, checking, others = [], onReconnect, onRefresh, onPick, onRemove, online = true, reconnectLabel }: {
  platform: Platform;
  account: PanelAccount | null;
  /** "Permission expired", "Needs attention": in words, beside the icon. */
  statusLabel: string;
  reason: string;
  /** How the last connect round trip went, when it came back to this popup. */
  outcome?: "connected" | "failed" | "unknown" | null;
  /** The server is checking this account again. */
  checking?: boolean;
  /** Other connected accounts on this platform that could take it instead. */
  others?: readonly PanelAccount[];
  onReconnect: () => void;
  onRefresh?: () => void;
  onPick?: (id: string) => void;
  onRemove?: () => void;
  online?: boolean;
  reconnectLabel?: string;
}) {
  const [asking, setAsking] = useState(false);
  const name = PLATFORM_META[p].name;
  const who = account ? fmtHandle(account.username) || account.displayName || name : name;
  const back = outcome === "failed" ? `The ${name} sign-in didn't go through, so nothing changed. Try again when you're ready.` : outcome === "connected" ? `${name} sent you back. Checking what it allowed…` : outcome === "unknown" ? `${name} isn't connected yet. Closing its window doesn't connect it.` : null;
  return (
    <div className="grid grid-cols-1 gap-3" data-account-fix={account?.id ?? p}>
      <div className="flex items-center gap-3">
        <span className="relative shrink-0">
          {account?.avatar ? <img src={account.avatar} alt="" className="h-11 w-11 rounded-full object-cover hairline" /> : <PlatformOrb platform={p} size={44} />}
          {account?.avatar && <PlatformOrb platform={p} size={18} className="absolute -bottom-0.5 -right-0.5 ring-2 ring-background" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{who}</p>
          <p className="text-xs text-muted-foreground">
            {name} · <span className="font-medium text-warning-ink">{statusLabel}</span>
          </p>
        </div>
      </div>
      <p className="text-[13px] leading-snug">{reason}</p>
      {back && (
        <p role="status" className={cn("text-xs", outcome === "failed" ? "text-[hsl(0_72%_38%)] dark:text-destructive" : "text-muted-foreground")}>
          {checking && <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin align-[-2px] motion-reduce:animate-none" aria-hidden="true" />}
          {back}
        </p>
      )}
      {asking ? (
        <div role="alertdialog" aria-label={`Take ${who} off this post?`} className="flex flex-wrap items-center gap-2 rounded-2xl bg-destructive/[0.06] p-2.5">
          <p className="min-w-0 flex-1 text-[13px] font-medium">Take {who} off this post? The other accounts keep it.</p>
          <Button variant="subtle" size="sm" className="min-h-11" onClick={() => setAsking(false)}>
            Keep it
          </Button>
          <Button variant="danger" size="sm" className="min-h-11" onClick={() => (setAsking(false), onRemove?.())}>
            Take it off
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" className="min-h-11" onClick={onReconnect} disabled={!online || checking}>
            <ExternalLink className="h-4 w-4" aria-hidden="true" /> {reconnectLabel ?? (account ? "Reconnect" : "Connect")} {name}
          </Button>
          {onRefresh && (
            <Button variant="subtle" size="sm" className="min-h-11" onClick={onRefresh} disabled={!online || checking} aria-busy={checking || undefined}>
              <RefreshCw className={cn("h-4 w-4", checking && "animate-spin motion-reduce:animate-none")} aria-hidden="true" /> Check again
            </Button>
          )}
          {onRemove && (
            <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setAsking(true)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" /> Take it off this post
            </Button>
          )}
        </div>
      )}
      {onPick && others.length > 0 && !asking && (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">Or send it from another {name} account</p>
          <div className="flex flex-wrap gap-2">
            {others.map((o) => (
              <Button key={o.id} variant="outline" size="sm" className="min-h-11" onClick={() => onPick(o.id)}>
                <UserRoundCog className="h-4 w-4" aria-hidden="true" /> {fmtHandle(o.username) || o.displayName || name}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
