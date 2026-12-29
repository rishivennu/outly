"use client";
import { useUser } from "@/components/shell/UserContext";
import { ScopePicker as AccountPicker } from "@/components/shared/ScopePicker";
import type { IntelScope } from "@/lib/intelligence/scope-core";
import { scopeAvailable, scopeFromValue, scopeLabel, scopePickerGroups, scopeValue, unavailableText, type ScopeProfile } from "./hub-core";

/**
 * R1553: whose posts this page reads: every account, one platform's accounts, or one account. Only accounts this
 * person may see are listed (the server sends them, member scoped), and the overview checks the choice again. A link
 * naming one they cannot see shows that name as the current choice over the empty read, never "All accounts".
 * R1618: the studio's one account picker (photos, platform marks, search once the list is long), the same popover
 * as Analytics. It sits in the controls row, so the note takes a line of its own at the end of that row.
 */
export function ScopePicker({ value, onChange, profiles }: { value: IntelScope; onChange: (s: IntelScope) => void; profiles: readonly ScopeProfile[] }) {
  const { view } = useUser();
  const groups = scopePickerGroups(value, profiles);
  const missing = !scopeAvailable(value, profiles);
  // Home's pick narrows "All accounts" on every analytics page, so the note says so instead of hiding it.
  const narrowed = value.kind === "all" && !!view ? profiles.find((p) => p.id === view) : undefined;
  const note = missing ? unavailableText(value) : narrowed ? `Home has ${narrowed.name} picked, so All accounts follows it here too.` : null;
  const current = scopeValue(value);
  if (!groups) {
    if (!profiles.length && !missing) return null;
    return (
      <>
        <p className="inline-flex min-h-11 items-center text-[13px] text-muted-foreground">Showing {scopeLabel(value, profiles)}</p>
        {missing && <p className="order-last basis-full text-xs text-muted-foreground">{note}</p>}
      </>
    );
  }
  return (
    <>
      <AccountPicker groups={groups} value={current} label="Showing" onChange={(id) => id !== current && onChange(scopeFromValue(id, profiles))} className="bg-secondary/60" />
      {note && <p className="order-last basis-full text-xs text-muted-foreground">{note}</p>}
    </>
  );
}
