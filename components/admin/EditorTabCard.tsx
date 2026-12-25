"use client";
import { useState } from "react";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { Card, CardTitle, Pill } from "./ui";
import { SwitchRow } from "./Switch";

/**
 * R1562: shows or hides the studio's Editor tab (the video editor, built in rounds) for every creator. Off by default;
 * a super admin who owns a studio sees the tab either way, to try each round before turning it on.
 */
export function EditorTabCard({ initial }: { initial: boolean }) {
  const toast = useToast();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  async function toggle(v: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await adminApi<{ on: boolean }>("/api/admin/editor", { method: "PUT", json: { on: v } });
      setOn(r.on);
      toast(r.on ? "The Editor tab is on for every creator." : "The Editor tab is hidden.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't save.", "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mt-4">
      <CardTitle hint="The video editor, opened to creators once it is ready." action={<Pill tone={on ? "ok" : "muted"}>{on ? "On" : "Off"}</Pill>}>
        Editor
      </CardTitle>
      <SwitchRow
        label="Editor tab"
        hint="Video projects with a timeline. Exports are made on the creator's device or on Outlly's servers, up to each plan's size in Pricing. Reaches every creator within a minute."
        on={on}
        onChange={toggle}
      />
    </Card>
  );
}
