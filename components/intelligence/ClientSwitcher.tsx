"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import { useUser } from "@/components/shell/UserContext";
import { clientAccountCount, clientNote, clientOptions, pickClient, type ClientOption, type ClientProfile } from "./view-core";

/**
 * R1243: agency client views. Owner only (members never see the owner's client list, and the profiles route is
 * owner-only too). Hidden when the owner has no client profiles, so a creator never sees an empty control.
 */
export function ClientSwitcher({ value, onChange, locked = false, initial = null }: { value: string; onChange: (key: string) => void; locked?: boolean; initial?: ClientProfile[] | null }) {
  const { workspace, ws } = useUser();
  const owner = !workspace;
  const [options, setOptions] = useState<ClientOption[] | null>(() => clientOptions(initial));
  const [profiles, setProfiles] = useState<ClientProfile[] | null>(initial);

  useEffect(() => {
    if (!owner || locked || initial) return;
    let live = true;
    api<{ profiles: ClientProfile[] }>("/api/settings/brand/profiles")
      .then((r) => {
        if (!live) return;
        setProfiles(r.profiles);
        setOptions(clientOptions(r.profiles));
      })
      .catch(() => live && setOptions(null));
    return () => {
      live = false;
    };
  }, [owner, locked, initial]);

  // R1373: the studio is switched into a workspace, so this view follows it. Two pickers that could disagree would
  // leave nobody sure whose numbers are on screen.
  if (locked)
    return (
      <p data-intel-workspace className="max-w-2xl text-[13px] text-muted-foreground">
        Judged the way {ws?.name ?? "this workspace"} asks, from its accounts only. To see another, switch workspace in the bar at the top.
      </p>
    );
  if (!owner || !options) return null;
  const picked = pickClient(options, value);
  return (
    <div className="grid gap-1.5">
      <label htmlFor="intel-client" className="text-sm font-medium">
        Client
      </label>
      <select id="intel-client" value={picked} aria-describedby="intel-client-note" onChange={(e) => onChange(pickClient(options, e.target.value))} className="h-11 w-full max-w-xs rounded-2xl bg-secondary/50 px-3 text-[14px] hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
        {options.map((o) => (
          <option key={o.key || "own"} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
      <p id="intel-client-note" className="max-w-2xl text-[13px] text-muted-foreground">
        {clientNote(clientAccountCount(profiles, picked))}
      </p>
    </div>
  );
}
