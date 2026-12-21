/**
 * R1551 (12-21): the shared account context of Analytics and Auto-replies, as plain data. A scope is every account
 * ("all"), one platform ("p:<platform>") or one profile (an account id). Pure, so the picker, both pages and the tests
 * agree on what a choice means. The server still decides which accounts a person may see; a scope only narrows that.
 */
export type ScopeKind = "all" | "platform" | "profile";

export interface ScopeOption {
  id: string;
  kind: ScopeKind;
  label: string;
  sub?: string | null;
  platform?: string | null;
  avatar?: string | null;
}

export interface ScopeGroup {
  id: string;
  label: string;
  options: ScopeOption[];
}

export const ALL_SCOPE = "all";
export const platformScope = (p: string) => `p:${p}`;
export const scopePlatform = (id: string | null | undefined): string | null => (id && id.startsWith("p:") ? id.slice(2) || null : null);
export const scopeKind = (id: string | null | undefined): ScopeKind => (!id || id === ALL_SCOPE ? "all" : id.startsWith("p:") ? "platform" : "profile");

export interface ScopeAccount {
  id: string;
  platform: string;
  label: string;
  sub?: string | null;
  avatar?: string | null;
}

/**
 * The choices for a set of accounts: "All accounts" first, then one group per platform (in the order the accounts
 * came), each with "All <platform>" when it has more than one account, then its profiles.
 */
export function scopeGroups(accounts: readonly ScopeAccount[], names: Record<string, string>, opts: { allLabel?: string; platforms?: boolean } = {}): ScopeGroup[] {
  const order: string[] = [];
  const by = new Map<string, ScopeAccount[]>();
  for (const a of accounts) {
    if (!by.has(a.platform)) {
      by.set(a.platform, []);
      order.push(a.platform);
    }
    by.get(a.platform)!.push(a);
  }
  const groups: ScopeGroup[] = [{ id: "all", label: "", options: [{ id: ALL_SCOPE, kind: "all", label: opts.allLabel ?? "All accounts", sub: accounts.length ? `${accounts.length.toLocaleString("en-US")} ${accounts.length === 1 ? "account" : "accounts"}` : null }] }];
  for (const p of order) {
    const list = by.get(p)!;
    const name = names[p] ?? p;
    const options: ScopeOption[] = [];
    if (opts.platforms !== false && list.length > 1 && order.length > 1) options.push({ id: platformScope(p), kind: "platform", label: `All ${name}`, sub: `${list.length} accounts`, platform: p });
    for (const a of list) options.push({ id: a.id, kind: "profile", label: a.label, sub: a.sub ?? name, platform: a.platform, avatar: a.avatar ?? null });
    groups.push({ id: p, label: name, options });
  }
  return groups;
}

/** A scope that still exists in these groups, else every account (a removed account never leaves a blank page). */
export function validScope(groups: readonly ScopeGroup[], id: string | null | undefined): string {
  if (!id) return ALL_SCOPE;
  return groups.some((g) => g.options.some((o) => o.id === id)) ? id : ALL_SCOPE;
}

/** The account ids a scope stands for, inside the accounts given (the person's own). */
export function scopeAccountIds(accounts: readonly Pick<ScopeAccount, "id" | "platform">[], id: string | null | undefined): string[] | null {
  const kind = scopeKind(id);
  if (kind === "all") return null;
  if (kind === "platform") return accounts.filter((a) => a.platform === scopePlatform(id)).map((a) => a.id);
  return accounts.some((a) => a.id === id) ? [id!] : [];
}

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en").replace(/^@/, "").trim();

/** Search reads the label and the line under it, accents, case and a leading @ ignored. */
export function scopeMatches(o: Pick<ScopeOption, "label" | "sub">, q: string): boolean {
  const n = fold(q);
  if (!n) return true;
  return fold(o.label).includes(n) || fold(o.sub ?? "").includes(n);
}
