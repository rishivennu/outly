"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTabMemory } from "./tab-state";
import { PICK_MAX, cleanPick, samePick, type BarProfile, type ProfilePick } from "@/lib/accounts-bar-core";

const ids = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]).slice(0, PICK_MAX) : null);

/**
 * R1624: one page's profile pick, the same way everywhere. `scope` names the page, so Inbox and Analytics never change
 * each other. The raw pick is kept as it was made and cleaned against `eligible` on the way out: when a tab can not
 * use one of the picked profiles (Messages has no YouTube) the pick narrows there and is whole again when you return.
 * Kept for this browser tab (lib/client/tab-state.ts), a reload included; `initial` is what the address asked for and
 * wins over it.
 */
export function useProfilePick(scope: string, eligible: readonly BarProfile[], initial?: ProfilePick) {
  const { saved, save, late } = useTabMemory<string[]>(`pick:${scope}`, ids);
  const [raw, setRaw] = useState<ProfilePick>(() => (initial?.length ? initial : (saved ?? [])));
  useEffect(() => save([...raw]), [raw, save]);
  useEffect(() => {
    const was = initial ? null : late();
    if (was?.length) setRaw(was);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pick = useMemo(() => cleanPick(raw, eligible), [raw, eligible]);
  // A new pick replaces the old one whole: what you tapped last is what every view of this page shows.
  const setPick = useCallback((next: ProfilePick) => setRaw((was) => (samePick(was, next) ? was : next)), []);
  return { pick, setPick, raw };
}
