"use client";
import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { CircleAlert, X } from "lucide-react";
import { POP_PANEL } from "@/components/shared/PopMenu";
import { platformName, type HealthItem } from "@/lib/accounts-bar-core";
import { cn } from "@/lib/utils";
import { ProfileFace } from "./ProfileFace";

/**
 * R1624: account problems as one small button beside the profiles, in place of a warning across the page. It shows how
 * many need attention and opens a panel with each one: what is wrong, and the way to fix it. `elsewhere` lists the
 * profiles this page can not use, and why, so nothing silently goes missing. Without either there is no button.
 */
const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function Item({ it }: { it: HealthItem }) {
  return (
    <li className="flex items-center gap-3 rounded-2xl px-2 py-2">
      <ProfileFace avatar={it.avatar} name={it.name} platform={it.platform} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-semibold">
          {it.name}
          <span className="sr-only"> on {platformName(it.platform)}</span>
        </p>
        <p className="text-[12.5px] leading-snug text-muted-foreground">{it.what}</p>
      </div>
      {it.fix && (
        <a href={it.fix.href} data-press="" className={cn("inline-flex h-9 touch:h-11 shrink-0 items-center rounded-full bg-foreground px-3.5 text-[13px] font-semibold text-background", RING)}>
          {it.fix.label}
          <span className="sr-only">
            {" "}
            {it.name} on {platformName(it.platform)}
          </span>
        </a>
      )}
    </li>
  );
}

export function AccountHealth({ problems, elsewhere = [], elsewhereTitle = "Not available here", className }: { problems: readonly HealthItem[]; elsewhere?: readonly HealthItem[]; elsewhereTitle?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const n = problems.length;
  useEffect(() => {
    if (!n && !elsewhere.length) setOpen(false);
  }, [n, elsewhere.length]);
  if (!n && !elsewhere.length) return null;
  const label = n ? `Account health: ${n} ${n === 1 ? "profile needs" : "profiles need"} attention` : `Account health: ${elsewhere.length} ${elsewhere.length === 1 ? "profile" : "profiles"} not available here`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          title="Account health"
          data-account-health={n}
          className={cn(
            "relative inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 max-sm:px-0 text-[13px] font-semibold tabular-nums transition-colors duration-200 motion-reduce:transition-none",
            n ? "bg-warning/[0.12] text-warning-ink [@media(hover:hover)]:hover:bg-warning/20" : "text-muted-foreground [@media(hover:hover)]:hover:bg-foreground/[0.06] [@media(hover:hover)]:hover:text-foreground",
            RING,
            className,
          )}
        >
          <CircleAlert className="h-[18px] w-[18px]" aria-hidden="true" />
          {n > 0 && (
            <span aria-hidden="true" className="max-sm:absolute max-sm:-right-0.5 max-sm:-top-0.5 max-sm:grid max-sm:h-[18px] max-sm:min-w-[18px] max-sm:place-items-center max-sm:rounded-full max-sm:bg-warning max-sm:px-1 max-sm:text-[10.5px] max-sm:font-bold max-sm:leading-none max-sm:text-[#2a1a00] max-sm:ring-2 max-sm:ring-background">
              {n}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          data-lenis-prevent
          aria-labelledby="account-health-h"
          className={cn(POP_PANEL, "w-[min(92vw,24rem)] p-2")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            title.current?.focus();
          }}
        >
          <div className="flex items-center justify-between gap-2 pl-2">
            <h2 id="account-health-h" ref={title} tabIndex={-1} className="text-sm font-semibold outline-none">
              {n ? "Needs attention" : elsewhereTitle}
            </h2>
            <Popover.Close aria-label="Close" className={cn("grid h-9 w-9 touch:h-11 touch:w-11 place-items-center rounded-full text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground", RING)}>
              <X className="h-4 w-4" aria-hidden="true" />
            </Popover.Close>
          </div>
          {n > 0 && (
            <ul>
              {problems.map((it) => (
                <Item key={it.id} it={it} />
              ))}
            </ul>
          )}
          {elsewhere.length > 0 && (
            <>
              {n > 0 && <h3 className="mt-1 border-t border-border/60 px-2 pb-1 pt-3 text-[13px] font-semibold text-muted-foreground">{elsewhereTitle}</h3>}
              <ul>
                {elsewhere.map((it) => (
                  <Item key={it.id} it={it} />
                ))}
              </ul>
            </>
          )}
          <a href="/accounts" className={cn("mt-1 flex min-h-11 items-center justify-center rounded-2xl text-[13px] font-semibold text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary/70 [@media(hover:hover)]:hover:text-foreground", RING)}>
            All connected accounts
          </a>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
