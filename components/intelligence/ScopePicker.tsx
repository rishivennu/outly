"use client";
import { useMemo } from "react";
import { ProfilesBar } from "@/components/accounts/ProfilesBar";
import { reconnectItems, toBarProfile } from "@/lib/accounts-bar-core";
import type { IntelScope } from "@/lib/intelligence/scope-core";
import { scopeAvailable, scopeOfPick, scopePick, unavailableText, type ScopeProfile } from "./hub-core";

/**
 * R1553: whose posts this page reads. Only accounts this person may see are listed (the server sends them, member
 * scoped), and the overview checks the choice again. A link naming one they cannot see says so over the empty read.
 * R1624: the studio's one profiles bar, on a line of its own at the top of the controls. A profile picked on Home
 * shows as the picked photo, so nothing narrows the page without being seen.
 */
export function ScopePicker({ value, onChange, profiles }: { value: IntelScope; onChange: (s: IntelScope) => void; profiles: readonly ScopeProfile[] }) {
  const bar = useMemo(() => profiles.map(toBarProfile), [profiles]);
  const problems = useMemo(() => reconnectItems(profiles, "/intelligence", "Its numbers stopped updating, so its posts are left out of the ranking."), [profiles]);
  const missing = !scopeAvailable(value, profiles);
  return (
    <>
      <ProfilesBar wide accounts={bar} pick={scopePick(value, profiles)} onPick={(ids) => onChange(scopeOfPick(ids, profiles))} label="Profiles in Content Intelligence" problems={problems} className="basis-full" />
      {missing && <p className="basis-full text-xs text-muted-foreground">{unavailableText(value)}</p>}
    </>
  );
}
