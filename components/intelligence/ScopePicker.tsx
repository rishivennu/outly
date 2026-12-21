"use client";
import { useUser } from "@/components/shell/UserContext";
import type { IntelScope } from "@/lib/intelligence/scope-core";
import { pickerGroups, scopeAvailable, scopeFromValue, scopeLabel, scopeValue, unavailableText, type ScopeProfile } from "./hub-core";

/**
 * R1553: whose posts this page reads: every account, one platform's accounts, or one account. Only accounts this
 * person may see are listed (the server sends them, member scoped), and the overview checks the choice again. A link
 * naming one they cannot see shows that name as a disabled choice over the empty read, never "All accounts".
 */
export function ScopePicker({ value, onChange, profiles }: { value: IntelScope; onChange: (s: IntelScope) => void; profiles: readonly ScopeProfile[] }) {
  const { view } = useUser();
  const groups = pickerGroups(value, profiles);
  const missing = !scopeAvailable(value, profiles);
  // Home's pick narrows "All accounts" on every analytics page, so the note says so instead of hiding it.
  const narrowed = value.kind === "all" && !!view ? profiles.find((p) => p.id === view) : undefined;
  const note = missing ? unavailableText(value) : narrowed ? `Home has ${narrowed.name} picked, so All accounts follows it here too.` : null;
  if (!groups) {
    if (!profiles.length && !missing) return null;
    return (
      <div className="grid min-w-0 gap-1">
        <p className="text-[13px] text-muted-foreground">Showing {scopeLabel(value, profiles)}</p>
        {missing && <p className="max-w-xs text-xs text-muted-foreground">{note}</p>}
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor="intel-scope" className="text-[13px] font-medium text-muted-foreground">
        Showing
      </label>
      <select
        id="intel-scope"
        value={scopeValue(value)}
        onChange={(e) => onChange(scopeFromValue(e.target.value, profiles))}
        aria-describedby={note ? "intel-scope-note" : undefined}
        className="h-11 w-full min-w-0 max-w-xs rounded-full bg-secondary/60 px-4 text-sm font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      >
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {note && (
        <p id="intel-scope-note" className="max-w-xs text-xs text-muted-foreground">
          {note}
        </p>
      )}
    </div>
  );
}
