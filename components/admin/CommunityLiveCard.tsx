"use client";
import { useState } from "react";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { Card, CardTitle, Pill } from "./ui";
import { SwitchRow } from "./Switch";

/**
 * R1479: shows or hides the studio's Live tab for every creator. Off by default; a super admin who owns a studio sees
 * the tab either way, to check it before turning it on.
 */
export function CommunityLiveCard({ initial }: { initial: boolean }) {
  const toast = useToast();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  async function toggle(v: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await adminApi<{ on: boolean }>("/api/admin/community", { method: "PUT", json: { on: v } });
      setOn(r.on);
      toast(r.on ? "The Live tab is on for every creator." : "The Live tab is hidden.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't save.", "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mt-4">
      <CardTitle hint="Sections of the studio that wait until there is enough to show." action={<Pill tone={on ? "ok" : "muted"}>{on ? "On" : "Off"}</Pill>}>
        Studio sections
      </CardTitle>
      <SwitchRow
        label="Live tab"
        hint="Real numbers only: people online now, active today and this week, and a dot for each country with someone active this week. Under 5 it says “A few”. No names, no cities. Reaches every creator within a minute."
        on={on}
        onChange={toggle}
      />
    </Card>
  );
}
