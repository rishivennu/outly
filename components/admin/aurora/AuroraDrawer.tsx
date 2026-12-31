"use client";
import type { RefObject } from "react";
import { active } from "@/components/admin/AdminShell";
import { AdminMenu, GLASS_CONTROL } from "@/components/admin/AdminMenu";
import type { AdminRole } from "@/lib/admin/perms";
import { DesignSwitch } from "./DesignSwitch";
import { countFor, type Badges, type VisibleGroup } from "./AuroraNav";

/** The phone and tablet navigation. R1631: the console's shared frosted menu (AdminMenu) instead of a bottom sheet. */
export function AuroraDrawer({ open, onClose, admin, path, groups, badges, returnFocus, byPointer }: { open: boolean; onClose: () => void; admin: { name: string; role: AdminRole }; path: string; groups: VisibleGroup[]; badges: Badges; returnFocus: RefObject<HTMLElement | null>; byPointer: RefObject<boolean> }) {
  return (
    <AdminMenu
      design="aurora"
      open={open}
      onClose={onClose}
      admin={admin}
      path={path}
      groups={groups}
      isOn={active}
      count={(area) => countFor(area, badges)}
      returnFocus={returnFocus}
      byPointer={byPointer}
      extra={<DesignSwitch current="aurora" label="Classic design" className={`${GLASS_CONTROL} text-foreground/85`} />}
    />
  );
}
