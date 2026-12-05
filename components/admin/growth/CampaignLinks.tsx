"use client";
import { useId, useState } from "react";
import { CopyButton } from "@/components/ui/copy-button";
import { Input, Label } from "@/components/ui/field";
import { CHANNELS, campaignUrl } from "@/lib/growth/core";

/** Builds a tagged link per channel. Anyone who signs up within 30 days of clicking it is credited to it. */
export function CampaignLinks({ base }: { base: string }) {
  const [channel, setChannel] = useState<string>(CHANNELS[0].id);
  const [campaign, setCampaign] = useState("launch");
  const [path, setPath] = useState("/");
  const ids = { ch: useId(), camp: useId(), path: useId(), out: useId() };
  const c = CHANNELS.find((x) => x.id === channel)!;
  const url = campaignUrl(base, c.id, c.medium, campaign, path);

  const field = "h-11 w-full rounded-2xl bg-background px-3.5 text-[14px] border border-border/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={ids.ch} className="mb-1.5 block text-[13px] font-semibold">Channel</label>
          <select id={ids.ch} value={channel} onChange={(e) => setChannel(e.target.value)} className={field}>
            {CHANNELS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </div>
        <div>
          <Label htmlFor={ids.camp} className="mb-1.5 font-semibold text-foreground">Campaign name</Label>
          <Input id={ids.camp} value={campaign} maxLength={40} onChange={(e) => setCampaign(e.target.value)} placeholder="e.g. diwali-offer" className="h-11 px-3.5 text-[14px]" />
        </div>
        <div>
          <label htmlFor={ids.path} className="mb-1.5 block text-[13px] font-semibold">Lands on</label>
          <select id={ids.path} value={path} onChange={(e) => setPath(e.target.value)} className={field}>
            <option value="/">Home page</option>
            <option value="/signup">Signup</option>
            <option value="/waitlist">Waitlist</option>
          </select>
        </div>
      </div>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <output id={ids.out} aria-label="Campaign link" className="flex min-h-11 flex-1 items-center break-all rounded-2xl bg-secondary/60 px-3.5 py-2 font-mono text-[12.5px] border border-border/60">{url}</output>
        <CopyButton text={url} label="Copy link" what="Campaign link" failText="Couldn't copy. Select the link and copy it by hand." variant="lime" aria-describedby={ids.out} className="shrink-0 gap-1.5 px-4 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
      </div>
      <p className="mt-2 text-[12.5px] text-muted-foreground">The first tagged link a visitor clicks wins, for 30 days. Waitlist joins from it are tagged too.</p>
    </div>
  );
}
