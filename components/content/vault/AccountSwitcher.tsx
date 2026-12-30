"use client";
import { useMemo } from "react";
import { ProfilesBar } from "@/components/accounts/ProfilesBar";
import { reconnectItems, toBarProfile } from "@/lib/accounts-bar-core";
import { stateWord, type AccountPick, type PickAccount } from "@/lib/vault/view";

export type SwitcherAccount = PickAccount & { avatar: string | null };

/**
 * R1502: which accounts the vault shows. R1624: the studio's one profiles bar, like every other page. The vault also
 * keeps the posts of accounts that were disconnected or removed, so those stay in the bar and say so.
 */
export function AccountSwitcher({ accounts, pick, onPick }: { accounts: SwitcherAccount[]; pick: AccountPick; onPick: (p: AccountPick) => void }) {
  const rows = useMemo(() => accounts.map((a) => ({ ...a, status: a.state })), [accounts]);
  const bar = useMemo(() => rows.map((a) => { const b = toBarProfile(a); return { ...b, issue: b.issue ?? (a.mock ? null : stateWord(a)) }; }), [rows]);
  const problems = useMemo(() => reconnectItems(rows, "/content/vault", "Its new posts can't be imported until you sign in again."), [rows]);
  return <ProfilesBar wide accounts={bar} pick={pick ?? []} onPick={(next) => onPick(next.length ? next : null)} label="Profiles in the vault" problems={problems} />;
}
