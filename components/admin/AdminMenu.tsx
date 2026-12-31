"use client";
import Link from "next/link";
import type { ReactNode, RefObject } from "react";
import { ChevronRight, Globe, LogOut, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { OrbAvatar } from "@/components/brand/OrbAvatar";
import { GLASS_HEAD, GLASS_ICON, GLASS_IDLE, GLASS_ON, GLASS_ROW, GlassScreen } from "@/components/shell/GlassScreen";
import { ContrastToggle } from "@/components/shared/ContrastToggle";
import { ThemeToggle } from "@/components/shared/ThemeToggle";
import { ROLE_LABEL, type AdminArea, type AdminRole } from "@/lib/admin/perms";

type Entry = { href: string; label: string; icon: LucideIcon; area: AdminArea };
/** A row that is a switch or a button rather than a page: the menu's row size with its own control inside. */
export const GLASS_CONTROL = "h-12 w-full justify-start gap-3.5 rounded-2xl px-3 text-[17px] font-medium touch:h-12 [&>svg]:h-5 [&>svg]:w-5";

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = `am-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="pt-3 first:pt-2">
      <h2 id={id} className={GLASS_HEAD}>{title}</h2>
      <div className="flex flex-col gap-0.5">{children}</div>
    </section>
  );
}

/**
 * R1631: the admin's phone and tablet menu, for both designs. The studio menu's frosted screen and rows (GlassScreen):
 * who is signed in on top (opens My account), the pages this role may open in their groups, then the display choices;
 * Sign out and Light / Dark / System stay in the bottom row. `count` says how many things wait on an area.
 */
export function AdminMenu({ open, onClose, design, admin, path, groups, isOn, count, extra, returnFocus, byPointer }: {
  open: boolean;
  onClose: () => void;
  design: "classic" | "aurora";
  admin: { name: string; role: AdminRole };
  path: string;
  groups: { group: string; items: Entry[] }[];
  isOn: (path: string, href: string) => boolean;
  count: (area: AdminArea) => number;
  extra?: ReactNode;
  returnFocus: RefObject<HTMLElement | null>;
  byPointer?: RefObject<boolean>;
}) {
  return (
    <GlassScreen
      open={open}
      onClose={onClose}
      title="Admin menu"
      closeLabel="Close menu"
      admin={design}
      returnFocus={returnFocus}
      byPointer={byPointer}
      head={{
        lead: (
          <Link prefetch={false} href="/admin/account" data-mi="" onClick={onClose} aria-current={path === "/admin/account" ? "page" : undefined} className="group flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl px-2 outline-none transition-colors duration-nav ease-out focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-foreground/[0.09] aria-[current=page]:bg-foreground/[0.06] motion-reduce:transition-none [@media(hover:hover)]:hover:bg-foreground/[0.06]">
            <OrbAvatar seed={admin.name} size={44} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold">{admin.name}</span>
              <span className="block truncate text-[13px] text-muted-foreground">{ROLE_LABEL[admin.role]}, my account</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </Link>
        ),
      }}
      foot={
        <>
          <form action="/api/admin/logout" method="post" className="min-w-0 flex-1">
            <Button type="submit" variant="ghost" className={cn(GLASS_ROW, GLASS_IDLE, "justify-start")}>
              <LogOut className={GLASS_ICON} strokeWidth={1.9} aria-hidden="true" />
              Sign out
            </Button>
          </form>
          <ThemeToggle compact plain className="shrink-0" />
        </>
      }
    >
      <nav aria-label="Admin">
        {groups.map((g) => (
          <Section key={g.group} title={g.group}>
            {g.items.map(({ href, label, icon: Icon, area }) => {
              const on = isOn(path, href);
              const n = count(area);
              return (
                <Link prefetch={false} key={href} href={href} data-mi="" onClick={onClose} aria-current={on ? "page" : undefined} aria-label={n > 0 ? `${label}, ${n} open` : undefined} className={cn(GLASS_ROW, on ? GLASS_ON : GLASS_IDLE)}>
                  <Icon className={GLASS_ICON} strokeWidth={1.9} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {n > 0 && (
                    <span className={cn("grid h-6 min-w-6 shrink-0 place-items-center rounded-full px-2 text-[12px] font-bold tabular", on ? "bg-lime-foreground text-lime" : "bg-lime text-lime-foreground")} aria-hidden="true">
                      {n > 99 ? "99+" : n}
                    </span>
                  )}
                </Link>
              );
            })}
          </Section>
        ))}
      </nav>
      <Section title="Display">
        <ContrastToggle className={cn(GLASS_CONTROL, "aria-[checked=false]:text-foreground/85")} />
        {extra}
        <Link prefetch={false} href="/" data-mi="" onClick={onClose} className={cn(GLASS_ROW, GLASS_IDLE)}>
          <Globe className={GLASS_ICON} strokeWidth={1.9} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">View the site</span>
        </Link>
      </Section>
    </GlassScreen>
  );
}
