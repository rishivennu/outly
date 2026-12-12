"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import type { Release3Config } from "@/lib/release3";
import { Card, CardTitle } from "./ui";
import { SwitchRow } from "./Switch";

const ROWS: { key: keyof Release3Config; label: string; hint: string }[] = [
  { key: "threadChains", label: "Threads threads", hint: "Creators can add up to 9 more parts to a Threads post; each goes up as a reply to the one before, a few seconds after the post is live." },
  { key: "linkedinPdf", label: "LinkedIn PDF posts", hint: "Creators can post one PDF to LinkedIn (up to 40 MB and 300 pages), shown as pages to swipe through. Made on the web only." },
  { key: "recycling", label: "Automatic reposting", hint: "Creators can repeat a LinkedIn post every 2 to 26 weeks, up to 12 times. Each repeat is booked into their next free queue time." },
];

/** Release 3 switches. Each stays off until a real account test passes. */
export function Release3Card({ initial }: { initial: Release3Config }) {
  const toast = useToast();
  const [saved, setSaved] = useState(initial);
  const [cfg, setCfg] = useState(initial);
  const [busy, setBusy] = useState(false);
  const dirty = ROWS.some((r) => cfg[r.key] !== saved[r.key]);
  async function save() {
    setBusy(true);
    try {
      const r = await adminApi<{ config: Release3Config }>("/api/admin/release3", { method: "PUT", json: cfg });
      setSaved(r.config);
      setCfg(r.config);
      toast("Saved.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't save.", "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mt-4">
      <CardTitle hint="New ways to post. Turn one on only after it worked on a real account.">New post types</CardTitle>
      <div className="divide-y divide-border/60">
        {ROWS.map((r) => (
          <SwitchRow key={r.key} label={r.label} hint={r.hint} on={cfg[r.key]} onChange={(v) => setCfg((c) => ({ ...c, [r.key]: v }))} />
        ))}
      </div>
      <div className="mt-5">
        <Button onClick={save} disabled={!dirty || busy} variant="lime">
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </Card>
  );
}
