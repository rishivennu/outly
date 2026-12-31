/**
 * R1628: the Agent page picks accounts with the bar every other page has (components/accounts/ProfilesBar.tsx). Pure:
 * the agent's accounts as that bar's profiles, and a pick there as the chat's scope (none = every account the agent may use).
 */
import { cleanPick, type BarProfile, type ProfilePick } from "../accounts-bar-core";
import type { AccountLimits } from "./policy-core";
import { accountState } from "./scope-core";
import type { AccountCapsView } from "./views";

export type AgentBarAccount = Pick<AccountCapsView, "accountId" | "platform" | "handle" | "displayName" | "avatarUrl" | "status" | "caps">;

export function agentBarProfile(a: AgentBarAccount, limits: AccountLimits | null): BarProfile {
  const state = accountState(a, limits);
  return { id: a.accountId, platform: a.platform, name: a.handle ?? "", displayName: a.displayName, avatar: a.avatarUrl, issue: state.key === "ready" ? null : state.label };
}

/** Every account picked one by one is no pick, so an account connected later is in the chat too. */
export const scopeOfPick = (pick: ProfilePick, accounts: readonly AgentBarAccount[]): string[] => cleanPick(pick, accounts.map((a) => ({ id: a.accountId })));
